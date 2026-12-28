import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, LogOut, Pencil, ShieldCheck } from "lucide-react";
import { api, ApiError, explain, uploadAvatar, type User } from "../api/client";
import { attachmentError, photoFormats } from "../features/Photos";
import { ServerSettings } from "../components/ServerSettings";
import { ThemeToggle } from "../components/ThemePicker";
import { Avatar } from "../components/Avatar";
import {
  ErrorBox,
  focusHeading,
  IconButton,
  ProfileIdentity,
} from "../components/UI";

type Field = "display_name" | "status";

interface Props {
  user: User;
  offline: boolean;
  onChange: (user: User) => void;
  onBack: () => void;
  onLogout: () => void;
  leaving: boolean;
}

export function Profile({
  user,
  offline,
  onChange,
  onBack,
  onLogout,
  leaving,
}: Props) {
  const [editing, setEditing] = useState<Field | File | "remove">();
  const photo = editing instanceof File ? editing : undefined;
  const removing = editing === "remove";
  const field =
    editing === "display_name" || editing === "status" ? editing : undefined;
  const [preview, setPreview] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const restoreFocus = useRef<Field | "avatar" | null>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!photo) return;
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  function choose(file?: File) {
    if (!file || busy || editing) return;
    const reason = attachmentError(file, "photo");
    setError(reason);
    if (!reason) setEditing(file);
  }

  function edit(key: Field) {
    setEditing(key);
    setValue(user[key] ?? "");
    setError("");
  }
  function finish() {
    restoreFocus.current = field ?? "avatar";
    setEditing(undefined);
    setPreview("");
    setError("");
  }
  useLayoutEffect(() => {
    if (restoreFocus.current) {
      list.current
        ?.querySelector<HTMLButtonElement>(
          `[data-edit="${restoreFocus.current}"]`,
        )
        ?.focus();
      restoreFocus.current = null;
    }
  }, [editing, busy]);

  function back() {
    if (busy) return;
    if (editing) finish();
    else onBack();
  }
  useEffect(() => {
    function dismiss(event: Event) {
      event.preventDefault();
      back();
    }
    window.addEventListener("imsit-back", dismiss);
    return () => window.removeEventListener("imsit-back", dismiss);
  });
  useEffect(() => () => pending.current?.abort(), []);

  const status = field === "status";
  const limit = status ? 140 : 64;
  const length = [...value.trim()].length;
  async function save(text = value.trim()) {
    if (offline || pending.current || !editing) return;
    if (field && [...text].length > limit) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      let updated: User;
      if (removing) {
        updated = await api<User>("/me/avatar/delete", {}, controller.signal);
      } else if (photo) {
        updated = await uploadAvatar(photo, controller.signal);
      } else {
        if (!field) return;
        updated = await api<User>(
          "/me/profile",
          { [field]: text },
          controller.signal,
        );
      }
      if (controller.signal.aborted) return;
      onChange(updated);
      finish();
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (reason instanceof ApiError && [404, 405].includes(reason.status))
        setError("Для изменения профиля обновите сервер iMSITChat.");
      else
        setError(
          reason instanceof ApiError
            ? (reason.fields?.[field ?? "file"] ?? reason.message)
            : explain(reason),
        );
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const editor = editing && (
    <form
      className="auth-form profile-editor"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") back();
      }}
    >
      {removing ? (
        <div className="photo-preview">
          <Avatar peer={user} />
          <div>
            <strong>Удалить фото профиля?</strong>
            <span>Вместо фото появятся инициалы.</span>
          </div>
        </div>
      ) : photo ? (
        <div className="photo-preview">
          {preview && (
            <img
              className="avatar"
              src={preview}
              alt="Предпросмотр фото профиля"
              onError={() => {
                finish();
                setError("Выберите исправное фото JPEG, PNG или WebP.");
              }}
            />
          )}
          <div>
            <strong>Фото профиля</strong>
            <span>Видно другим пользователям</span>
          </div>
        </div>
      ) : (
        <>
          <label htmlFor="profile-value">{status ? "Статус" : "Имя"}</label>
          <div className="input-wrap">
            <input
              autoFocus
              id="profile-value"
              value={value}
              placeholder={status ? "Введите статус" : user.username}
              onChange={(event) => setValue(event.target.value)}
              disabled={busy}
              aria-describedby="profile-hint"
              aria-invalid={length > limit}
            />
          </div>
          <small
            id="profile-hint"
            className={length > limit ? "invalid" : undefined}
          >
            {status
              ? "Виден другим пользователям"
              : "Имя видят другие пользователи"}
            {" · "}
            {length}/{limit}
          </small>
        </>
      )}
      <ErrorBox message={error} />
      <div className="profile-buttons">
        <button
          className="primary"
          disabled={
            busy ||
            offline ||
            (field
              ? length > limit || value.trim() === (user[field] ?? "")
              : !!photo && !preview)
          }
        >
          {removing
            ? busy
              ? "Удаление…"
              : "Удалить"
            : busy
              ? "Сохранение…"
              : "Сохранить"}
        </button>
        <button
          type="button"
          autoFocus={!field}
          className="secondary"
          disabled={busy}
          onClick={finish}
        >
          Отмена
        </button>
        {status && user.status && (
          <button
            type="button"
            className="text-link"
            disabled={busy || offline}
            onClick={() => void save("")}
          >
            Удалить статус
          </button>
        )}
      </div>
    </form>
  );

  const canEdit = !editing && !busy && !offline && !leaving;
  return (
    <main className="admin profile">
      <div className="side-title">
        <IconButton label="Назад" onClick={back} disabled={busy}>
          <ArrowLeft />
        </IconButton>
        <h1 tabIndex={-1} ref={focusHeading}>
          Профиль
        </h1>
      </div>
      {/* Keep the input mounted while Android pauses the WebView for its picker. */}
      <input
        ref={picker}
        type="file"
        hidden
        aria-label="Выбрать фото профиля"
        accept={photoFormats.join(",")}
        onChange={(event) => {
          choose(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <ul ref={list}>
        <li className="profile-person">
          {editing && !status ? (
            editor
          ) : (
            <>
              <ProfileIdentity peer={user} />
              {canEdit && (
                <IconButton
                  label="Изменить имя"
                  data-edit="display_name"
                  onClick={() => edit("display_name")}
                >
                  <Pencil size={17} />
                </IconButton>
              )}
              {!field && !offline && (
                <div className="profile-buttons">
                  <button
                    className="text-link"
                    type="button"
                    data-edit="avatar"
                    disabled={!canEdit}
                    onClick={() => picker.current?.click()}
                  >
                    {user.avatar_id ? "Изменить фото" : "Загрузить фото"}
                  </button>
                  {user.avatar_id && (
                    <button
                      type="button"
                      className="settings-link"
                      disabled={!canEdit}
                      onClick={() => {
                        setError("");
                        setEditing("remove");
                      }}
                    >
                      Удалить фото
                    </button>
                  )}
                </div>
              )}
              {!field && <ErrorBox message={error} />}
            </>
          )}
        </li>
        <li>
          {status ? (
            editor
          ) : user.status ? (
            <>
              <div className="profile-detail">
                <small>Статус</small>
                <p dir="auto">{user.status}</p>
              </div>
              {canEdit && (
                <IconButton
                  label="Изменить статус"
                  data-edit="status"
                  onClick={() => edit("status")}
                >
                  <Pencil size={17} />
                </IconButton>
              )}
            </>
          ) : (
            <button
              type="button"
              className="text-link"
              data-edit="status"
              disabled={!canEdit}
              onClick={() => edit("status")}
            >
              {offline ? "Статус не задан" : "Установить статус"}
            </button>
          )}
        </li>
      </ul>
      <div className="profile-actions">
        <ThemeToggle />
        <ServerSettings />
        {!offline && user.role === "admin" && (
          <a className="settings-link" href="#/admin">
            <ShieldCheck size={17} /> Пользователи
          </a>
        )}
        <button
          type="button"
          className="text-link"
          onClick={onLogout}
          disabled={leaving || offline || busy}
        >
          <LogOut size={17} /> Выйти
        </button>
      </div>
    </main>
  );
}
