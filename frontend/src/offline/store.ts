import {
  mergeReceipts,
  type Dialog,
  type History,
  type Message,
  type Receipt,
  type User,
} from "../api/client";
import type { Outgoing, Queued } from "./outboxTypes";

const tables = [
  "state",
  "dialogs",
  "messages",
  "photos",
  "pending",
  "outbox",
  "marks",
];
const profile = "user";

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Запись прервана."));
  });
}

export async function openStore() {
  const token =
    document.querySelector<HTMLMetaElement>('meta[name="imsit-cache"]')
      ?.content ?? "local";
  const request = indexedDB.open("imsitchat-" + token, 2);
  request.onupgradeneeded = () => {
    const db = request.result;
    for (const name of tables) {
      if (db.objectStoreNames.contains(name)) continue;
      if (name === "outbox") {
        const queue = db.createObjectStore(name, {
          keyPath: "seq",
          autoIncrement: true,
        });
        queue.createIndex(
          "operation",
          ["dialog_id", "sender_id", "client_id"],
          { unique: true },
        );
      } else db.createObjectStore(name);
    }
  };
  const db = await result(request);
  db.onversionchange = () => db.close();
  return new Store(db);
}

// Only a completed REST traversal can advance head. A WS event or a dialog
// preview can arrive ahead of a missing page, even across a process restart.
export interface Progress {
  head: number;
  before?: number;
  target?: number;
}

export class Store {
  // Invalidate all earlier workers synchronously, including async image loads.
  generation = 0;
  onOutbox?: (saved?: Message) => void;
  constructor(private db: IDBDatabase) {}

  private read(name: string) {
    return this.db.transaction(name).objectStore(name);
  }

  account(): Promise<User | undefined> {
    return result(this.read("state").get(profile));
  }

  // Account changes and logout erase all tables together. IndexedDB orders
  // this transaction after any already submitted writes from the old session.
  async setAccount(user: User | null) {
    this.generation++;
    const tx = this.db.transaction(tables, "readwrite");
    const state = tx.objectStore("state");
    const request = state.get(profile);
    request.onsuccess = () => {
      const prior = request.result as User | undefined;
      if (!user || prior?.id !== user.id || prior.username !== user.username) {
        for (const name of tables) tx.objectStore(name).clear();
      }
      if (user) state.put(user, profile);
    };
    return committed(tx);
  }

  // Editing the current account must not invalidate the archive or outbox.
  async saveProfile(user: User) {
    const tx = this.db.transaction(["state", "photos"], "readwrite");
    const state = tx.objectStore("state");
    const request = state.get(profile);
    request.onsuccess = () => {
      const owner = request.result as User | undefined;
      if (owner?.id === user.id && owner.username === user.username) {
        if (owner.avatar_id && !user.avatar_id)
          tx.objectStore("photos").delete("avatar:" + user.id);
        state.put(user, profile);
      }
    };
    return committed(tx);
  }

  dialogs(): Promise<Dialog[]> {
    return result(this.read("dialogs").getAll());
  }

  progress(did: number): Promise<Progress | undefined> {
    return result(this.read("state").get(did));
  }

  outbox(): Promise<Queued[]> {
    return result(this.read("outbox").getAll());
  }

  async enqueue(item: Outgoing) {
    const tx = this.db.transaction(["state", "outbox"], "readwrite");
    const owner = tx.objectStore("state").get(profile);
    owner.onsuccess = () => {
      if (owner.result?.id !== item.sender_id) return tx.abort();
      tx.objectStore("outbox").add(item);
    };
    await committed(tx);
    this.onOutbox?.();
  }

  // Never recreate an item which WS or REST has already confirmed.
  async updateOutgoing(seq: number, error?: string, discard = false) {
    const tx = this.db.transaction("outbox", "readwrite");
    const queue = tx.objectStore("outbox");
    if (discard) queue.delete(seq);
    else {
      const current = queue.get(seq);
      current.onsuccess = () => {
        if (current.result) queue.put({ ...current.result, error });
      };
    }
    await committed(tx);
    this.onOutbox?.();
  }

  marks(): Promise<Receipt[]> {
    return result(this.read("marks").getAll());
  }

  async mark(row: Receipt) {
    const tx = this.db.transaction("marks", "readwrite");
    const marks = tx.objectStore("marks");
    const old = marks.get(row.dialog_id);
    old.onsuccess = () => {
      const prior = old.result;
      marks.put(mergeReceipts(prior ? [prior] : [], [row])![0], row.dialog_id);
    };
    return committed(tx);
  }

  async saveReceipt(row: Receipt) {
    const tx = this.db.transaction("dialogs", "readwrite");
    const dialogs = tx.objectStore("dialogs");
    const old = dialogs.get(row.dialog_id);
    old.onsuccess = () => {
      if (old.result)
        dialogs.put(
          {
            ...old.result,
            receipts: mergeReceipts(old.result.receipts, [row]),
          },
          row.dialog_id,
        );
    };
    return committed(tx);
  }

