import { AlertCircle, ArrowRight, MessagesSquare } from "lucide-react";
import { Avatar } from "./Avatar";
import { ThemeToggle } from "./ThemePicker";
import type { Peer } from "../api/client";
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
        {online === undefined && <ThemeToggle compact />}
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
export function ProfileIdentity({ peer }: { peer: Peer }) {
  return (
    <>
      <Avatar peer={peer} />
      <div className="profile-detail">
        <strong dir="auto">{peer.display_name || peer.username}</strong>
        <small>@{peer.username}</small>
      </div>
    </>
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
            ? "Найдите собеседника по логину в панели слева."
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
