import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, ApiError, uploadAttachment, type Message } from "../api/client";
import { networkAvailable } from "../platform";
import type { Store } from "./store";
import type { Outgoing, Queued } from "./outboxTypes";

export const storageWarning =
  "Не удалось записать сообщение на телефон. Проверьте свободное место.";

function retryable(error: ApiError) {
  return [0, 408, 425, 429].includes(error.status) || error.status >= 500;
}

export function useOutbox(
  store: Store | undefined,
  uid: number,
  connected: boolean,
  saved: (msg: Message) => void,
) {
  const [rows, setRows] = useState<Queued[]>([]);
  const [sending, setSending] = useState<number>();
  const [percent, setPercent] = useState(0);
  const [warning, setWarning] = useState("");
  const onSaved = useRef(saved);
  onSaved.current = saved;
  const generation = useRef(store?.generation);
  const valid = () => store && generation.current === store.generation;

  useLayoutEffect(() => {
    if (!store) return;
    let live = true;
    const reload = (message?: Message) => {
      if (!live || !valid()) return;
      if (message) onSaved.current(message);
      void store
        .outbox()
        .then((items) => {
          if (live && valid())
            setRows(items.filter((m) => m.sender_id === uid));
        })
        .catch(() => {
          if (live) setWarning(storageWarning);
        });
    };
    store.onOutbox = reload;
    reload();
    return () => {
      live = false;
      store.onOutbox = undefined;
    };
  }, [store, uid]);

  // A new insertion must not restart an upload. Only the key of the oldest
  // sendable item, a session change or loss of connectivity changes the worker.
  const next = rows.find((m) => !m.error);
  useEffect(() => {
    if (!store || !next || !connected || !valid()) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let delay = 2000;
    async function send(db: Store, item: Queued) {
      if (signal.aborted || !valid() || !networkAvailable()) return;
      setSending(item.seq);
      setPercent(0);
      try {
        const { dialog_id, client_id, body, photo } = item;
        const msg = photo
          ? await uploadAttachment(
              dialog_id,
              "photo",
              photo,
              body,
              client_id,
              signal,
              (value) => {
                if (!signal.aborted) setPercent(value);
              },
            )
          : await api<Message>(
              "/dialogs/" + dialog_id + "/messages",
              { body, client_id },
              signal,
            );
        if (signal.aborted || !valid()) return;
        if (
          !msg?.id ||
          msg.sender_id !== uid ||
          msg.dialog_id !== dialog_id ||
          (msg.client_id && msg.client_id !== client_id)
        ) {
          throw new ApiError(
            409,
            "Не удалось подтвердить отправку. Проверьте историю.",
          );
        }
        // Older photo servers deduplicate the multipart key but omit it in JSON.
        await db.saveMessages(dialog_id, [{ ...msg, client_id }]);
      } catch (e) {
        if (signal.aborted || !valid()) return;
        if (e instanceof ApiError && e.status === 401) return;
        if (e instanceof ApiError && !retryable(e)) {
          const message =
            e.status === 422 && e.fields?.client_id
              ? "Обновите сервер для отправки сообщений с телефона."
              : e.message;
          try {
            await db.updateOutgoing(item.seq, message);
            return;
          } catch {
            setWarning(storageWarning);
          }
        }
        if (!(e instanceof ApiError)) setWarning(storageWarning);
        if (e instanceof ApiError && e.status === 0)
          window.dispatchEvent(new Event("imsit-network-error"));
        timer = setTimeout(() => void send(db, item), delay);
        delay = Math.min(delay * 2, 60000);
      } finally {
        if (!signal.aborted) setSending(undefined);
      }
    }
    void send(store, next);
    return () => {
      controller.abort();
      clearTimeout(timer);
      setSending(undefined);
    };
  }, [store, uid, connected, next?.seq]);

  async function enqueue(item: Outgoing) {
    // A File returned by a camera or picker may refer to a temporary URI.
    // Materialise the bytes now, before Android revokes access to the source.
    const source = item.photo;
    const photo =
      source &&
      new File([await source.arrayBuffer()], source.name, {
        type: source.type,
      });
    if (!store || !valid() || item.sender_id !== uid)
      throw new Error(storageWarning);
    await store.enqueue({ ...item, photo });
    setWarning("");
  }

  function update(seq: number, discard = false) {
    if (!store || !valid()) return;
    void store
      .updateOutgoing(seq, undefined, discard)
      .then(() => setWarning(""))
      .catch(() => setWarning(storageWarning));
  }

  return { rows, sending, percent, warning, enqueue, update };
}

export type Outbox = ReturnType<typeof useOutbox>;
