import { expect, test, type Page } from "@playwright/test";
import type { Message } from "../src/api/client";

// WebP 16 × 16 и миниатюра 1 × 1. В просмотрщике проверяем размер оригинала.
const full = Buffer.from(
  "UklGRk4AAABXRUJQVlA4WAoAAAAQAAAADwAADwAAQUxQSA8AAAABBxAREQAIwv+5g4j+pwYAVlA4IBgAAAAwAQCdASoQABAAAUAmJaQAA3AA/v02aAA=",
  "base64",
);
const thumb = Buffer.from(
  "UklGRkAAAABXRUJQVlA4WAoAAAAQAAAAAAAAAAAAQUxQSAIAAAAAAFZQOCAYAAAAMAEAnQEqAQABAAFAJiWkAANwAP79NmgA",
  "base64",
);

function message(id: number): Message {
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

async function start(page: Page, count = 3, expectSaved = true) {
  const server = {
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
    socket.send(JSON.stringify({ type: "heartbeat", activity: [] }));
    if (server.overlap) {
      const event = JSON.stringify({
        type: "message.created",
        message: message(server.count),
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
      if (route.request().method() === "POST") server.posts++;
      if (!server.online) return route.abort("connectionrefused");
      if (!server.user) return route.fulfill({ status: 401, json: {} });
      if (pathname === "/api/logout") {
        server.user = 0;
        return route.fulfill({ status: 204 });
      }
      if (pathname === "/api/me")
        return route.fulfill({
          json: {
            id: server.user,
            username: "reader" + server.user,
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
                    peer: { id: 2, username: "alice" },
                    last_message: message(server.count),
                  },
                ]
              : [],
        });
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
              message(first + i),
            ),
            has_more: first > 1,
          },
        });
      }
      if (pathname === "/api/attachments/8") {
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
async function saved(page: Page, count: number, photos = count ? 1 : 0) {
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

const offline = (page: Page) => page.getByText(/Офлайн/i).first();
const ids = (page: Page) =>
  page
    .locator("[data-mid]")
    .evaluateAll((nodes) =>
      nodes.map((node) => Number(node.getAttribute("data-mid"))),
    );
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

test("Без сервера доступны ранее не открытый диалог, ранние сообщения и полное фото", async ({
  page,
}) => {
  const server = await start(page, 55);
  server.online = false;
  await page.reload();
  await expect(offline(page)).toBeVisible();
  await page.getByRole("link", { name: /alice/ }).click();
  await page.getByRole("button", { name: "Ранние сообщения" }).click();
  await expect.poll(() => ids(page)).toEqual(range(server.count));
  await expect(page.locator('[data-mid="2"] .bubble')).toContainText(
    "Строка 2",
  );
  await expect(page.locator("textarea:enabled:not([readonly])")).toHaveCount(0);
  await expect(page.locator("button.send:enabled")).toHaveCount(0);
  await page.getByRole("button", { name: "Открыть фотографию" }).click();
  await expect(page.getByAltText("Фотография из переписки")).toHaveJSProperty(
    "naturalWidth",
    16,
  );
  expect(server.posts).toBe(0);
});

test("После восстановления несколько страниц REST сливаются с повторами WS по ID", async ({
  page,
}) => {
  const server = await start(page);
  server.online = false;
  await page.reload();
  await expect(offline(page)).toBeVisible();
  await page.getByRole("link", { name: /alice/ }).click();
  await expect.poll(() => ids(page)).toEqual(range(server.count));

  let resume!: () => void;
  server.waitForHistory = new Promise((resolve) => {
    resume = resolve;
  });
  server.count += 215;
  server.overlap = true;
  server.online = true;
  try {
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    // Дубликат последнего события приходит до загрузки пропуска по REST.
    await expect(page.locator(`[data-mid="${server.count}"]`)).toHaveCount(1);
  } finally {
    resume();
  }
  await expect.poll(() => ids(page)).toEqual(range(server.count));
  await saved(page, server.count);
  expect(server.posts).toBe(0);
});

test("Пока ключ LAN не подтверждён, доступны только локальные данные", async ({
  page,
}) => {
  const server = await start(page);
  server.pending = true;
  server.requests = server.sockets = 0;
  server.count++;
  await page.reload();
  await expect(offline(page)).toBeVisible();
  await page.getByRole("link", { name: /alice/ }).click();
  await expect.poll(() => ids(page)).toEqual([1, 2, 3]);
  expect(server.requests).toBe(0);
  expect(server.sockets).toBe(0);
  await page.evaluate(() => {
    Object.assign(window, { imsitServerReady: true });
    window.dispatchEvent(new Event("imsit-server"));
  });
  await expect.poll(() => ids(page)).toEqual([1, 2, 3, 4]);
  expect(server.requests).toBeGreaterThan(0);
});

test("Перезапуск после обрыва между страницами восстанавливает пропуск и новые сообщения", async ({
  page,
}) => {
  const server = await start(page);
  server.count += 215;
  server.dropBefore = true;
  await page.reload();
  await expect.poll(() => server.online).toBe(false);
  await expect(offline(page)).toBeVisible();
  // У сервера уже есть более свежие сообщения, чем на прерванной первой странице.
  server.count += 2;
  server.online = true;
  await page.reload();
  await saved(page, server.count);
  server.online = false;
  await page.reload();
  await expect(offline(page)).toBeVisible();
  await page.getByRole("link", { name: /alice/ }).click();
  for (let loaded = 40; loaded < server.count; loaded += 40)
    await page.getByRole("button", { name: "Ранние сообщения" }).click();
  await expect.poll(() => ids(page)).toEqual(range(server.count));
});

test("Смена ключа при том же адресе исключает доступ к предыдущему кэшу", async ({
  page,
}) => {
  const server = await start(page);
  server.token = "other-server";
  server.online = false;
  await page.reload();
  await expect(page.getByRole("heading")).toBeVisible();
  await expect(page.locator(".dialog-row, [data-mid], .account")).toHaveCount(
    0,
  );
});

test("После 401 данные прежнего профиля недоступны и без сети", async ({
  page,
}) => {
  const server = await start(page);
  server.user = 0;
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Войти", exact: true }),
  ).toBeVisible();
  await saved(page, 0);
  server.online = false;
  await page.reload();
  await expect(page.getByRole("heading")).toBeVisible();
  await expect(page.locator(".dialog-row, [data-mid], .account")).toHaveCount(
    0,
  );
});

test("Смена аккаунта изолирует переписку при новом офлайн-запуске", async ({
  page,
}) => {
  const server = await start(page);
  server.user = 3;
  await page.reload();
  await expect(page.locator(".account")).toHaveAttribute("title", "@reader3");
  await expect(page.getByText("Пока нет диалогов")).toBeVisible();
  await saved(page, 0);
  server.online = false;
  await page.reload();
  await expect(offline(page)).toBeVisible();
  await expect(page.locator(".account")).toHaveAttribute("title", "@reader3");
  await expect(page.locator(".dialog-row, [data-mid]")).toHaveCount(0);
});

for (const reason of ["Выход", "Отзыв через WS"] as const) {
  test(
    reason + " очищает сообщения и фотографии до следующего запуска",
    async ({ page }) => {
      const server = await start(page);
      await expect.poll(() => server.sockets).toBeGreaterThan(0);
      if (reason === "Выход")
        await page.getByRole("button", { name: "Выйти" }).click();
      else server.revoke();
      await expect(
        page.getByRole("button", { name: "Войти", exact: true }),
      ).toBeVisible();
      await saved(page, 0);
      server.online = false;
      await page.reload();
      await expect(page.getByRole("heading")).toBeVisible();
      await expect(
        page.locator(".dialog-row, [data-mid], .account"),
      ).toHaveCount(0);
    },
  );
}

test("Недоступность хранилища не мешает чтению с сервера", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "indexedDB", {
      get() {
        throw new DOMException("Недоступно", "SecurityError");
      },
    });
  });
  await start(page, 3, false);
  await expect(
    page.getByText(/Не удалось сохранить данные на телефоне/),
  ).toBeVisible();
  await page.getByRole("link", { name: /alice/ }).click();
  await expect.poll(() => ids(page)).toEqual([1, 2, 3]);
});

