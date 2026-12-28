import { expect, test } from "@playwright/test";
import { full, ids, message, offline, range, saved, start } from "./mock";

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
  await expect(page.getByLabel("Текст сообщения")).toBeEditable();
  await expect(
    page.getByRole("button", { name: "Отправить сообщение" }),
  ).toBeDisabled();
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

test("В списке входящее только доставлено, после показа в диалоге оно прочитано", async ({
  page,
}) => {
  const server = await start(page);
  await expect.poll(() => server.sockets).toBeGreaterThan(0);
  server.count = 4;
  server.emit({ type: "message.created", message: message(4) });
  const self = server.receipts[0];
  await expect.poll(() => self.delivered_id).toBe(4);
  expect(self.read_id).toBe(0);
  expect(server.confirmations.some((row) => row.delivered_id === 4)).toBe(true);
  await page.getByRole("link", { name: /alice/ }).click();
  await expect(page.locator('[data-mid="4"]')).toBeInViewport();
  await expect.poll(() => self.read_id).toBe(4);
  expect(server.confirmations.some((row) => row.read_id === 4)).toBe(true);
  expect(server.posts).toBe(0);
});

test("Прочтение офлайн отправляется при восстановлении связи даже из списка", async ({
  page,
}) => {
  const server = await start(page);
  server.online = false;
  await page.reload();
  await expect(offline(page)).toBeVisible();
  await page.getByRole("link", { name: /alice/ }).click();
  await expect(page.locator('[data-mid="3"]')).toBeInViewport();
  await page.getByRole("button", { name: "Назад к списку" }).click();
  await expect(page.getByRole("heading", { name: "Диалоги" })).toBeVisible();
  expect(server.receipts[0].read_id).toBe(0);
  await page.reload();
  await expect(offline(page)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Диалоги" })).toBeVisible();
  server.online = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => server.receipts[0].read_id).toBe(3);
  expect(server.posts).toBe(0);
});

test("Обновление IndexedDB из APK 1.4.0 сохраняет старую переписку и разрешает отправку без сети", async ({
  page,
}) => {
  await page.route("**/setup", (route) =>
    route.fulfill({ contentType: "text/html", body: "<html></html>" }),
  );
  await page.goto("/setup");
  await page.evaluate(
    ({ item, bytes }) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("imsitchat-local", 1);
        request.onerror = () => reject(request.error);
        request.onupgradeneeded = () => {
          const db = request.result;
          const state = db.createObjectStore("state");
          state.put({ id: 1, username: "reader1", role: "user" }, "user");
          state.put({ head: item.id }, item.dialog_id);
          db.createObjectStore("dialogs").put(
            {
              id: item.dialog_id,
              peer: { id: 2, username: "alice" },
              last_message: item,
            },
            item.dialog_id,
          );
          db.createObjectStore("messages").put(item, [item.dialog_id, item.id]);
          db.createObjectStore("photos").put(
            new Blob([new Uint8Array(bytes)], { type: "image/webp" }),
            8,
          );
          db.createObjectStore("pending");
        };
        request.onsuccess = () => {
          request.result.close();
          resolve();
        };
      }),
    { item: message(1), bytes: Array.from(full) },
  );
  await page.route("**/api/**", (route) => route.abort("connectionrefused"));
  await page.goto("/#/dialogs/7");
  await expect(offline(page)).toBeVisible();
  await expect(page.locator('[data-mid="1"] .photo-tile img')).toHaveJSProperty(
    "naturalWidth",
    16,
  );
  const draft = page.getByLabel("Текст сообщения");
  await draft.fill("После обновления");
  await draft.press("Enter");
  await expect(page.locator("[data-client-id]")).toContainText("В очереди");
  await page.reload();
  await expect(page.locator("[data-client-id]")).toContainText(
    "После обновления",
  );
  await expect.poll(() => ids(page)).toEqual([1]);
});
