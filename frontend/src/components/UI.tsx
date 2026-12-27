import { AlertCircle, ArrowRight, MessagesSquare } from "lucide-react";
import { ThemePicker } from "./ThemePicker";
import type { ButtonHTMLAttributes, ReactNode } from "react";

export function focusHeading(node: HTMLHeadingElement | null) {
  node?.focus({ preventScroll: true });
}

export function Brand() {
  return (
    <div className="brand">
      <span className="logomark" aria-hidden="true">
        <i />
        <b />
      </span>
      <span>
        iMSIT<span className="brand-light">Chat</span>
      </span>
    </div>
  );
}
export function SiteHeader({
  children,
  online,
  status,
}: {
  children?: ReactNode;
  online?: boolean;
  status?: string;
}) {
  return (
    <header className="site-head">
      <div className="identity">
        <Brand />
        {online === undefined && (
          <span className="product-kind">Личные сообщения</span>
        )}
        {(status || online === false) && (
          <span className="status" role="status">
            <i aria-hidden="true" />
            {status || "Подключение…"}
          </span>
        )}
      </div>
      <div className="head-actions">
        <ThemePicker />
        {children}
      </div>
    </header>
  );
}

export function ErrorBox({ message }: { message: string }) {
  return message ? (
    <div className="error-box" role="alert">
      <AlertCircle size={17} />
      <span>{message}</span>
    </div>
  ) : null;
}
export function IconButton({
  label,
  children,
  ...attrs
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={label}
      title={label}
      {...attrs}
    >
      {children}
    </button>
  );
}
export function Avatar({ name }: { name: string }) {
  const tone = name.charCodeAt(0) % 4;
  return (
    <span aria-hidden="true" className={"avatar tone-" + tone}>
      {name.slice(0, 2).toUpperCase()}
    </span>
  );
}

export function EmptyChat({
  searching,
  offline,
}: {
  searching: boolean;
  offline: boolean;
}) {
  return (
    <section className="empty-detail">
      <MessagesSquare
        className="empty-icon"
        size={36}
        strokeWidth={1.4}
        aria-hidden="true"
      />
      <h2>Ваши сообщения</h2>
      <p>
        {offline
          ? "Откройте сохранённый диалог из списка."
          : searching
            ? "Найдите собеседника по имени в панели слева."
            : "Откройте диалог из списка или начните новую переписку."}
      </p>
      {!offline && !searching && (
        <a className="secondary" href="#/new">
          Найти собеседника <ArrowRight size={16} />
        </a>
      )}
    </section>
  );
}