test("Возврат из системной галереи сохраняет выбор файла до проверки связи", async ({
  page,
}) => {
  const server = await start(page);
  await page.route("**/_device/gallery", (route) =>
    route.fulfill({ json: { status: "system", ids: [] } }),
  );
  await page.getByRole("link", { name: /alice/ }).click();
  await page.getByRole("button", { name: "Прикрепить", exact: true }).click();
  const picker = page.locator('input[aria-label="Выбор фотографии"]');
  await expect(picker).toHaveCount(1);
  await page.evaluate(() => {
    window.imsitForeground = false;
    window.dispatchEvent(new Event("imsit-visibility"));
  });
  await expect(offline(page)).toBeVisible();
  await picker.setInputFiles({
    name: "test.webp",
    mimeType: "image/webp",
    buffer: full,
  });
  await expect(page.locator(".attachment-sheet")).toHaveCount(0);
  await page.evaluate(() => {
    window.imsitForeground = true;
    window.dispatchEvent(new Event("imsit-visibility"));
  });
  await expect(page.getByAltText("Предпросмотр фотографии")).toBeVisible();
  expect(server.posts).toBe(0);
});

test("При восстановлении без события online клиент сам проверяет сервер", async ({
  page,
}) => {
  const server = await start(page);
  server.online = false;
  await page.reload();
  await expect(offline(page)).toBeVisible();
  await page.getByRole("link", { name: /alice/ }).click();
  await expect.poll(() => ids(page)).toEqual([1, 2, 3]);
  const prior = server.photoRequests;
  server.count++;
  server.online = true;
  await expect.poll(() => ids(page), { timeout: 10000 }).toEqual([1, 2, 3, 4]);
  expect(server.photoRequests).toBe(prior);
});

