import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type RefObject,
} from "react";
import {
  api,
  ApiError,
  mergeReceipts,
  type Dialog,
  type Message,
  type Receipt,
} from "../api/client";
import type { Store } from "../offline/store";
import { networkAvailable } from "../platform";

// Each participant acknowledges the incoming stream only. Local high-water
// marks survive a restart and are compared to the server snapshot on reconnect.
export function useReceipts(
  uid: number,
  dialogs: Dialog[],
  setDialogs: Dispatch<SetStateAction<Dialog[]>>,
  connected: boolean,
  store?: Store,
) {
  const local = useRef(new Map<number, Receipt>());
  const wake = useRef<() => void>(() => {});
  const generation = useRef(store?.generation);
  const [failed, setFailed] = useState(false);
  const report = useCallback(
    (did: number, id: number, read = false) => {
      if (!id || store?.generation !== generation.current) return;
      const old = local.current.get(did);
      if ((read ? (old?.read_id ?? 0) : (old?.delivered_id ?? 0)) >= id) return;
      const row: Receipt = {
        dialog_id: did,
        user_id: uid,
        delivered_id: Math.max(old?.delivered_id ?? 0, id),
        read_id: Math.max(old?.read_id ?? 0, read ? id : 0),
      };
      local.current.set(did, row);
      if (store) void store.mark(row).catch(() => setFailed(true));
      wake.current();
    },
    [store, uid],
  );

  useEffect(() => {
    if (!store) return;
    let live = true;
    void store
      .marks()
      .then((rows) => {
        if (!live) return;
        for (const row of rows) {
          if (row.user_id !== uid) continue;
          const prior = local.current.get(row.dialog_id);
          local.current.set(
            row.dialog_id,
            mergeReceipts(prior ? [prior] : [], [row])![0],
          );
        }
        wake.current();
      })
      .catch(() => setFailed(true));
    return () => {
      live = false;
    };
  }, [store, uid]);

  const accept = useCallback(
    (row: Receipt) => {
      if (store?.generation !== generation.current) return;
      setDialogs((old) =>
        old.map((d) =>
          d.id === row.dialog_id
            ? { ...d, receipts: mergeReceipts(d.receipts, [row]) }
            : d,
        ),
      );
      if (store) void store.saveReceipt(row).catch(() => setFailed(true));
    },
    [store, setDialogs],
  );

  useEffect(() => {
    for (const d of dialogs) {
      const m = d.last_message;
      if (m && m.sender_id !== uid) report(d.id, m.id);
    }
    wake.current();
  }, [dialogs, report, uid]);

  // Send one cumulative update per dialog, coalescing rapid scroll/WS bursts.
  // Absence of the receipts field identifies a server predating this API.
  const snapshot = useRef(dialogs);
  snapshot.current = dialogs;
  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    const { signal } = controller;
    const retryAfter = new Map<number, number>();
    let running = false;
    let timer: ReturnType<typeof setTimeout>;
    let next = Infinity;

    // New arrivals can shorten a retry delay but never postpone an update.
    function schedule(delay = 600) {
      const due = Date.now() + delay;
      if (running || signal.aborted || due >= next) return;
      clearTimeout(timer);
      next = due;
      timer = setTimeout(flush, delay);
    }

    async function flush() {
      next = Infinity;
      if (
        signal.aborted ||
        !networkAvailable() ||
        store?.generation !== generation.current
      )
        return;
      let retry = Infinity;
      for (const d of snapshot.current) {
        const mark = local.current.get(d.id);
        if (!mark || !d.receipts) continue;
        const remote = d.receipts.find((r) => r.user_id === uid);
        const read = mark.read_id > (remote?.read_id ?? 0);
        const delivered = mark.delivered_id > (remote?.delivered_id ?? 0);
        if (!read && !delivered) continue;
        const wait = (retryAfter.get(d.id) ?? 0) - Date.now();
        if (wait > 0) {
          retry = Math.min(wait, retry);
          continue;
        }
        running = true;
        try {
          const result = await api<Receipt>(
            "/dialogs/" + d.id + "/receipts",
            {
              delivered_id: delivered ? mark.delivered_id : undefined,
              read_id: read ? mark.read_id : undefined,
            },
            signal,
          );
          if (!signal.aborted) {
            if (result?.dialog_id !== d.id || result.user_id !== uid)
              throw new Error();
            retryAfter.delete(d.id);
            accept(result);
          }
        } catch (e) {
          const pause =
            e instanceof ApiError && e.status === 429 ? 60000 : 10000;
          retryAfter.set(d.id, Date.now() + pause);
        } finally {
          running = false;
          schedule();
        }
        return;
      }
      if (Number.isFinite(retry)) schedule(retry);
    }

    wake.current = schedule;
    schedule();
    return () => {
      controller.abort();
      clearTimeout(timer);
      wake.current = () => {};
    };
  }, [connected, accept, uid, store]);

  return { accept, report, failed };
}

export function useVisibleRead(
  timeline: RefObject<HTMLDivElement | null>,
  items: Message[],
  uid: number,
  obscured: boolean,
  report: (did: number, id: number, read?: boolean) => void,
) {
  useEffect(() => {
    const incoming = items.filter((m) => m.sender_id !== uid);
    const latest = incoming.at(-1);
    if (!latest) return;
    const did = latest.dialog_id;
    report(did, latest.id);
    const root = timeline.current;
    if (!root || obscured) return;
    const visible = new Set<number>();
    function seen() {
      if (
        document.visibilityState !== "visible" ||
        window.imsitForeground === false ||
        !visible.size
      )
        return;
      report(did, Math.max(...visible), true);
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = Number((entry.target as HTMLElement).dataset.incoming);
          if (entry.isIntersecting && entry.intersectionRect.height > 0)
            visible.add(id);
          else visible.delete(id);
        }
        seen();
      },
      { root, threshold: [0, 0.01] },
    );
    for (const node of root.querySelectorAll("[data-incoming]"))
      observer.observe(node);
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("imsit-visibility", seen);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener("imsit-visibility", seen);
    };
  }, [timeline, items, uid, obscured, report]);
}
