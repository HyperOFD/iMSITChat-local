import { Mobile } from "../offline/archive";
import {
  useContext,
  useEffect,
  useRef,
  useState,
  useLayoutEffect,
} from "react";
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

export function attachmentError(file: File, kind: UploadKind) {
  if (!file.size) return "Выберите непустой файл.";
  if (kind === "photo" && !photoFormats.includes(file.type))
    return "Выберите фотографию JPEG, PNG или WebP.";
  if (file.size > 15 * 1024 * 1024)
    return "Вложение должно быть не больше 15 МБ.";
  return "";
}
export type ViewablePhoto = Photo | { file: File; caption: string };

export interface Draft {
  clientId?: string;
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
  const { offline } = useContext(Mobile);
  const name = file.original_name;
  return (
    <div className="file-message">
      <a
        className="file-card"
        aria-label={
          (offline ? "Файл доступен при подключении " : "Скачать файл ") + name
        }
        aria-disabled={offline}
        href={
          offline
            ? undefined
            : androidClient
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
        {!offline && <Download size={18} />}
      </a>
      {file.caption && <p>{file.caption}</p>}
    </div>
  );
}

export function AttachmentPreview({
  attachment,
  file,
  upload,
  sending,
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
        disabled={!!sending && (!upload || progress >= 100)}
        onClick={upload ? () => upload.abort() : onRemove}
      >
        <X size={18} />
      </IconButton>
    </div>
  );
}

// A single full-size blob serves both the tile and the viewer offline.
// Keep object URLs alive only while the matching image is mounted.
function usePhoto(id: number | File, thumbnail: boolean) {
  const { archive, offline } = useContext(Mobile);
  const [cached, setCached] = useState<string | null>();
  useEffect(() => {
    if (id instanceof File) {
      const url = URL.createObjectURL(id);
      setCached(url);
      return () => URL.revokeObjectURL(url);
    }
    if (!archive) return;
    let live = true;
    let url: string | undefined;
    const load = async () => {
      const blob = await (
        offline || thumbnail ? archive.store.photo(id) : archive.fullPhoto(id)
      ).catch(() => undefined);
      if (!live || url) return;
      if (blob) url = URL.createObjectURL(blob);
      setCached(url ?? null);
    };
    setCached(undefined);
    archive.images.addEventListener(String(id), load);
    void load();
    return () => {
      live = false;
      archive.images.removeEventListener(String(id), load);
      if (url) URL.revokeObjectURL(url);
    };
  }, [archive, id, offline, thumbnail]);
  if (id instanceof File || (archive && cached !== null)) return cached;
  if (offline) return null;
  return attachmentUrl(id) + (thumbnail ? "?thumbnail=true" : "");
}

export function PhotoTile({
  photo,
  open,
}: {
  photo: ViewablePhoto;
  open: () => void;
}) {
  const src = usePhoto("file" in photo ? photo.file : photo.id, true);
  const [broken, setBroken] = useState("");
  return (
    <button
      type="button"
      className="photo-tile"
      aria-label="Открыть фотографию"
      style={{
        aspectRatio:
          "file" in photo
            ? "4 / 3"
            : String(Math.max(0.75, Math.min(2, photo.width / photo.height))),
      }}
      onClick={open}
    >
      {src === undefined ? null : !src || broken === src ? (
        <span>
          <ImageOff size={20} /> {src ? "Открыть фото" : "Фото не сохранено"}
        </span>
      ) : (
        <img src={src} alt="" loading="lazy" onError={() => setBroken(src)} />
      )}
    </button>
  );
}

export function PhotoViewer({
  photo,
  onClose,
}: {
  photo: ViewablePhoto;
  onClose: () => void;
}) {
  const { offline } = useContext(Mobile);
  const src = usePhoto("file" in photo ? photo.file : photo.id, false);
  const { ref, close } = useModal();
  const image = useRef<HTMLImageElement>(null);
  const from = useRef<DOMRect | null>(null);
  const [zoom, setZoom] = useState(false);
  const [broken, setBroken] = useState("");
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
          {"file" in photo
            ? "Фотография в очереди"
            : photo.width + " × " + photo.height}
        </span>
        <IconButton label={label} disabled={!loaded} onClick={toggleZoom}>
          {zoom ? <ZoomOut /> : <ZoomIn />}
        </IconButton>
        {!offline && "id" in photo && (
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
        )}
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
        {src === undefined ? (
          <span role="status">Загрузка…</span>
        ) : src === null ? (
          <p role="status">
            Фото ещё не сохранено. Дождитесь подключения к серверу.
          </p>
        ) : broken === src ? (
          <p role="alert">Не удалось загрузить фото. Откройте его ещё раз.</p>
        ) : (
          <>
            {!loaded && <span role="status">Загрузка…</span>}
            <img
              ref={image}
              className={loaded ? "loaded" : ""}
              src={src}
              alt="Фотография из переписки"
              onLoad={() => setLoaded(true)}
              onError={() => setBroken(src)}
              onClick={toggleZoom}
            />
          </>
        )}
      </div>
      {photo.caption && <p className="photo-caption">{photo.caption}</p>}
    </dialog>
  );
}