test("Обрыв загрузки фото во втором диалоге не теряет историю и не требует новой страницы REST", async ({
  page,
}) => {
  const server = await start(page);
  const photo = { ...message(1).attachments![0], id: 9 };
  const last = {
    ...message(4),
    dialog_id: 10,
    sender_id: 3,
    attachments: [photo],
  };
  let pages = 0;
  let downloads = 0;
  await page.route("**/api/dialogs", (route) => {
    if (!server.online) return route.abort();
    return route.fulfill({
      json: [
        { id: 10, peer: { id: 3, username: "bob" }, last_message: last },
        { id: 7, peer: { id: 2, username: "alice" }, last_message: message(3) },
      ],
    });
  });
  await page.route("**/api/dialogs/10/messages*", (route) => {
    pages++;
    return route.fulfill({ json: { items: [last], has_more: false } });
  });
  await page.route("**/api/attachments/9", (route) => {
    if (++downloads === 1) {
      server.online = false;
      return route.abort("connectionreset");
    }
    return route.fulfill({ contentType: "image/webp", body: full });
  });
  await page.reload();
  await expect(offline(page)).toBeVisible();
  expect(pages).toBe(1);
  server.online = true;
  await page.reload();
  await saved(page, 4, 2);
  expect(pages).toBe(1);
  expect(downloads).toBe(2);
  server.online = false;
  await page.reload();
  await expect(offline(page)).toBeVisible();
  await expect(page.locator(".dialog-row")).toHaveCount(2);
  await page.getByRole("link", { name: /bob/ }).click();
  await expect.poll(() => ids(page)).toEqual([4]);
  await page.getByRole("button", { name: "Открыть фотографию" }).click();
  await expect(page.getByAltText("Фотография из переписки")).toHaveJSProperty(
    "naturalWidth",
    16,
  );
  expect(downloads).toBe(2);
});
