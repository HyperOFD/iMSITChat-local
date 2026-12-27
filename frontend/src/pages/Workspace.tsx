import { Archive, Mobile } from "../offline/archive";
import type { Store } from "../offline/store";
import { androidClient } from "../platform";
import { ServerSettings } from "../components/ServerSettings";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  LogOut,
  Mail,
  MessageSquarePlus,
  SquarePen,
  Search,
  ShieldCheck,
} from "lucide-react";
import {
  api,
  clock,
  explain,
  previewText,
  type Dialog,
  type Message,
  type User,
} from "../api/client";
import {
  Avatar,
  SiteHeader,
  EmptyChat,
  focusHeading,
  ErrorBox,
  IconButton,
} from "../components/UI";
import { People } from "../features/People";
import { activityLabel } from "../features/activity";
import { useEvents } from "../features/useEvents";
import { Admin } from "./Admin";
import { Chat } from "./Chat";
import type { Draft } from "../features/Photos";
import { reduceMotion } from "../features/useModal";

export function Workspace({
  user,
  route,
  onLogout,
  confirmed,
  store,
  storageError,
}: {
  confirmed: boolean;
  store?: Store;
  storageError: boolean;
  user: User;
  route: string;
  onLogout: () => void;
}) {
  const offline = androidClient && !confirmed;
  const [failed, setFailed] = useState(false);
  const [progress, setProgress] = useState("");
  const unavailable = failed || storageError;
  const archive = useMemo(
    () =>
      store && (!unavailable || offline)
        ? new Archive(store, () => setFailed(true), setProgress)
        : undefined,
    [store, unavailable, offline],
  );
  useLayoutEffect(() => {
    setProgress("");
    return () => archive?.stop();
  }, [archive]);
  const [dialogs, setDialogs] = useState<Dialog[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [rev, setRev] = useState(0),
    [query, setQuery] = useState(""),
    [leaving, setLeaving] = useState(false);
  const listener = useRef<((m: Message) => void) | null>(null),
    fetchId = useRef(0);
  const [drafts, setDrafts] = useState(new Map<number, Draft>());
  const pending = useRef(new Map<number, AbortController>());
  useEffect(() => {
    const uploads = pending.current;
    return () => uploads.forEach((upload) => upload.abort());
  }, []);
  function updateDraft(id: number, draft?: Draft) {
    if (draft?.upload) pending.current.set(id, draft.upload);
    else pending.current.delete(id);
    setDrafts((old) => {
      const next = new Map(old);
      if (draft) next.set(id, draft);
      else next.delete(id);
      return next;
    });
  }
  const rows = useRef(dialogs);
  rows.current = dialogs;
  // Render the saved list even if /me or the LAN identity check is pending.
  useEffect(() => {
    if (!store) return;
    let live = true;
    void store
      .dialogs()
      .then((list) => {
        if (!live) return;
        setDialogs((old) => (old.length ? old : list.sort(byLatest)));
        setLoading(false);
      })
      .catch(() => setFailed(true));
    return () => {
      live = false;
    };
  }, [store]);

  const refresh = useCallback(async () => {
    if (offline) return;
    const id = ++fetchId.current;
    try {
      const list = await api<Dialog[]>("/dialogs");
      if (id !== fetchId.current) return;
      setError("");
      archive?.refresh(list);
      setDialogs((old) =>
        list
          .map((d) => {
            const prior = old.find((p) => p.id === d.id);
            return prior &&
              (prior.last_message?.id ?? 0) > (d.last_message?.id ?? 0)
              ? prior
              : d;
          })
          .sort(byLatest),
      );
    } catch (e) {
      if (id === fetchId.current) setError(explain(e));
    } finally {
      if (id === fetchId.current) setLoading(false);
    }
  }, [offline, archive]);
  useEffect(() => {
    if (offline) {
      setLoading(false);
      setError("");
      return;
    }
    void refresh();
    // Also repair missed events when the socket silently stalls or only REST works.
    const timer = androidClient ? setInterval(refresh, 30000) : undefined;
    return () => {
      clearInterval(timer);
      fetchId.current++;
    };
  }, [refresh, offline]);
  const onMessage = (m: Message) => {
    archive?.receive(m);
    listener.current?.(m);
    if (!rows.current.some((d) => d.id === m.dialog_id)) {
      void refresh();
      return;
    }
    setDialogs((old) =>
      old
        .map((d) =>
          d.id === m.dialog_id && (d.last_message?.id ?? 0) < m.id
            ? { ...d, last_message: m }
            : d,
        )
        .sort(byLatest),
    );
  };
  const { online, activity, sendTyping } = useEvents(
    onMessage,
    () => {
      setError("");
      setRev((n) => n + 1);
      void refresh();
    },
    confirmed,
  );
  const searching = !offline && route === "/new",
    admin = !offline && route === "/admin" && user.role === "admin";
  const match = route.match(/^\/dialogs\/(\d+)$/);
  const did = match ? Number(match[1]) : null,
    selected = dialogs.find((d) => d.id === did);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const wantsFocus = useRef(false);
  useLayoutEffect(() => {
    wantsFocus.current = true;
    const userFocused = () => {
      wantsFocus.current = false;
    };
    document.addEventListener("focusin", userFocused);
    return () => document.removeEventListener("focusin", userFocused);
  }, [route]);
  useLayoutEffect(() => {
    if (wantsFocus.current && detailHeading.current) {
      focusHeading(detailHeading.current);
      wantsFocus.current = false;
    }
  }, [route, selected?.id, loading]);
  const filtered = dialogs.filter((d) =>
    d.peer.username.includes(query.trim().toLowerCase()),
  );
  // Animate a conversation moving up when its latest message changes. Layout
  // offsets are independent of scroll and of the previous animation's transform.
  const list = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const container = list.current;
    const before = positions.current;
    const next = new Map<string, number>();
    positions.current = next;
    if (!container?.clientHeight || query || reduceMotion()) return;
    for (const row of container.querySelectorAll<HTMLAnchorElement>(
      ".dialog-row",
    )) {
      const top = row.offsetTop;
      next.set(row.hash, top);
      const old = before.get(row.hash);
      if (
        old === undefined ||
        top === old ||
        Math.abs(old - top) > container.clientHeight
      )
        continue;
      row.animate(
        [
          { transform: "translateY(" + (old - top) + "px)" },
          { transform: "none" },
        ],
        { duration: 255, easing: "cubic-bezier(.2,.8,.2,1)" },
      );
    }
  }, [dialogs, query, route, loading]);
  async function leave() {
    setLeaving(true);
    try {
      await api("/logout", {});
      onLogout();
    } catch (e) {
      setError(explain(e));
      setLeaving(false);
    }
  }
  function open(d: Dialog) {
    fetchId.current++;
    setLoading(false);
    archive?.refresh([d], false);
    setDialogs((old) => [d, ...old.filter((x) => x.id !== d.id)]);
    setQuery("");
    location.hash = "/dialogs/" + d.id;
  }
  return (
    <div className="workspace">
      <SiteHeader online={online} status={offline ? "Офлайн" : progress}>
        <ServerSettings compact />
        <span className="head-divider" />
        <span className="account" title={"@" + user.username}>
          <Avatar name={user.username} />
          <span className="user-name">@{user.username}</span>
        </span>
        {!offline && user.role === "admin" && (
          <a
            className="icon-btn"
            href="#/admin"
            title="Пользователи"
            aria-label="Пользователи"
          >
            <ShieldCheck size={19} />
          </a>
        )}
        <IconButton label="Выйти" onClick={leave} disabled={leaving || offline}>
          <LogOut size={18} />
        </IconButton>
      </SiteHeader>
      {unavailable && (
        <div className="workspace-error">
          <ErrorBox message="Не удалось сохранить данные на телефоне. Проверьте свободное место." />
        </div>
      )}
      {error && !offline && (
        <div className="workspace-error">
          <ErrorBox message={error} />
          <button
            className="text-link"
            onClick={() => {
              setError("");
              void refresh();
            }}
          >
            Повторить
          </button>
        </div>
      )}
      {admin ? (
        <Admin />
      ) : (
        <main className={"desk " + (did !== null ? "detail-open" : "")}>
          <aside className="sidebar">
            {searching ? (
              <People
                onOpen={open}
                onBack={() => (location.hash = "/dialogs")}
              />
            ) : (
              <>
                <div className="side-title">
                  <h1
                    tabIndex={-1}
                    ref={route === "/dialogs" ? focusHeading : undefined}
                  >
                    Диалоги
                  </h1>
                  <button
                    className="add"
                    disabled={offline}
                    aria-label="Новый диалог"
                    title="Новый диалог"
                    onClick={() => (location.hash = "/new")}
                  >
                    <SquarePen size={19} />
                  </button>
                </div>
                <label className="search-box">
                  <Search size={17} />
                  <input
                    aria-label="Поиск по диалогам"
                    placeholder="Поиск по диалогам"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
                <div ref={list} className="side-list">
                  {loading ? (
                    <p className="side-empty">Загрузка диалогов…</p>
                  ) : filtered.length ? (
                    filtered.map((d) => (
                      <a
                        className={
                          "dialog-row " + (did === d.id ? "active" : "")
                        }
                        key={d.id}
                        href={"#/dialogs/" + d.id}
                        aria-current={did === d.id ? "page" : undefined}
                      >
                        <span
                          className="peer-avatar"
                          title={activityLabel(activity[d.id])}
                        >
                          <Avatar name={d.peer.username} />
                          {activity[d.id]?.online && (
                            <i aria-label="В сети" role="img" />
                          )}
                        </span>
                        <div>
                          <strong>{d.peer.username}</strong>
                          <p
                            className={
                              activity[d.id]?.typing
                                ? "typing-preview"
                                : undefined
                            }
                          >
                            {activity[d.id]?.typing
                              ? "Печатает…"
                              : d.last_message
                                ? (d.last_message.sender_id === user.id
                                    ? "Вы: "
                                    : "") + previewText(d.last_message)
                                : "Нет сообщений"}
                          </p>
                        </div>
                        {d.last_message && (
                          <time>{clock(d.last_message.created_at)}</time>
                        )}
                      </a>
                    ))
                  ) : (
                    <div className="side-empty">
                      <Mail />
                      <strong>
                        {query
                          ? "Диалоги не найдены"
                          : offline
                            ? "Нет сохранённых диалогов"
                            : "Пока нет диалогов"}
                      </strong>
                      {!query && !offline && (
                        <button
                          className="text-link"
                          onClick={() => (location.hash = "/new")}
                        >
                          <MessageSquarePlus size={15} /> Начать переписку
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </aside>
          {selected ? (
            <Mobile.Provider value={{ archive, offline }}>
              <Chat
                key={selected.id}
                heading={detailHeading}
                dialog={selected}
                user={user}
                revision={rev}
                activity={activity[selected.id]}
                sendTyping={sendTyping}
                listener={listener}
                draft={drafts.get(selected.id) ?? { body: "" }}
                updateDraft={updateDraft}
                onSaved={onMessage}
              />
            </Mobile.Provider>
          ) : did !== null && loading ? (
            <section className="empty-detail" role="status">
              Загрузка чата…
            </section>
          ) : did !== null ? (
            <section className="empty-detail">
              <h2 tabIndex={-1} ref={detailHeading}>
                Диалог недоступен
              </h2>
              <a className="text-link" href="#/dialogs">
                К списку диалогов
              </a>
            </section>
          ) : (
            <EmptyChat searching={searching} offline={offline} />
          )}
        </main>
      )}
    </div>
  );
}

function byLatest(a: Dialog, b: Dialog) {
  return (b.last_message?.id ?? 0) - (a.last_message?.id ?? 0) || b.id - a.id;
}
