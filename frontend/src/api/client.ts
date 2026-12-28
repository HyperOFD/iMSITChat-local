import { androidClient, networkAvailable } from "../platform";

export interface Peer {
  id: number;
  username: string;
  avatar_id?: string;
  display_name?: string;
  status?: string;
}
export interface User extends Peer {
  role: "user" | "admin";
}
export interface Photo {
  id: number;
  type: "photo";
  caption: string;
  width: number;
  height: number;
  mime_type: string;
  size: number;
}
export type UploadKind = "photo" | "file";
export interface SharedFile {
  id: number;
  type: "file";
  original_name: string;
  caption: string;
  size: number;
}
export interface Message {
  client_id?: string | null;
  files?: SharedFile[];
  attachments?: Photo[];
  id: number;
  dialog_id: number;
  sender_id: number;
  body: string;
  created_at: string;
}
export interface Receipt {
  dialog_id: number;
  user_id: number;
  delivered_id: number;
  read_id: number;
}

export function mergeReceipts(prior?: Receipt[], incoming?: Receipt[]) {
  if (!prior || !incoming) return incoming ?? prior;
  const rows = new Map(prior.map((r) => [r.user_id, r]));
  for (const r of incoming) {
    const old = rows.get(r.user_id);
    rows.set(r.user_id, {
      ...r,
      delivered_id: Math.max(old?.delivered_id ?? 0, r.delivered_id),
      read_id: Math.max(old?.read_id ?? 0, r.read_id),
    });
  }
  return [...rows.values()];
}

export interface Dialog {
  receipts?: Receipt[];
  id: number;
  peer: Peer;
  last_message: Message | null;
}
export interface History {
  items: Message[];
  has_more: boolean;
}
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public fields?: Record<string, string>,
  ) {
    super(message);
  }
}
const disconnected = () =>
  new ApiError(0, "Нет связи с сервером. Повторите попытку.");

// A delayed reply from an old session must not sign out a newly logged-in user.
let session = 0;
export function changeSession() {
  session++;
}

async function request<T>(
  path: string,
  init: RequestInit,
  read: (response: Response) => Promise<T>,
) {
  const started = session;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (init.signal?.aborted || !networkAvailable()) throw disconnected();
  init.signal?.addEventListener("abort", cancel, { once: true });
  const timer =
    (!init.method && androidClient) || init.signal
      ? setTimeout(
          cancel,
          init.body instanceof FormData
            ? 120000
            : path.startsWith("/attachments/")
              ? 30000
              : 12000,
        )
      : undefined;
  try {
    const response = await fetch("/api" + path, {
      ...init,
      signal: controller.signal,
    });
    if (!response.ok) {
      if (
        started === session &&
        !init.signal?.aborted &&
        response.status === 401 &&
        path !== "/login" &&
        path !== "/me"
      )
        window.dispatchEvent(new Event("session-ended"));
      const data = await response.json().catch(() => ({}));
      throw new ApiError(
        response.status,
        data.error?.message ?? "Сервер временно недоступен.",
        data.error?.fields,
      );
    }
    const value = await read(response);
    if (started !== session) throw disconnected();
    return value;
  } catch (e) {
    if (
      androidClient &&
      started === session &&
      !init.signal?.aborted &&
      path !== "/me" &&
      (!(e instanceof ApiError) || (path === "/dialogs" && e.status >= 500))
    )
      window.dispatchEvent(new Event("imsit-network-error"));
    throw e instanceof ApiError ? e : disconnected();
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", cancel);
  }
}

export function api(path: "/logout", body: object): Promise<void>;
export function api<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T>;
export function api<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T | void> {
  return request(
    path,
    body === undefined
      ? { cache: "no-store", signal }
      : {
          method: "POST",
          signal,
          headers: {
            "Content-Type": "application/json",
            "X-Imsit-Request": "1",
          },
          body: JSON.stringify(body),
        },
    async (response) => (response.status === 204 ? undefined : response.json()),
  );
}

export function uploadAvatar(file: File, signal: AbortSignal) {
  const body = new FormData();
  body.set("file", file);
  return request<User>(
    "/me/avatar",
    { method: "POST", headers: { "X-Imsit-Request": "1" }, body, signal },
    (response) => response.json(),
  );
}

export function fetchPhoto(id: number, signal: AbortSignal) {
  return fetchImage("/attachments/" + id, signal);
}

