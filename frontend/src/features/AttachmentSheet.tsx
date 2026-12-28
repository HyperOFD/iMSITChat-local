import { Mobile } from "../offline/archive";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowUp,
  Camera,
  Check,
  FileText,
  Images,
  ImagePlus,
  Music,
  Plus,
  X,
} from "lucide-react";
import { ErrorBox, IconButton } from "../components/UI";
import { type UploadKind } from "../api/client";
import { androidClient } from "../platform";
import { photoFormats } from "./Photos";
import { useModal } from "./useModal";

interface Gallery {
  status: "ready" | "permission" | "system";
  ids: string[];
}

interface Props {
  anchor: HTMLButtonElement;
  onPick: (file: File, kind: UploadKind) => void;
  onClose: () => void;
}

export function AttachmentSheet({ anchor, onPick, onClose }: Props) {
  const { ref, close } = useModal();
  const photoInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const audioInput = useRef<HTMLInputElement>(null);
  const capture = useRef<HTMLInputElement>(null);
  const selection = useRef<{ file: File; kind: UploadKind } | null>(null);

  useLayoutEffect(() => {
    if (androidClient) return;
    const dialog = ref.current!;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const bounds = window.visualViewport;
      const bottom =
        (bounds?.offsetTop ?? 0) + (bounds?.height ?? window.innerHeight);
      const right =
        (bounds?.offsetLeft ?? 0) + (bounds?.width ?? window.innerWidth);
      dialog.style.left =
        Math.max(8, Math.min(rect.left - 4, right - dialog.offsetWidth - 8)) +
        "px";
      dialog.style.top =
        Math.max(
          (bounds?.offsetTop ?? 0) + 8,
          Math.min(rect.top - 14, bottom) - dialog.offsetHeight - 8,
        ) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(dialog);
    observer.observe(anchor);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [anchor, ref]);

  function pick(file: File | undefined, kind: UploadKind) {
    if (
      !file ||
      !ref.current?.open ||
      ref.current.classList.contains("leaving")
    )
      return;
    selection.current = { file, kind };
    close();
  }
  const browse = () => photoInput.current?.click();
  const documentPicker = () => fileInput.current?.click();
  const camera = () => capture.current?.click();
  return (
    <dialog
      ref={ref}
      className={androidClient ? "attachment-sheet" : "attachment-menu"}
      aria-label="Вложения"
      onClose={(e) => {
        if (e.currentTarget.open) return;
        onClose();
        if (selection.current)
          onPick(selection.current.file, selection.current.kind);
        else anchor.focus({ preventScroll: true });
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      onKeyDown={(e) => {
        if (
          androidClient ||
          !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)
        )
          return;
        e.preventDefault();
        const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
        const index = buttons.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        const next =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? buttons.length - 1
              : index + (e.key === "ArrowDown" ? 1 : -1);
        buttons[(next + buttons.length) % buttons.length]?.focus();
      }}
    >
      <input
        ref={photoInput}
        hidden
        aria-label="Выбор фотографии"
        type="file"
        accept={photoFormats.join(",") + (androidClient ? "" : ",video/*")}
        onChange={(e) => {
          const file = e.target.files?.[0];
          pick(file, file?.type.startsWith("video/") ? "file" : "photo");
        }}
      />
      <input
        ref={capture}
        hidden
        aria-label="Снять фотографию"
        type="file"
        accept="image/*"
        capture="environment"
        onChange={(e) => pick(e.target.files?.[0], "photo")}
      />
      <input
        ref={fileInput}
        hidden
        aria-label="Выбор файла"
        type="file"
        onChange={(e) => pick(e.target.files?.[0], "file")}
      />
      {androidClient ? (
        <DeviceSheet
          browse={browse}
          camera={camera}
          documentPicker={documentPicker}
          close={close}
          pick={pick}
        />
      ) : (
        <div className="attachment-options">
          <input
            ref={audioInput}
            hidden
            aria-label="Выбор музыки"
            type="file"
            accept="audio/*"
            onChange={(e) => pick(e.target.files?.[0], "file")}
          />
          <button onClick={browse}>
            <Images />
            Фото или видео
          </button>
          <button onClick={documentPicker}>
            <FileText />
            Документ
          </button>
          {"capture" in HTMLInputElement.prototype &&
            navigator.maxTouchPoints > 0 && (
              <button onClick={camera}>
                <Camera />
                Камера
              </button>
            )}
          <button onClick={() => audioInput.current?.click()}>
            <Music />
            Музыка
          </button>
        </div>
      )}
    </dialog>
  );
}

function DeviceSheet({
  browse,
  camera,
  documentPicker,
  close,
  pick,
}: {
  browse: () => void;
  camera: () => void;
  documentPicker: () => void;
  close: () => void;
  pick: Props["onPick"];
}) {
  const { offline } = useContext(Mobile);
  const [gallery, setGallery] = useState<Gallery>({
    status: "system",
    ids: [],
  });
  const [chosen, setChosen] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dragStart = useRef(0);

  useEffect(() => {
    let active = true;
    const load = () => {
      // ChatContent supplies these responses from the device, never from the server.
      fetch("/_device/gallery", { cache: "no-store" })
        .then((r) => r.json())
        .then((data: Gallery) => {
          if (active) {
            setGallery(data);
            setChosen(undefined);
          }
        })
        .catch(() => {
          if (active)
            setError("Не удалось открыть галерею. Выберите фото вручную.");
        });
    };
    load();
    window.addEventListener("imsit-gallery", load);
    return () => {
      active = false;
      window.removeEventListener("imsit-gallery", load);
    };
  }, []);

  async function attach() {
    if (!chosen || busy) return;
    setBusy(true);
    try {
      const response = await fetch("/_device/gallery/" + chosen + "/photo", {
        cache: "no-store",
      });
      if (!response.ok) throw new Error();
      const data = await response.blob();
      const ext = data.type.split("/")[1];
      pick(new File([data], "Фото." + ext, { type: data.type }), "photo");
    } catch {
      setError(
        "Не удалось прочитать фото. Выберите его через системную галерею.",
      );
      setBusy(false);
    }
  }

  return (
    <div className="sheet-content">
      <div
        className="sheet-grab"
        aria-hidden="true"
        onPointerDown={(e) => {
          dragStart.current = e.clientY;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget
              .closest("dialog")
              ?.style.setProperty(
                "--pull",
                Math.max(0, e.clientY - dragStart.current) + "px",
              );
          }
        }}
        onPointerUp={(e) => {
          if (e.clientY - dragStart.current > 65) close();
          else
            e.currentTarget.closest("dialog")?.style.removeProperty("--pull");
        }}
        onPointerCancel={(e) =>
          e.currentTarget.closest("dialog")?.style.removeProperty("--pull")
        }
      >
        <span />
      </div>
      <div className="sheet-heading">
        <h3>Галерея</h3>
        <button className="sheet-browse" onClick={browse}>
          <Plus size={16} /> Выбрать фото
        </button>
        <IconButton label="Закрыть вложения" onClick={close}>
          <X size={19} />
        </IconButton>
      </div>
      {error && <ErrorBox message={error} />}
      <div className="sheet-scroll">
        {gallery.ids.length ? (
          <div className="sheet-grid">
            {gallery.ids.map((id, i) => (
              <button
                type="button"
                className="gallery-item"
                key={id}
                aria-pressed={chosen === id}
                aria-label={"Выбрать снимок " + (i + 1)}
                disabled={busy}
                onClick={() => {
                  setChosen(chosen === id ? undefined : id);
                  setError("");
                }}
              >
                <img
                  alt=""
                  loading="lazy"
                  src={"/_device/gallery/" + id + "/thumbnail"}
                />
                <span>
                  {chosen === id && <Check size={15} strokeWidth={3} />}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="sheet-empty">
            <ImagePlus size={35} strokeWidth={1.6} />
            {gallery.status === "permission" ? (
              <>
                <strong>Недавние фотографии</strong>
                <p>
                  Разрешите показ снимков на устройстве. В чат попадёт только
                  отправленное фото.
                </p>
                <a className="sheet-primary" href="imsitchat://gallery">
                  Открыть доступ к фото
                </a>
              </>
            ) : (
              <>
                <strong>Фото для сообщения</strong>
                <p>JPEG, PNG или WebP до 15 МБ</p>
                <button className="sheet-primary" onClick={browse}>
                  Открыть галерею
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <div className="sheet-actions">
        <button aria-pressed={true} onClick={browse}>
          <Images />
          Галерея
        </button>
        <button onClick={camera}>
          <Camera />
          Камера
        </button>
        <button
          onClick={documentPicker}
          disabled={offline}
          title={offline ? "Для файла нужно подключение" : undefined}
        >
          <FileText />
          Файл
        </button>
        {chosen && (
          <button
            className="sheet-confirm"
            aria-label="Прикрепить выбранное фото"
            disabled={busy}
            onClick={attach}
          >
            <ArrowUp />
          </button>
        )}
      </div>
    </div>
  );
}
