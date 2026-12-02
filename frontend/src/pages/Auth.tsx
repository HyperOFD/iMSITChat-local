import { ServerSettings } from "../components/ServerSettings";
import { useState, useRef, type FormEvent } from "react";
import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { api, ApiError, explain, type User } from "../api/client";
import {
  SiteHeader,
  ErrorBox,
  focusHeading,
  IconButton,
} from "../components/UI";

export function Auth({
  register,
  onLogin,
}: {
  register: boolean;
  onLogin: (u: User) => void;
}) {
  const [name, setName] = useState(""),
    [password, setPassword] = useState(""),
    [visible, show] = useState(false);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (lock.current) return;
    if (!/^[A-Za-z0-9_]{3,32}$/.test(name.trim())) {
      setError("Введите имя из 3–32 латинских букв, цифр или знаков _.");
      return;
    }
    if (
      [...password].length < 8 ||
      [...password].length > 128 ||
      !password.trim()
    ) {
      setError("Введите пароль длиной от 8 до 128 символов.");
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    const credentials = { username: name.trim(), password };
    try {
      if (register) await api<User>("/register", credentials);
      onLogin(await api<User>("/login", credentials));
    } catch (reason) {
      setError(
        reason instanceof ApiError && reason.fields
          ? Object.values(reason.fields).join(" ")
          : explain(reason),
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <SiteHeader />
      <main className="auth-main" aria-labelledby="auth-title">
        <div className="auth-layout">
          <div className="auth-intro">
            <h1 id="auth-title" tabIndex={-1} ref={focusHeading}>
              {register ? "Регистрация" : "Вход в аккаунт"}
            </h1>
            <p className="subtitle">
              {register
                ? "Придумайте имя, по которому вас смогут найти собеседники."
                : "Введите имя пользователя и пароль, чтобы открыть свои диалоги."}
            </p>
          </div>
          <div className="auth-card">
            <form className="auth-form" onSubmit={submit} noValidate>
              <label htmlFor="username">Имя пользователя</label>
              <div className="input-wrap">
                <input
                  id="username"
                  placeholder={register ? "Например, alex" : "Ваше имя"}
                  aria-describedby={register ? "username-hint" : undefined}
                  value={name}
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>
              {register && (
                <small id="username-hint">
                  От 3 до 32 символов. Латинские буквы, цифры и нижнее
                  подчёркивание.
                </small>
              )}
              <label htmlFor="password">Пароль</label>
              <div className="input-wrap">
                <input
                  id="password"
                  type={visible ? "text" : "password"}
                  placeholder={register ? "От 8 символов" : "Введите пароль"}
                  autoComplete={register ? "new-password" : "current-password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
                <IconButton
                  label={visible ? "Скрыть пароль" : "Показать пароль"}
                  onClick={() => show(!visible)}
                >
                  {visible ? <EyeOff size={17} /> : <Eye size={17} />}
                </IconButton>
              </div>
              <ErrorBox message={error} />
              <button disabled={busy} className="primary submit">
                {busy ? "Подождите…" : register ? "Создать аккаунт" : "Войти"}
                <ArrowRight size={17} aria-hidden="true" />
              </button>
            </form>
            <p className="auth-switch">
              {register ? "Уже есть аккаунт?" : "Нет аккаунта?"}{" "}
              <a href={register ? "#/login" : "#/register"}>
                {register ? "Войти" : "Регистрация"}
              </a>
            </p>
            <ServerSettings />
          </div>
        </div>
      </main>
    </>
  );
}