  private putMessages(tx: IDBTransaction, messages: Message[]) {
    const rows = tx.objectStore("messages");
    for (const msg of messages) {
      rows.put(msg, [msg.dialog_id, msg.id]);
      if (msg.client_id) {
        // Persist the server ID and remove the local operation atomically,
        // whichever of HTTP, WS, preview or history delivered it first.
        const queue = tx.objectStore("outbox");
        const match = queue
          .index("operation")
          .get([msg.dialog_id, msg.sender_id, msg.client_id]);
        match.onsuccess = () => {
          const item: Queued | undefined = match.result;
          if (!item) return;
          // Keep the original until the server's WebP is cached. The network
          // can disappear between the acknowledgement and the first GET.
          const aid = msg.attachments?.[0]?.id;
          if (aid && item.photo) tx.objectStore("photos").put(item.photo, aid);
          queue.delete(item.seq);
          tx.addEventListener("complete", () => this.onOutbox?.(msg));
        };
      }
      for (const { id } of msg.attachments ?? []) {
        const exists = tx.objectStore("photos").getKey(id);
        exists.onsuccess = () => {
          if (exists.result === undefined)
            tx.objectStore("pending").put(true, id);
        };
      }
    }
  }

  // A slow /dialogs response must not roll back a newer socket preview.
  async saveDialogs(list: Dialog[], replace = true) {
    const tx = this.db.transaction(tables, "readwrite");
    const dialogs = tx.objectStore("dialogs");
    if (replace) {
      const ids = new Set(list.map((d) => d.id));
      const keys = dialogs.getAllKeys();
      keys.onsuccess = () => {
        for (const key of keys.result)
          if (!ids.has(Number(key))) dialogs.delete(key);
      };
    }
    for (const d of list) {
      if (d.last_message) this.putMessages(tx, [d.last_message]);
      const old = dialogs.get(d.id);
      old.onsuccess = () => {
        if (old.result?.peer.avatar_id && !d.peer.avatar_id)
          tx.objectStore("photos").delete("avatar:" + d.peer.id);
        const last = old.result?.last_message;
        dialogs.put(
          {
            ...d,
            receipts: mergeReceipts(old.result?.receipts, d.receipts),
            last_message:
              last && last.id > (d.last_message?.id ?? 0)
                ? last
                : d.last_message,
          },
          d.id,
        );
      };
    }
    return committed(tx);
  }

  async saveMessages(did: number, items: Message[], progress?: Progress) {
    const tx = this.db.transaction(tables, "readwrite");
    this.putMessages(tx, items);
    if (progress) tx.objectStore("state").put(progress, did);
    const latest = items.at(-1);
    if (latest) {
      const dialogs = tx.objectStore("dialogs");
      const old = dialogs.get(did);
      old.onsuccess = () => {
        const row = old.result as Dialog | undefined;
        if (row && (row.last_message?.id ?? 0) < latest.id)
          dialogs.put({ ...row, last_message: latest }, did);
      };
    }
    return committed(tx);
  }

  // Include all records down to an existing viewport on reconnect, otherwise
  // return just one page. IDB keys use the same exclusive cursor as REST.
  history(did: number, before?: number, through?: number): Promise<History> {
    const range = IDBKeyRange.bound(
      [did, 0],
      [did, before ?? Infinity],
      false,
      true,
    );
    const cursor = this.read("messages").openCursor(range, "prev");
    return new Promise((resolve, reject) => {
      const items: Message[] = [];
      cursor.onerror = () => reject(cursor.error);
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (
          !row ||
          (items.length >= 40 && (!through || row.value.id < through))
        ) {
          resolve({ items: items.reverse(), has_more: !!row });
          return;
        }
        items.push(row.value);
        row.continue();
      };
    });
  }

  photo(id: number): Promise<Blob | undefined> {
    return result(this.read("photos").get(id));
  }

  // Attachment IDs are numeric. Keep just the latest avatar per user.
  async avatar(uid: number, id: string) {
    const row = await result<{ id: string; blob: Blob } | undefined>(
      this.read("photos").get("avatar:" + uid),
    );
    return row?.id === id ? row.blob : undefined;
  }

  saveAvatar(uid: number, id: string, blob: Blob) {
    const tx = this.db.transaction("photos", "readwrite");
    tx.objectStore("photos").put({ id, blob }, "avatar:" + uid);
    return committed(tx);
  }

  async pendingPhotos() {
    return (await result(this.read("pending").getAllKeys())).map(Number);
  }

  savePhoto(id: number, blob: Blob) {
    const tx = this.db.transaction(["photos", "pending"], "readwrite");
    tx.objectStore("photos").put(blob, id);
    tx.objectStore("pending").delete(id);
    return committed(tx);
  }
}
