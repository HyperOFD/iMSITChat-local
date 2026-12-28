import { Avatar } from "../components/Avatar";
import { Delivery, OutgoingBubble } from "../features/Delivery";
import { useVisibleRead } from "../features/useReceipts";
import { storageWarning, type Outbox } from "../offline/useOutbox";
import { Mobile } from "../offline/archive";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";
import {
  ArrowDown,
  ArrowLeft,
  CornerDownLeft,
  MailOpen,
  ArrowUp,
  Paperclip,
  ImagePlus,
} from "lucide-react";
import {
  api,
  clock,
  dateLabel,
  explain,
  mergeMessages,
  previewText,
  uploadAttachment,
  type UploadKind,
  type Dialog,
  type History,
  type Message,
  type User,
} from "../api/client";
import {
  AttachmentPreview,
  attachmentError,
  FileCard,
  PhotoTile,
  PhotoViewer,
  photoFormats,
  operationId,
  type Draft,
  type ViewablePhoto,
} from "../features/Photos";
import { AttachmentSheet } from "../features/AttachmentSheet";
import { PeerProfile } from "../features/PeerProfile";
import { reduceMotion } from "../features/useModal";
import { ErrorBox, IconButton } from "../components/UI";

import {
  activityLabel,
  useTyping,
  type Activity,
  type SendTyping,
} from "../features/activity";

