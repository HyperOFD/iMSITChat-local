import { createContext } from "react";
import {
  api,
  ApiError,
  fetchPhoto,
  type Dialog,
  type History,
  type Message,
} from "../api/client";
import type { Store } from "./store";

export const Mobile = createContext<{ offline: boolean; archive?: Archive }>({
  offline: false,
});

// One worker for history, one for photos. A long photo transfer cannot block
// text. Interrupted work is reconstructed from IndexedDB on the next refresh.
export class Archive {
  private controller = new AbortController();
  private dialogs = new Map<number, number>();
  private photos = new Set<number>();
  private syncing = false;
  private downloading = false;
  private active?: number;
  private nextRead = 0;
  private incomplete = false;
  private generation: number;
  private transfers = new Map<number, Promise<Blob | undefined>>();
  onHistory?: (did: number) => void;
  onPage?: (items: Message[]) => void;
  readonly images = new EventTarget();

  constructor(
    readonly store: Store,
    private failed: () => void,
    private progress: (label: string) => void,
  ) {
    this.generation = store.generation;
  }

  stop() {
    this.controller.abort();
  }

  private get stopped() {
    return (
      this.controller.signal.aborted ||
      this.generation !== this.store.generation
    );
  }

  private handle = (error: unknown) => {
    if (this.stopped) return true;
    if (!(error instanceof ApiError)) {
      this.failed();
      return true;
    }
    this.incomplete = true;
    return !error.status || error.status === 429 || error.status >= 500;
  };

  // Leave room under the server's per-IP request limit for foreground work.
  // Reserve slots jointly for the two background workers, never for local reads.
  private async waitTurn() {
    this.progress("Сохраняем…");
    const now = performance.now();
    const slot = Math.max(now, this.nextRead);
    this.nextRead = slot + 180;
    if (slot > now)
      await new Promise((resolve) => setTimeout(resolve, slot - now));
  }

  private idle() {
    if (!this.stopped && !this.syncing && !this.downloading)
      this.progress(this.incomplete ? "Сохранено не всё" : "");
  }

  select(did: number | undefined) {
    this.active = did;
  }

  refresh(list: Dialog[], replace = true) {
    if (this.stopped) return;
    void this.store
      .saveDialogs(list, replace)
      .then(async () => {
        if (this.stopped) return;
        if (replace) this.incomplete = false;
        for (const d of list) {
          if (d.last_message) this.schedule(d.id, d.last_message.id);
        }
        this.enqueue(await this.store.pendingPhotos());
      })
      .catch(this.handle);
  }

  receive(msg: Message) {
    if (this.stopped) return;
    void this.store
      .saveMessages(msg.dialog_id, [msg])
      .then(() => this.prefetch(msg))
      .catch(this.handle);
  }

  prefetch(msg: Message) {
    if (msg.attachments?.length) this.enqueue(msg.attachments.map((p) => p.id));
  }

  private schedule(did: number, latest: number) {
    this.dialogs.set(did, Math.max(latest, this.dialogs.get(did) ?? 0));
    if (!this.syncing) void this.sync();
  }

  private async sync() {
    this.syncing = true;
    try {
      while (this.dialogs.size && !this.stopped) {
        // One page per turn, with priority for the conversation on screen.
        const did =
          this.active && this.dialogs.has(this.active)
            ? this.active
            : this.dialogs.keys().next().value!;
        const latest = this.dialogs.get(did)!;
        this.dialogs.delete(did);
        if (this.active === did) this.active = undefined;
        try {
          await this.page(did, latest);
        } catch (e) {
          if (this.handle(e)) break;
        }
      }
    } finally {
      this.syncing = false;
      this.idle();
    }
  }

  private async page(did: number, latest: number) {
    const { head, before, target } = (await this.store.progress(did)) ?? {
      head: 0,
    };
    if (this.stopped || latest <= head) return;
    await this.waitTurn();
    if (this.stopped) return;
    const path =
      "/dialogs/" +
      did +
      "/messages?limit=100" +
      (before ? "&before=" + before : "");
    const { items, has_more } = await api<History>(
      path,
      undefined,
      this.controller.signal,
    );
    if (this.stopped) return;
    const first = items[0]?.id;
    const top = target ?? items.at(-1)?.id;
    if (!top || (before && first >= before)) return;
    const more = has_more && first > head;
    await this.store.saveMessages(
      did,
      items,
      more ? { head, target: top, before: first } : { head: top },
    );
    if (this.stopped) return;
    this.onPage?.(items);
    this.onHistory?.(did);
    if (items.some((msg) => msg.attachments?.length))
      this.enqueue(items.flatMap((m) => m.attachments?.map((p) => p.id) ?? []));
    if (more || (before && latest > top)) this.schedule(did, latest);
  }

  private enqueue(ids: number[]) {
    if (this.stopped) return;
    for (const id of ids) this.photos.add(id);
    if (!this.downloading && this.photos.size) void this.download();
  }

  // Opening a full image takes priority over background prefetch. Both use
  // the same request and commit the blob before presenting it to the viewer.
  fullPhoto(id: number, background = false) {
    const current = this.transfers.get(id);
    if (current) return current;
    const task = this.loadPhoto(id, background).finally(() =>
      this.transfers.delete(id),
    );
    this.transfers.set(id, task);
    return task;
  }

  private async loadPhoto(id: number, background: boolean) {
    const saved = await this.store.photo(id);
    // Outgoing photos are available immediately as Files. A successful
    // background fetch replaces that fallback with the server Blob.
    if (this.stopped || (saved && !(background && saved instanceof File)))
      return saved;
    if (background) await this.waitTurn();
    if (this.stopped) return;
    const blob = await fetchPhoto(id, this.controller.signal);
    if (this.stopped) return;
    await this.store.savePhoto(id, blob).catch(this.handle);
    this.images.dispatchEvent(new Event(String(id)));
    return blob;
  }

  private async download() {
    this.downloading = true;
    try {
      while (this.photos.size && !this.stopped) {
        const id = this.photos.values().next().value!;
        this.photos.delete(id);
        try {
          await this.fullPhoto(id, true);
        } catch (e) {
          if (this.handle(e)) break;
        }
      }
    } finally {
      this.downloading = false;
      this.idle();
    }
  }
}
