import { useEffect, useRef, useState, useLayoutEffect } from "react";
import { Download, X, ZoomIn, ZoomOut, ImageOff, FileText } from "lucide-react";
import { useModal, reduceMotion } from "./useModal";
import {
  attachmentUrl,
  type Photo,
  type SharedFile,
  type UploadKind,
} from "../api/client";
import { IconButton } from "../components/UI";
import { androidClient } from "../platform";

export const photoFormats = ["image/jpeg", "image/png", "image/webp"];

export interface Draft {
  body: string;
  attachment?: { file: File; clientId: string; kind: UploadKind };
  upload?: AbortController;
  sending?: boolean;
  progress?: number;
  error?: string;
}

// LAN clients run over HTTP, where crypto.randomUUID may be unavailable.
export function operationId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

function formatSize(bytes: number) {
  return bytes < 1048576
    ? Math.ceil(bytes / 1024) + " КБ"
    : (bytes / 1048576).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) +
        " МБ";
}

export function FileCard({ file }: { file: SharedFile }) {
  const name = file.original_name;
  return (
    <div className="file-message">
      <a
        className="file-card"
        aria-label={"Скачать файл " + name}
        href={
          androidClient
            ? "imsitchat://file/" +
              file.id +
              "?name=" +
              encodeURIComponent(name)
            : attachmentUrl(file.id) + "?download=true"
        }
        download={androidClient ? undefined : name}
      >
        <span className="file-emblem">
          <FileText size={22} />
        </span>
        <span>
          <strong dir="auto">{name}</strong>
          <small>{formatSize(file.size)}</small>
        </span>
        <Download size={18} />
      </a>
      {file.caption && <p>{file.caption}</p>}
    </div>
  );
}

export function AttachmentPreview({
  attachment,
  file,
  upload,
  progress = 0,
  onRemove,
}: Draft & { file: File; onRemove: () => void }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (attachment?.kind !== "photo") return;
    const preview = URL.createObjectURL(file);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [file, attachment?.kind]);
  return (
    <div className="photo-preview">
      {attachment?.kind === "file" ? (
        <span className="file-emblem">
          <FileText size={24} />
        </span>
      ) : (
        url && <img src={url} alt="Предпросмотр фотографии" />
      )}
      <div>
        <strong dir="auto">{file.name}</strong>
        {upload ? (
          <span role="status">
            {progress < 100 ? "Загрузка · " + progress + "%" : "Сохранение…"}
            <progress
              aria-label="Загрузка вложения"
              value={progress}
              max="100"
            />
          </span>
        ) : (
          <span>
            {formatSize(file.size)}
            {attachment?.kind === "file" && " · Без сжатия"}
          </span>
        )}
      </div>
      <IconButton
        label={
          upload
            ? "Отменить загрузку"
            : attachment?.kind === "file"
              ? "Убрать файл"
              : "Убрать фотографию"
        }
        disabled={!!upload && progress >= 100}
        onClick={upload ? () => upload.abort() : onRemove}
      >
        <X size={18} />
      </IconButton>
    </div>
  );
}

export function PhotoTile({ photo, open }: { photo: Photo; open: () => void }) {
  const [failed, setFailed] = useState(false);
  return (
    <button
      type="button"
      className="photo-tile"
      aria-label="Открыть фотографию"
      style={{
        aspectRatio: String(
          Math.max(0.75, Math.min(2, photo.width / photo.height)),
        ),
      }}
      onClick={open}
    >
      {failed ? (
        <span>
          <ImageOff size={20} /> Открыть фото
        </span>
      ) : (
        <img
          src={attachmentUrl(photo.id) + "?thumbnail=true"}
          alt=""
          loading="lazy"
          onError={() => setFailed(true)}
        />
      )}
    </button>
  );
}

export function PhotoViewer({
  photo,
  onClose,
}: {
  photo: Photo;
  onClose: () => void;
}) {
  const { ref, close } = useModal();
  const image = useRef<HTMLImageElement>(null);
  const from = useRef<DOMRect | null>(null);
  const [zoom, setZoom] = useState(false);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  function toggleZoom() {
    if (!loaded) return;
    from.current = image.current?.getBoundingClientRect() ?? null;
    setZoom(!zoom);
  }
  useLayoutEffect(() => {
    const node = image.current;
    const before = from.current;
    if (!node || !before) return;
    const stage = node.parentElement!;
    stage.scrollLeft = (stage.scrollWidth - stage.clientWidth) / 2;
    stage.scrollTop = (stage.scrollHeight - stage.clientHeight) / 2;
    const after = node.getBoundingClientRect();
    if (!reduceMotion() && after.width) {
      node.animate(
        [
          {
            transform:
              "translate(" +
              (before.left - after.left) +
              "px," +
              (before.top - after.top) +
              "px) scale(" +
              before.width / after.width +
              ")",
            transformOrigin: "top left",
          },
          { transform: "none", transformOrigin: "top left" },
        ],
        { duration: 270, easing: "cubic-bezier(.2,.8,.2,1)" },
      );
    }
  }, [zoom]);
  const label = zoom ? "Уменьшить" : "Увеличить";
  return (
    <dialog
      ref={ref}
      className="photo-viewer"
      aria-label="Просмотр фотографии"
      onClose={onClose}
    >
      <div className="photo-tools">
        <span>
          {photo.width} × {photo.height}
        </span>
        <IconButton label={label} disabled={!loaded} onClick={toggleZoom}>
          {zoom ? <ZoomOut /> : <ZoomIn />}
        </IconButton>
        <a
          className="icon-btn"
          title="Скачать фотографию"
          aria-label="Скачать фотографию"
          download={androidClient ? undefined : "photo-" + photo.id + ".webp"}
          href={
            androidClient
              ? "imsitchat://photo/" + photo.id
              : attachmentUrl(photo.id) + "?download=true"
          }
        >
          <Download />
        </a>
        <IconButton label="Закрыть фотографию" autoFocus onClick={close}>
          <X />
        </IconButton>
      </div>
      <div
        className={"photo-stage" + (zoom ? " zoomed" : "")}
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
      >
        {failed ? (
          <p role="alert">Не удалось загрузить фото. Откройте его ещё раз.</p>
        ) : (
          <>
            {!loaded && <span role="status">Загрузка…</span>}
            <img
              ref={image}
              className={loaded ? "loaded" : ""}
              src={attachmentUrl(photo.id)}
              alt="Фотография из переписки"
              onLoad={() => setLoaded(true)}
              onError={() => setFailed(true)}
              onClick={toggleZoom}
            />
          </>
        )}
      </div>
      {photo.caption && <p className="photo-caption">{photo.caption}</p>}
    </dialog>
  );
}
