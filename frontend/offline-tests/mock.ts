import { expect, type Page } from "@playwright/test";
import type { Message, Receipt } from "../src/api/client";

// WebP 16 × 16 и миниатюра 1 × 1. В просмотрщике проверяем размер оригинала.
export const full = Buffer.from(
  "UklGRk4AAABXRUJQVlA4WAoAAAAQAAAADwAADwAAQUxQSA8AAAABBxAREQAIwv+5g4j+pwYAVlA4IBgAAAAwAQCdASoQABAAAUAmJaQAA3AA/v02aAA=",
  "base64",
);
const thumb = Buffer.from(
  "UklGRkAAAABXRUJQVlA4WAoAAAAQAAAAAAAAAAAAQUxQSAIAAAAAAFZQOCAYAAAAMAEAnQEqAQABAAFAJiWkAANwAP79NmgA",
  "base64",
);

export function message(id: number): Message {
  const item: Message = {
    id,
    dialog_id: 7,
    sender_id: 2,
    body: "Строка " + id,
    created_at: "2026-01-02T10:00:00Z",
  };
  if (id === 1)
    item.attachments = [
      {
        id: 8,
        type: "photo",
        caption: "Снимок",
        mime_type: "image/webp",
        width: 16,
        height: 16,
        size: full.length,
      },
    ];
  return item;
}

export async function start(page: Page, count = 3, expectSaved = true) {
  const messages = new Map<number, Message>();
  const lookup = (id: number) => messages.get(id) ?? message(id);
  const receipts: Receipt[] = [1, 2].map((user_id) => ({
    dialog_id: 7,
    user_id,
    delivered_id: 0,
    read_id: 0,
  }));
  const server = {
    messages,
    receipts,
    confirmations: [] as Partial<Receipt>[],
    emit: (_event: object) => {},
    online: true,
    user: 1,
    pending: false,
    token: "offline-test",
    dropBefore: false,
    count,
    requests: 0,
    posts: 0,
    sockets: 0,
    revoke: () => {},
    photoRequests: 0,
    avatarRequests: 0,
    avatarId: undefined as string | undefined,
    peerAvatarId: undefined as string | undefined,
    overlap: false,
    waitForHistory: Promise.resolve(),
  };
  await page.route(
    (url) => url.pathname === "/",
    async (route) => {
      const response = await route.fetch();
      const meta = `<meta name="imsit-cache" content="${server.token}">
      <meta name="imsit-server" content="${server.pending ? "pending" : "ready"}">`;
      await route.fulfill({
        response,
        body: (await response.text()).replace("<head>", "<head>" + meta),
      });
    },
  );
  await page.routeWebSocket("**/api/events", (socket) => {
    server.sockets++;
    server.revoke = () => {
      void socket.close({ code: 4401 });
    };
    if (!server.online) return socket.close({ code: 1001 });
    server.emit = (event: object) => socket.send(JSON.stringify(event));
    server.emit({ type: "heartbeat", activity: [] });
    if (server.overlap) {
      const event = JSON.stringify({
        type: "message.created",
        message: lookup(server.count),
      });
      socket.send(event);
      socket.send(event);
    }
  });
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      server.requests++;
      const receipt = pathname.endsWith("/receipts");
      if (route.request().method() === "POST" && !receipt) server.posts++;
      if (!server.online) return route.abort("connectionrefused");
      if (!server.user) return route.fulfill({ status: 401, json: {} });
      if (receipt) {
        expect(route.request().method()).toBe("POST");
        expect(route.request().headers()["x-imsit-request"]).toBe("1");
        const input = route.request().postDataJSON() as Partial<Receipt>;
        server.confirmations.push(input);
        const row = receipts[0];
        row.read_id = Math.max(row.read_id, input.read_id ?? 0);
        row.delivered_id = Math.max(
          row.delivered_id,
          input.delivered_id ?? 0,
          row.read_id,
        );
        return route.fulfill({ json: row });
      }
      if (pathname === "/api/health")
        return route.fulfill({
          json: { status: "ok", uploads: ["photo", "file"] },
        });
      if (pathname === "/api/logout") {
        server.user = 0;
        return route.fulfill({ status: 204 });
      }
      if (pathname === "/api/me")
        return route.fulfill({
          json: {
            id: server.user,
            username: "reader" + server.user,
            avatar_id: server.avatarId,
            role: "user",
          },
        });
      if (pathname === "/api/dialogs")
        return route.fulfill({
          json:
            server.user === 1
              ? [
                  {
                    id: 7,
                    peer: {
                      id: 2,
                      username: "alice",
                      status: "На лекции",
                      avatar_id: server.peerAvatarId,
                    },
                    last_message: lookup(server.count),
                    receipts,
                  },
                ]
              : [],
        });
      if (pathname.startsWith("/api/avatars/")) {
        server.avatarRequests++;
        return route.fulfill({ contentType: "image/webp", body: full });
      }
      if (pathname === "/api/dialogs/7/messages") {
        await server.waitForHistory;
        if (server.dropBefore && searchParams.has("before")) {
          server.dropBefore = false;
          server.online = false;
          return route.abort("connectionreset");
        }
        const before = Number(searchParams.get("before")) || server.count + 1;
        const limit = Number(searchParams.get("limit")) || 40;
        const first = Math.max(1, before - limit);
        return route.fulfill({
          json: {
            items: Array.from({ length: before - first }, (_, i) =>
              lookup(first + i),
            ),
            has_more: first > 1,
          },
        });
      }
      if (
        pathname === "/api/attachments/8" ||
        pathname === "/api/attachments/9"
      ) {
        server.photoRequests++;
        return route.fulfill({
          contentType: "image/webp",
          headers: { "Cache-Control": "no-store" },
          body: searchParams.get("thumbnail") === "true" ? thumb : full,
        });
      }
      return route.fulfill({ status: 404 });
    },
  );
  await page.goto("/#/dialogs");
  await expect(page.getByRole("link", { name: /alice/ })).toBeVisible();
  if (expectSaved) await saved(page, count);
  return server;
}

// Перезагружаем UI после завершения транзакций сохранения или очистки.
export async function saved(page: Page, count: number, photos = count ? 1 : 0) {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const databases = await indexedDB.databases();
        const name = databases.find(
          (db) => db.name === "imsitchat-offline-test",
        )?.name;
        if (!name) return [];
        function read<T>(request: IDBRequest<T>) {
          return new Promise<T>((resolve, reject) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
        }
        const db = await read(indexedDB.open(name));
        try {
          return await Promise.all(
            ["messages", "photos"].map((store) =>
              read(db.transaction(store).objectStore(store).count()),
            ),
          );
        } finally {
          db.close();
        }
      }),
    )
    .toEqual([count, photos]);
}

export const offline = (page: Page) => page.getByText(/Офлайн/i).first();
export const ids = (page: Page) =>
  page
    .locator("[data-mid]")
    .evaluateAll((nodes) =>
      nodes.map((node) => Number(node.getAttribute("data-mid"))),
    );
export const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