export function fetchAvatar(id: string, signal: AbortSignal) {
  return fetchImage("/avatars/" + encodeURIComponent(id), signal);
}

function fetchImage(path: string, signal: AbortSignal) {
  return request(path, { cache: "no-store", signal }, async (response) => {
    const blob = await response.blob();
    if (!blob.size || !blob.type.startsWith("image/"))
      throw new ApiError(422, "Не удалось открыть фотографию.");
    return blob;
  });
}
export const explain = (reason: unknown) =>
  reason instanceof Error ? reason.message : "Не удалось выполнить запрос.";
export function mergeMessages(...groups: Message[][]) {
  const unique = new Map(groups.flat().map((m) => [m.id, m]));
  return Array.from(unique.values()).sort((a, b) => a.id - b.id);
}
export const clock = (value: string) =>
  new Date(value).toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  });
export const dateLabel = (value: string) =>
  new Date(value).toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

export function attachmentUrl(id: number) {
  return "/api/attachments/" + id;
}

export function previewText(message: Message) {
  const photo = message.attachments?.[0];
  return photo?.caption ? "📷 " + photo.caption : message.body;
}

const upgradeHint =
  "На сервере нет поддержки этого вложения. Обновите сервер и сайт iMSITChat.";

async function checkUploadSupport(kind: UploadKind, signal: AbortSignal) {
  const request = async (path: string) => {
    return api<{
      uploads?: string[];
      paths?: Record<string, { post?: unknown }>;
    }>("/" + path, undefined, signal);
  };
  try {
    const { uploads } = await request("health");
    if (Array.isArray(uploads)) {
      if (uploads.includes(kind)) return;
    } else if (kind === "photo") {
      // The first photo-enabled server predates capability flags.
      const schema = await request("openapi.json");
      if (schema.paths?.["/api/dialogs/{did}/photos"]?.post) return;
    }
    throw new ApiError(409, upgradeHint);
  } catch (e) {
    if (signal.aborted) throw new ApiError(0, "Загрузка отменена.");
    if (e instanceof ApiError) throw e;
    throw new ApiError(0, "Нет связи с сервером. Повторите попытку.");
  }
}

export async function uploadAttachment(
  dialogId: number,
  kind: UploadKind,
  file: File,
  caption: string,
  clientId: string,
  signal: AbortSignal,
  progress: (percent: number) => void,
): Promise<Message> {
  const started = session;
  if (!networkAvailable()) throw disconnected();
  await checkUploadSupport(kind, signal);
  if (started !== session || !networkAvailable()) throw disconnected();
  if (signal.aborted) throw new ApiError(0, "Загрузка отменена.");
  const form = new FormData();
  form.set("file", file);
  form.set("caption", caption);
  form.set("client_id", clientId);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      "/api/dialogs/" + dialogId + (kind === "photo" ? "/photos" : "/files"),
    );
    xhr.responseType = "json";
    xhr.timeout = 120000;
    xhr.setRequestHeader("X-Imsit-Request", "1");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable)
        progress(Math.floor((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      if (started !== session) return reject(disconnected());
      if ((xhr.status === 201 || xhr.status === 200) && xhr.response?.id) {
        resolve(xhr.response);
        return;
      }
      if (xhr.status === 401) window.dispatchEvent(new Event("session-ended"));
      reject(
        new ApiError(
          xhr.status,
          xhr.status === 413 &&
          file.size <= 15 * 1024 * 1024 &&
          (!xhr.response ||
            xhr.response?.error?.message === "Запрос слишком большой.")
            ? "Сервер отклонил размер вложения. Обновите конфигурацию Nginx и сайт."
            : (xhr.status === 404 || xhr.status === 405) &&
                xhr.response?.error?.code === "http_error"
              ? upgradeHint
              : (xhr.response?.error?.message ??
                "Не удалось отправить вложение."),
        ),
      );
    };
    const cancel = () => xhr.abort();
    signal.addEventListener("abort", cancel, { once: true });
    xhr.onloadend = () => signal.removeEventListener("abort", cancel);
    xhr.onabort = () =>
      reject(
        new ApiError(0, "Загрузка прервана. Проверьте историю перед повтором."),
      );
    xhr.onerror = xhr.ontimeout = () =>
      reject(
        new ApiError(
          0,
          "Нет связи с сервером. Можно повторить отправку вложения.",
        ),
      );
    xhr.send(form);
  });
}
