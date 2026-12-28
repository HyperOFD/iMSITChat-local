import { Avatar } from "../components/Avatar";
import {
  Check,
  CheckCheck,
  CircleAlert,
  Clock3,
  LoaderCircle,
} from "lucide-react";
import { PhotoTile, type ViewablePhoto } from "./Photos";
import { clock, type Peer, type Receipt } from "../api/client";
import type { Outbox } from "../offline/useOutbox";
import type { Queued } from "../offline/outboxTypes";

export function Delivery({ id, receipt }: { id: number; receipt?: Receipt }) {
  const read = (receipt?.read_id ?? 0) >= id;
  const delivered = read || (receipt?.delivered_id ?? 0) >= id;
  const label = read ? "Прочитано" : delivered ? "Доставлено" : "Отправлено";
  const Icon = delivered ? CheckCheck : Check;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={"delivery" + (read ? " read" : "")}
    >
      <Icon aria-hidden="true" size={17} strokeWidth={read ? 2.6 : 2} />
    </span>
  );
}

export function OutgoingBubble({
  item,
  outbox,
  user,
  open,
}: {
  item: Queued;
  outbox: Outbox;
  user: Peer;
  open: (photo: ViewablePhoto) => void;
}) {
  const photo = item.photo && { file: item.photo, caption: item.body };
  const active = outbox.sending === item.seq;
  const Icon = item.error ? CircleAlert : active ? LoaderCircle : Clock3;
  return (
    <div data-client-id={item.client_id} className="message own">
      <div className="bubble">
        <span className="message-who">
          <Avatar peer={user} />
          Вы
        </span>
        {photo && (
          <div className="photo-message">
            <PhotoTile photo={photo} open={() => open(photo)} />
          </div>
        )}
        {item.body && <p>{item.body}</p>}
        <span className="message-meta">
          <span className={item.error ? "send-error" : ""} role="status">
            <Icon size={14} aria-hidden="true" />
            {item.error
              ? "Не отправлено"
              : active
                ? item.photo && outbox.percent
                  ? "Отправляется… " + outbox.percent + "%"
                  : "Отправляется…"
                : "В очереди"}
          </span>
          <time dateTime={item.created_at}>{clock(item.created_at)}</time>
        </span>
        {item.error && (
          <div className="failed-outgoing">
            <span>{item.error}</span>
            <div>
              <button
                type="button"
                className="text-link"
                onClick={() => outbox.update(item.seq)}
              >
                Повторить
              </button>
              <button
                type="button"
                className="text-link"
                onClick={() => outbox.update(item.seq, true)}
              >
                Убрать из очереди
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