interface Props {
  hidden: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  activity?: Activity;
  sendTyping: SendTyping;
  dialog: Dialog;
  user: User;
  revision: number;
  onSaved: (m: Message) => void;
  outbox?: Outbox;
  report: (did: number, id: number, read?: boolean) => void;
  listener: RefObject<((m: Message) => void) | null>;
  draft: Draft;
  updateDraft: (id: number, draft?: Draft) => void;
}
export function Chat({
  hidden,
  heading,
  dialog,
  user,
  revision,
  activity,
  sendTyping,
  onSaved,
  outbox,
  report,
  listener,
  draft,
  updateDraft,
}: Props) {
  const { archive, offline } = useContext(Mobile);
  const typing = useTyping(dialog.id, sendTyping);
  const [items, setItems] = useState<Message[]>([]),
    [more, setMore] = useState(false),
    [loading, setLoading] = useState(true),
    [older, setOlder] = useState(false);
  const [error, setError] = useState(""),
    [showPeer, setShowPeer] = useState(false),
    [viewing, setViewing] = useState<ViewablePhoto | null>(null),
    [picking, setPicking] = useState<HTMLButtonElement | null>(null),
    [dragging, setDragging] = useState(false),
    [unseen, setUnseen] = useState(false),
    [retry, setRetry] = useState(0);
  const scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    forceScroll = useRef(true),
    lock = useRef(false);
  const { body, attachment, sending } = draft;
  const file = attachment?.file;
  const receipt = dialog.receipts?.find((r) => r.user_id === dialog.peer.id);
  const acknowledged = new Set(
    items
      .filter((m) => m.sender_id === user.id && m.client_id)
      .map((m) => m.client_id),
  );
  const queued =
    outbox?.rows.filter(
      (m) => m.dialog_id === dialog.id && !acknowledged.has(m.client_id),
    ) ?? [];
  const tail = queued.at(-1)?.seq;
  const lastQueued = useRef<number | undefined>(undefined);
  const incoming = useRef<number | null>(null);
  const obscured = hidden || !!viewing || !!picking || showPeer;
  useVisibleRead(scroll, items, user.id, obscured, report);
  const scrollMotion = useRef<Animation | undefined>(undefined);
  useLayoutEffect(() => {
    const el = scroll.current!;
    const size = new ResizeObserver(() => {
      if (follow.current) el.scrollTop = el.scrollHeight;
    });
    size.observe(el);
    return () => size.disconnect();
  }, []);
  const generation = useRef(0);
  const loaded = useRef(items);
  useLayoutEffect(() => {
    loaded.current = items;
  }, [items]);
  const anchor = useRef<{ id: number; top: number } | null>(null),
    draftBox = useRef<HTMLTextAreaElement>(null);
  const known = useRef(new Set<number>());
  const [announcements, setAnnouncements] = useState<Message[]>([]);
  const receive = useCallback(
    (msg: Message) => {
      if (msg.dialog_id !== dialog.id) return;
      if (known.current.has(msg.id)) return;
      known.current.add(msg.id);
      incoming.current = msg.id;
      if (msg.sender_id !== user.id) setAnnouncements((old) => [...old, msg]);
      if (msg.sender_id === user.id || follow.current)
        forceScroll.current = true;
      else setUnseen(true);
      setItems((old) => mergeMessages(old, [msg]));
    },
    [dialog.id, user.id],
  );
  useLayoutEffect(() => {
    listener.current = receive;
    return () => {
      listener.current = null;
    };
  }, [listener, receive]);
  useEffect(() => {
    let live = true;
    generation.current++;
    const previousItems = loaded.current;
    setLoading(true);
    setError("");
    setOlder(false);
    const path = "/dialogs/" + dialog.id + "/messages";
    function mergePage(recent: Message[], hasMore?: boolean) {
      for (const msg of recent) known.current.add(msg.id);
      if (hasMore !== undefined) setMore(hasMore);
      if (!follow.current) {
        rememberPosition();
        const newest = loaded.current.at(-1);
        if (newest && recent.some((m) => m.id > newest.id)) setUnseen(true);
      }
      forceScroll.current = follow.current;
      setItems((old) => mergeMessages(old, recent));
    }

    if (archive) {
      // Keep reading from the local database while the background worker
      // fills any missing pages. Socket events may be ahead of that worker.
      archive.select(dialog.id);
      let readId = 0;
      const read = async (did: number) => {
        if (did !== dialog.id) return;
        const id = ++readId;
        try {
          const page = await archive.store.history(
            did,
            undefined,
            loaded.current[0]?.id,
          );
          if (live && id === readId) mergePage(page.items, page.has_more);
        } catch (e) {
          if (live) setError(explain(e));
        } finally {
          if (live) setLoading(false);
        }
      };
      archive.onHistory = read;
      void read(dialog.id);
      return () => {
        live = false;
        generation.current++;
        archive.onHistory = undefined;
        archive.select(undefined);
      };
    }
    if (offline) {
      setLoading(false);
      return;
    }
    async function sync() {
      const newest = previousItems.at(-1);
      const pages = [];
      let page = await api<History>(path);
      while (live) {
        pages.push(page.items);
        const first = page.items[0];
        if (!newest || !first || first.id <= newest.id || !page.has_more) break;
        // Reconnect can span more than one page. Join the gap before merging.
        page = await api<History>(path + "?before=" + first.id);
      }
      if (!live) return;
      const first = page.items[0];
      mergePage(
        pages.flat(),
        !previousItems.length || (first && first.id <= previousItems[0].id)
          ? page.has_more
          : undefined,
      );
    }
    void sync()
      .catch((e) => {
        if (live) setError(explain(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
      generation.current++;
    };
  }, [dialog.id, revision, retry, archive, offline]);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    if (tail && (!lastQueued.current || tail > lastQueued.current))
      forceScroll.current = true;
    lastQueued.current = tail;
    if (anchor.current) {
      const target = el.querySelector('[data-mid="' + anchor.current.id + '"]');
      if (target)
        el.scrollTop += target.getBoundingClientRect().top - anchor.current.top;
      anchor.current = null;
    } else if (forceScroll.current) {
      scrollMotion.current?.cancel();
      const before = el.scrollTop;
      el.scrollTop = el.scrollHeight;
      if (incoming.current && !reduceMotion()) {
        const shift = el.scrollTop - before;
        const motion = { duration: 255, easing: "cubic-bezier(.22,.78,.2,1)" };
        if (shift > 0 && shift < el.clientHeight)
          scrollMotion.current = el.firstElementChild?.animate(
            [
              { transform: "translateY(" + shift + "px)" },
              { transform: "none" },
            ],
            motion,
          );
        el.querySelector(
          '[data-mid="' + incoming.current + '"] .bubble',
        )?.animate(
          [
            { opacity: 0, transform: "translateY(6px) scale(.96)" },
            { opacity: 1, transform: "none" },
          ],
          motion,
        );
      }
      follow.current = true;
      forceScroll.current = false;
      setUnseen(false);
    }
    incoming.current = null;
  }, [items, tail]);
  function rememberPosition() {
    const el = scroll.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    const visible = Array.from(
      el.querySelectorAll<HTMLElement>("[data-mid]"),
    ).find((node) => node.getBoundingClientRect().bottom > top);
    if (visible)
      anchor.current = {
        id: Number(visible.dataset.mid),
        top: visible.getBoundingClientRect().top,
      };
  }
  async function previous() {
    if (!items.length || older) return;
    const gen = generation.current;
    setOlder(true);
    setError("");
    try {
      const first = items[0].id,
        page = archive
          ? await archive.store.history(dialog.id, first)
          : await api<History>(
              "/dialogs/" + dialog.id + "/messages?before=" + first,
            );
      if (gen !== generation.current) return;
      for (const msg of page.items) known.current.add(msg.id);
      rememberPosition();
      setMore(page.has_more);
      setItems((old) => mergeMessages(page.items, old));
    } catch (e) {
      if (gen === generation.current) setError(explain(e));
    } finally {
      if (gen === generation.current) setOlder(false);
    }
  }
  useLayoutEffect(() => {
    const input = draftBox.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
  }, [body, offline, hidden]);
  function pick(candidate: File, kind: UploadKind) {
    // A native picker may finish while /me is still being rechecked.
    if (sending) return;
    const reason =
      offline && kind === "file"
        ? "Для отправки файла нужно подключение. Без сети можно выбрать фотографию."
        : attachmentError(candidate, kind);
    setError("");
    updateDraft(
      dialog.id,
      reason
        ? { ...draft, error: reason }
        : {
            body,
            attachment: { file: candidate, kind, clientId: operationId() },
          },
    );
    if (window.matchMedia("(pointer:fine)").matches) draftBox.current?.focus();
  }
  function choose(files: FileList) {
    if (sending || !files.length) return;
    if (files.length !== 1) {
      updateDraft(dialog.id, {
        ...draft,
        error: "Выберите одно вложение для сообщения.",
      });
      return;
    }
    pick(files[0], photoFormats.includes(files[0].type) ? "photo" : "file");
  }
  useEffect(() => {
    function paste(event: ClipboardEvent) {
      if (obscured || !event.clipboardData?.files.length) return;
      if (event.target instanceof HTMLInputElement) return;
      event.preventDefault();
      choose(event.clipboardData.files);
    }
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  });
  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (lock.current || sending || (!file && !body.trim())) return;
    if (offline && (!outbox || attachment?.kind === "file")) {
      setError(
        attachment?.kind === "file"
          ? "Для отправки файла нужно подключение."
          : storageWarning,
      );
      return;
    }
    if ([...body].length > 4000) {
      setError("Сообщение длиннее 4000 символов.");
      return;
    }
    typing.stop();
    lock.current = true;
    const clientId = attachment?.clientId ?? draft.clientId ?? operationId();
    if (outbox && attachment?.kind !== "file") {
      updateDraft(dialog.id, { ...draft, sending: true, error: undefined });
      setError("");
      try {
        await outbox.enqueue({
          sender_id: user.id,
          dialog_id: dialog.id,
          client_id: clientId,
          body: body.trim(),
          created_at: new Date().toISOString(),
          photo: file,
        });
        updateDraft(dialog.id);
        draftBox.current?.focus();
      } catch {
        updateDraft(dialog.id, { ...draft, error: storageWarning });
      } finally {
        lock.current = false;
      }
      return;
    }
    const upload = attachment ? new AbortController() : undefined;
    const active = {
      ...draft,
      sending: true,
      upload,
      progress: 0,
      error: undefined,
    };
    updateDraft(dialog.id, active);
    setError("");
    try {
      const msg =
        attachment && upload
          ? await uploadAttachment(
              dialog.id,
              attachment.kind,
              attachment.file,
              body,
              attachment.clientId,
              upload.signal,
              (progress) => updateDraft(dialog.id, { ...active, progress }),
            )
          : await api<Message>("/dialogs/" + dialog.id + "/messages", {
              body,
              client_id: dialog.receipts ? clientId : undefined,
            });
      onSaved(msg);
      updateDraft(dialog.id);
      draftBox.current?.focus();
    } catch (e) {
      updateDraft(dialog.id, { ...draft, clientId, error: explain(e) });
    } finally {
      lock.current = false;
    }
  }
  return (
    <section
      className="chat"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        if (!sending) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (
          e.relatedTarget instanceof Node &&
          e.currentTarget.contains(e.relatedTarget)
        )
          return;
        setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        choose(e.dataTransfer.files);
      }}
    >
      {dragging && (
        <div className="photo-drop">
          <ImagePlus size={32} />
          Перетащите фото или файл сюда
        </div>
      )}
      {picking && (
        <AttachmentSheet
          anchor={picking}
          onPick={pick}
          onClose={() => setPicking(null)}
        />
      )}
      {viewing && (
        <PhotoViewer photo={viewing} onClose={() => setViewing(null)} />
      )}
      {showPeer && (
        <PeerProfile
          peer={dialog.peer}
          offline={offline}
          onClose={() => setShowPeer(false)}
        />
      )}
      <div className="chat-head">
        <span className="mobile-back">
          <IconButton
            label="Назад к списку"
            onClick={() => (location.hash = "/dialogs")}
          >
            <ArrowLeft />
          </IconButton>
        </span>
        <div className="peer-heading">
          <Avatar peer={dialog.peer} />
          <div>
            <h2 tabIndex={-1} ref={heading}>
              {dialog.peer.username}
            </h2>
            <span
              className={
                "peer-activity" + (activity?.online ? " is-online" : "")
              }
              role="status"
            >
              {activity?.online && <i aria-hidden="true" />}
              {offline ? "Отправим при подключении" : activityLabel(activity)}
            </span>
          </div>
          <button
            type="button"
            aria-label="Профиль собеседника"
            title="Профиль собеседника"
            aria-haspopup="dialog"
            onClick={() => setShowPeer(true)}
          />
        </div>
      </div>
      <div
        className="timeline"
        role="log"
        aria-label="История сообщений"
        aria-live="polite"
        aria-relevant="additions"
        ref={scroll}
        onWheel={() => scrollMotion.current?.cancel()}
        onTouchStart={() => scrollMotion.current?.cancel()}
        onScroll={() => {
          const el = scroll.current!;
          // A translated list can briefly extend scrollHeight while sliding in.
          if (scrollMotion.current?.playState === "running") return;
          follow.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 75;
          if (follow.current) setUnseen(false);
        }}
      >
        <div aria-live="off">
          {more && items.length > 0 && (
            <button
              className="history-btn"
              disabled={older || loading}
              onClick={previous}
            >
              {older ? "Загрузка…" : "Ранние сообщения"}
            </button>
          )}
          {loading && !items.length && !queued.length && (
            <p className="center-info">Загрузка истории…</p>
          )}
          {!loading && !items.length && !queued.length && !error && (
            <div className="chat-start">
              <MailOpen size={32} />
              <h3>
                {offline ? "Нет сохранённых сообщений" : "Начало диалога"}
              </h3>
              {!offline && <p>Напишите первое сообщение.</p>}
            </div>
          )}
          {items.map((m, i) => {
            const own = m.sender_id === user.id,
              day = dateLabel(m.created_at);
            return (
              <div key={m.id} data-mid={m.id}>
                {(i === 0 || dateLabel(items[i - 1].created_at) !== day) && (
                  <div className="day">
                    <span>{day}</span>
                  </div>
                )}
                <div
                  data-incoming={own ? undefined : m.id}
                  className={"message " + (own ? "own" : "incoming")}
                >
                  <div className="bubble">
                    <span className="message-who">
                      <Avatar peer={own ? user : dialog.peer} />
                      <span>{own ? "Вы" : dialog.peer.username}</span>
                    </span>
                    {m.files?.length ? (
                      m.files.map((file) => (
                        <FileCard file={file} key={file.id} />
                      ))
                    ) : m.attachments?.length ? (
                      m.attachments.map((photo) => (
                        <div key={photo.id} className="photo-message">
                          <PhotoTile
                            photo={photo}
                            open={() => setViewing(photo)}
                          />
                          {photo.caption && <p>{photo.caption}</p>}
                        </div>
                      ))
                    ) : (
                      <p>{m.body}</p>
                    )}
                    <span className="message-meta">
                      <time
                        dateTime={m.created_at}
                        title={new Date(m.created_at).toLocaleString("ru-RU")}
                      >
                        {clock(m.created_at)}
                      </time>
                      {own && <Delivery id={m.id} receipt={receipt} />}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
          {outbox &&
            queued.map((item, index) => {
              const prior = index ? queued[index - 1] : items.at(-1);
              const day = dateLabel(item.created_at);
              return (
                <div key={item.client_id}>
                  {(!prior || dateLabel(prior.created_at) !== day) && (
                    <div className="day">
                      <span>{day}</span>
                    </div>
                  )}
                  <OutgoingBubble
                    item={item}
                    user={user}
                    outbox={outbox}
                    open={setViewing}
                  />
                </div>
              );
            })}
        </div>
        <div className="sr-only">
          {announcements.map((m) => (
            <p key={m.id}>
              {dialog.peer.username}: {previewText(m)}
            </p>
          ))}
        </div>
      </div>
      <div className="composer">
        {unseen && (
          <button
            className="new-messages"
            onClick={() => {
              scroll.current?.scrollTo({
                top: scroll.current.scrollHeight,
                behavior: reduceMotion() ? "instant" : "smooth",
              });
              setUnseen(false);
            }}
          >
            <ArrowDown size={15} /> Новые сообщения
          </button>
        )}
        <ErrorBox message={draft.error || error} />
        {error && !items.length && (
          <button className="text-link" onClick={() => setRetry((n) => n + 1)}>
            Обновить историю
          </button>
        )}
        {offline && !outbox ? (
          <p className="center-info">
            Для отправки без сети требуется локальное хранилище.
          </p>
        ) : (
          <>
            <div className={"preview-slot" + (file ? " expanded" : "")}>
              <div>
                {file && (
                  <AttachmentPreview
                    {...draft}
                    file={file}
                    onRemove={() => {
                      updateDraft(dialog.id, { body });
                      draftBox.current?.focus();
                    }}
                  />
                )}
              </div>
            </div>
            <form onSubmit={send}>
              <IconButton
                label="Прикрепить"
                aria-haspopup="dialog"
                aria-expanded={!!picking}
                disabled={sending}
                onClick={(e) => setPicking(e.currentTarget)}
              >
                <Paperclip size={20} />
              </IconButton>
              <textarea
                ref={draftBox}
                aria-label="Текст сообщения"
                placeholder={
                  file
                    ? "Добавьте подпись…"
                    : offline
                      ? "Напишите сообщение без сети…"
                      : "Напишите сообщение…"
                }
                rows={1}
                readOnly={sending}
                value={body}
                onBlur={typing.stop}
                onChange={(e) => {
                  typing.change(e.target.value);
                  updateDraft(dialog.id, {
                    body: e.target.value,
                    attachment:
                      attachment && draft.error
                        ? { ...attachment, clientId: operationId() }
                        : attachment,
                  });
                }}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    void send();
                  }
                }}
              />
              <button
                className="send"
                aria-label="Отправить сообщение"
                disabled={
                  sending || (!file && !body.trim()) || [...body].length > 4000
                }
              >
                <ArrowUp size={20} />
              </button>
            </form>
            <div className="composer-hint">
              <span>
                <CornerDownLeft size={12} /> Enter — отправить · Shift + Enter —
                новая строка
              </span>
              <span className={Array.from(body).length > 4000 ? "invalid" : ""}>
                {Array.from(body).length} / 4000
              </span>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
