import {
  test,
  expect,
  type Locator,
  type Page,
  type JSHandle,
  type WebSocketRoute,
} from "@playwright/test";

async function signup(page: Page, name: string) {
  await page.goto("/#/register");
  await page.getByLabel("Имя пользователя", { exact: true }).fill(name);
  await page
    .getByLabel("Пароль", { exact: true })
    .fill("password for local E2E");
  await page.getByRole("button", { name: "Создать аккаунт" }).click();
  await expect(page.getByRole("heading", { name: "Диалоги" })).toBeVisible();
  await expect(page.locator(".site-head .identity")).toHaveText("iMSITChat");
}
test("Два браузера, доставка, мобильная навигация, восстановление и черновик", async ({
  browser,
}) => {
  const alice = await browser.newContext({
    viewport: { width: 1280, height: 820 },
  });
  const bob = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const a = await alice.newPage(),
    b = await bob.newPage();
  const nameA = "alice_" + Date.now().toString(36),
    nameB = "bob_" + Date.now().toString(36);
  try {
    await signup(a, nameA);
    await signup(b, nameB);
    await expect(a.locator(".account .avatar")).toHaveText("AL");
    await expect(b.locator(".account .avatar")).toHaveText("BO");
    await expect(
      b
        .getByRole("link", { name: "Профиль" })
        .getByText("@" + nameB, { exact: true }),
    ).toBeVisible();
    await a.getByRole("button", { name: "Новый диалог" }).click();
    await a.getByLabel("Поиск собеседника").fill(nameB);
    await a.getByRole("button", { name: nameB, exact: true }).click();
    const draft = a.getByLabel("Текст сообщения");
    await draft.fill("Привет из первого браузера!");
    await draft.press("Enter");
    await expect(a.locator(".bubble p")).toHaveCount(1);
    await b.getByRole("link", { name: new RegExp(nameA) }).click();
    await expect(b.locator(".bubble p")).toHaveText(
      "Привет из первого браузера!",
    );
    const status = a.locator(".chat-head .peer-activity");
    await expect(status).toHaveText("В сети");
    await b.getByLabel("Текст сообщения").fill("Ответ с телефона");
    await expect(status).toHaveText("Печатает…");
    await b.getByRole("button", { name: "Отправить сообщение" }).click();
    await expect(a.locator(".bubble p").last()).toHaveText("Ответ с телефона");
    await expect(a.locator(".bubble p")).toHaveCount(2);
    await expect(a.locator(".message-who .avatar")).toHaveText(["AL", "BO"]);
    await expect(b.locator(".message-who .avatar")).toHaveText(["AL", "BO"]);
    await expect(status).toHaveText("В сети");
    await a.route("**/api/dialogs/*/messages", (route) =>
      route.request().method() === "POST" ? route.abort() : route.continue(),
    );
    await draft.fill("Черновик");
    await draft.press("Enter");
    await expect(a.getByRole("alert")).toContainText("Нет связи");
    await expect(draft).toHaveValue("Черновик");
    await a.unroute("**/api/dialogs/*/messages");
    await bob.setOffline(true);
    await expect(b.getByText("Подключение…", { exact: true })).toBeVisible();
    await expect(status).toContainText(/в сети сегодня в \d{2}:\d{2}/);
    await draft.fill("Пока вы были офлайн");
    await draft.press("Enter");
    await bob.setOffline(false);
    await expect(b.locator(".site-head .identity")).toHaveText("iMSITChat");
    await expect(b.locator(".bubble p").last()).toHaveText(
      "Пока вы были офлайн",
    );
    await expect(status).toHaveText("В сети");
    await b.reload();
    await expect(b.locator(".bubble p")).toHaveCount(3);
    expect(
      await b.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
    await b.getByLabel("Назад к списку").click();
    await expect(b.getByRole("heading", { name: "Диалоги" })).toBeVisible();
    await b.getByRole("link", { name: "Профиль" }).click();
    await b.getByRole("button", { name: "Выйти" }).click();
    await expect(
      b.getByRole("heading", { name: "Вход в аккаунт" }),
    ).toBeVisible();
  } finally {
    await alice.close();
    await bob.close();
  }
});

test("Статус виден в поиске, а открытая переписка даёт актуальный профиль собеседника", async ({
  browser,
  page,
}) => {
  const phone = { width: 360, height: 740 };
  await page.setViewportSize(phone);
  const reader = await browser.newPage({ viewport: phone });
  const suffix = Date.now().toString(36);
  const login = "profile_" + suffix;
  const initial = "На занятиях";
  const changed = "В отпуске " + "🌿".repeat(130);
  const action = (name: string) =>
    page.getByRole("button", { name, exact: true });
  try {
    await signup(page, login);
    await signup(reader, "peer_" + suffix);
    const header = page.getByRole("banner");
    await expect(header.locator("a, button, select")).toHaveCount(1);
    await header.getByRole("link", { name: "Профиль" }).click();
    await expect(page).toHaveURL(/#\/profile$/);
    await expect(page.getByRole("heading", { name: "Профиль" })).toBeFocused();
    const profile = page.getByRole("main");
    await expect(profile.getByText("@" + login, { exact: true })).toBeVisible();
    await expect(
      profile.getByRole("link", { name: "Пользователи" }),
    ).toHaveCount(0);
    await expect(
      profile.getByRole("link", { name: "Адрес сервера" }),
    ).toHaveCount(0);
    await action("Изменить имя").click();
    await page.getByRole("textbox", { name: "Имя" }).fill("Алексей");
    await action("Сохранить").click();
    await expect(profile.getByText("Алексей")).toBeVisible();
    await action("Установить статус").click();
    const status = page.getByRole("textbox", { name: "Статус" });
    await status.fill(initial);
    await action("Сохранить").click();
    await expect(profile.getByText(initial)).toBeVisible();
    await page.reload();
    await expect(profile.getByText(initial)).toBeVisible();
    await expect(profile.getByText("Алексей")).toBeVisible();

    await reader.getByRole("button", { name: "Новый диалог" }).click();
    await reader.getByLabel("Поиск собеседника").fill(login);
    const result = reader.getByRole("button").filter({ hasText: login });
    await expect(result).toContainText(initial);
    await result.click();
    const open = reader.getByRole("button", { name: "Профиль собеседника" });
    const card = reader.getByRole("dialog", { name: "Профиль собеседника" });
    await open.click();
    await expect(card).toContainText(initial);
    await expect(card).toContainText("Алексей");
    await reader.keyboard.press("Escape");
    await expect(open).toBeFocused();

    await action("Изменить статус").click();
    await expect(status).toHaveValue(initial);
    await status.fill(changed);
    await action("Отмена").click();
    await expect(profile.getByText(initial)).toBeVisible();
    await action("Изменить статус").click();
    await status.fill(changed);
    await action("Сохранить").click();
    await expect(profile).toContainText(changed);
    await open.click();
    await expect(card).toContainText(changed);
    for (const panel of [profile, card]) {
      expect(
        await panel.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
    }
    await reader.keyboard.press("Escape");
    await expect(card).toHaveCount(0);

    await action("Изменить статус").click();
    await action("Удалить статус").click();
    await expect(action("Установить статус")).toBeVisible();
    await open.click();
    await expect(card).toContainText("Алексей");
    await expect(card).toContainText("Статус не задан");
  } finally {
    await reader.close();
  }
});

test("Фото профиля сохраняется, меняется у собеседника и после удаления уступает место инициалам", async ({
  browser,
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const reader = await browser.newPage();
  const suffix = Date.now().toString(36);
  const login = "avatar_" + suffix;
  const account = page.getByRole("link", { name: "Профиль", exact: true });
  const profile = page.getByRole("main");
  const action = (name: string) =>
    profile.getByRole("button", { name, exact: true });

  async function choose(label: string, color: string) {
    const png = await page.evaluate((fill) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 128;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL().split(",")[1];
    }, color);
    const chooser = page.waitForEvent("filechooser");
    await action(label).click();
    await (
      await chooser
    ).setFiles({
      name: "avatar.png",
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64"),
    });
  }

  // Проверяем само изображение после сжатия, в том числе при замене одноимённого файла.
  async function expectPhoto(container: Locator, color: string) {
    const image = container.locator('.avatar img[alt=""]');
    await expect(image).toBeVisible();
    await expect
      .poll(() =>
        image.evaluate((img: HTMLImageElement) => {
          if (!img.complete || !img.naturalWidth) return;
          const ctx = document.createElement("canvas").getContext("2d")!;
          ctx.drawImage(img, 0, 0, 1, 1);
          const [red, , blue] = ctx.getImageData(0, 0, 1, 1).data;
          if (red > 200 && blue < 50) return "red";
          if (blue > 200 && red < 50) return "blue";
        }),
      )
      .toBe(color);
  }

  try {
    await signup(page, login);
    await signup(reader, "viewer_" + suffix);
    await account.click();
    await choose("Загрузить фото", "red");
    await action("Сохранить").click();
    await expect(action("Изменить фото")).toBeVisible();
    await page.reload();
    await expectPhoto(profile, "red");
    await action("Назад").click();
    await expectPhoto(account, "red");
    await expect(account.getByText("@" + login, { exact: true })).toBeVisible();

    await reader.getByRole("button", { name: "Новый диалог" }).click();
    await reader.getByLabel("Поиск собеседника").fill(login);
    await reader.getByRole("button", { name: login, exact: true }).click();
    const open = reader.getByRole("button", { name: "Профиль собеседника" });
    const card = reader.getByRole("dialog", { name: "Профиль собеседника" });
    await open.click();
    await expectPhoto(card, "red");
    await reader.keyboard.press("Escape");

    await account.click();
    await choose("Изменить фото", "blue");
    await action("Отмена").click();
    await expectPhoto(profile, "red");
    await choose("Изменить фото", "blue");
    await action("Сохранить").click();
    await expect(action("Изменить фото")).toBeVisible();
    await expectPhoto(profile, "blue");
    await open.click();
    await expectPhoto(card, "blue");
    await reader.keyboard.press("Escape");

    await action("Удалить фото").click();
    await action("Отмена").click();
    await expectPhoto(profile, "blue");
    await action("Удалить фото").click();
    await action("Удалить").click();
    await expect(action("Загрузить фото")).toBeVisible();
    await expect(profile.locator(".avatar")).toHaveText("AV");
    await reader.reload();
    await open.click();
    await expect(card.locator(".avatar")).toHaveText("AV");
    await expect(card.locator(".avatar img")).toHaveCount(0);
  } finally {
    await reader.close();
  }
});

test("Галочки в чате и списке отражают доставку и прочтение во втором профиле", async ({
  browser,
}) => {
  const sender = await browser.newContext();
  const receiver = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  try {
    const a = await sender.newPage();
    const registration = await receiver.newPage();
    const suffix = Date.now().toString(36);
    const nameA = "sender_" + suffix;
    const nameB = "reader_" + suffix;
    await signup(a, nameA);
    await signup(registration, nameB);
    await registration.close();

    await a.getByRole("button", { name: "Новый диалог" }).click();
    await a.getByLabel("Поиск собеседника").fill(nameB);
    await a.getByRole("button", { name: nameB, exact: true }).click();
    const draft = a.getByLabel("Текст сообщения");
    const log = a.getByRole("log", { name: "История сообщений" });
    const row = a.getByRole("link", { name: new RegExp(nameB) });
    const latest = async (name: string) => {
      await expect(
        log.locator("[data-mid]").last().getByRole("img", { name }),
      ).toBeVisible();
      await expect(row.getByRole("img", { name })).toBeVisible();
    };
    await draft.fill("Пока приложение закрыто");
    await draft.press("Enter");
    await latest("Отправлено");

    const b = await receiver.newPage();
    await b.goto("/#/dialogs");
    const incoming = b.getByRole("link", { name: new RegExp(nameA) });
    await expect(incoming).toContainText("Пока приложение закрыто");
    await latest("Доставлено");
    await incoming.click();
    await expect(b.locator(".bubble p")).toBeInViewport();
    await latest("Прочитано");
    await expect(
      b.getByRole("log").getByRole("img", {
        name: /Отправлено|Доставлено|Прочитано/,
      }),
    ).toHaveCount(0);

    await b.getByLabel("Назад к списку").click();
    await expect(incoming).toBeVisible();
    await draft.fill("Новое сообщение");
    await draft.press("Enter");
    await latest("Доставлено");
    await a.reload();
    await expect(log.locator("[data-mid]")).toHaveCount(2);
    await expect(
      log.locator("[data-mid]").first().getByRole("img", { name: "Прочитано" }),
    ).toBeVisible();
    await latest("Доставлено");
  } finally {
    await sender.close();
    await receiver.close();
  }
});

test("Ошибки входа и защищённый маршрут", async ({ page }) => {
  await page.goto("/#/profile");
  await expect(page).toHaveURL(/#\/login$/);
  await page.goto("/#/admin");
  await expect(page).toHaveURL(/#\/login$/);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Введите имя");
  await page
    .getByLabel("Имя пользователя", { exact: true })
    .fill("unknown_" + Date.now());
  await page.getByLabel("Пароль", { exact: true }).fill("not a real password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(/Неверное имя/);
});

test("Администратор открывает каталог из профиля", async ({ page }) => {
  const admin = { id: 1, username: "test_admin", role: "admin" };
  await page.route("**/api/me", (r) => r.fulfill({ json: admin }));
  await page.route("**/api/dialogs", (r) => r.fulfill({ json: [] }));
  await page.route("**/api/admin/users?*", (r) => r.fulfill({ json: [admin] }));
  await page.routeWebSocket("**/api/events", () => {});
  await page.goto("/#/dialogs");
  await page.getByRole("link", { name: "Профиль" }).click();
  await page.getByRole("link", { name: "Пользователи" }).click();
  await expect(page).toHaveURL(/#\/admin$/);
  await expect(
    page.getByRole("heading", { name: "Пользователи" }),
  ).toBeVisible();
  await expect(page.getByRole("listitem")).toContainText(admin.username);
});

test("При чтении ранних сообщений новое остаётся доставленным до прокрутки к нему", async ({
  browser,
}) => {
  const alice = await browser.newContext(),
    bob = await browser.newContext();
  try {
    const a = await alice.newPage(),
      b = await bob.newPage();
    const suffix = Date.now().toString(36);
    await signup(a, "read_" + suffix);
    await signup(b, "send_" + suffix);
    const peer = await (await b.request.get("/api/me")).json();
    const headers = {
      origin: new URL(a.url()).origin,
      "x-imsit-request": "1",
    };
    const dialog = await (
      await a.request.post("/api/dialogs", {
        headers,
        data: { peer_id: peer.id },
      })
    ).json();
    const path = "/api/dialogs/" + dialog.id + "/messages";
    for (let n = 1; n <= 43; n++) {
      const result = await b.request.post(path, {
        headers,
        data: { body: "Строка " + n },
      });
      expect(result.status()).toBe(201);
    }
    await a.goto("/#/dialogs/" + dialog.id);
    await expect(a.locator(".bubble p")).toHaveCount(40);
    await b.goto("/#/dialogs/" + dialog.id);
    const sent = b.getByRole("log").locator("[data-mid]").last();
    await expect(sent).toContainText("Строка 43");
    await expect(sent.getByRole("img", { name: "Прочитано" })).toBeVisible();
    const timeline = a.locator(".timeline");
    await timeline.evaluate((el) => (el.scrollTop = 0));
    await a.getByRole("button", { name: "Ранние сообщения" }).click();
    await expect(a.locator(".bubble p")).toHaveCount(43);
    const position = await timeline.evaluate((el) => el.scrollTop);
    await b.request.post(path, {
      headers,
      data: { body: "Новое сообщение во время чтения" },
    });
    const indicator = a.getByRole("button", { name: "Новые сообщения" });
    await expect(indicator).toBeVisible();
    await expect(sent).toContainText("Новое сообщение во время чтения");
    await expect(sent.getByRole("img", { name: "Доставлено" })).toBeVisible();
    await expect(a.locator(".bubble p").last()).not.toBeInViewport();
    expect(await timeline.evaluate((el) => el.scrollTop)).toBe(position);
    await indicator.click();
    await expect(a.locator(".bubble p").last()).toBeInViewport();
    await expect(sent.getByRole("img", { name: "Прочитано" })).toBeVisible();
  } finally {
    await alice.close();
    await bob.close();
  }
});

const testDialog = {
  id: 7,
  peer: { id: 2, username: "alice" },
  last_message: null,
};

async function mockReader(page: Page) {
  await page.route("**/api/me", (r) =>
    r.fulfill({ json: { id: 1, username: "reader", role: "user" } }),
  );
}

async function delayDialogList(page: Page) {
  await mockReader(page);
  let resume!: () => void;
  const ready = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route("**/api/dialogs", async (r) => {
    await ready;
    await r.fulfill({ json: [testDialog] });
  });
  await page.route("**/api/dialogs/7/messages", (r) =>
    r.fulfill({ json: { items: [], has_more: false } }),
  );
  await page.routeWebSocket("**/api/events", () => {});
  return resume;
}

test("Прямая ссылка на телефоне объявляет загрузку и переводит фокус в чат", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const resume = await delayDialogList(page);
  await page.goto("/#/dialogs/7");
  try {
    await expect(
      page.getByRole("status").filter({ hasText: "Загрузка чата" }),
    ).toBeVisible();
    await expect(page.getByText("Ваши сообщения")).toHaveCount(0);
  } finally {
    resume();
  }
  await expect(page.getByRole("heading", { name: "alice" })).toBeFocused();
  await expect(page.getByRole("log")).toHaveAttribute("aria-live", "polite");
  await page.getByLabel("Назад к списку").click();
  await expect(page.getByRole("heading", { name: "Диалоги" })).toBeFocused();
});

test("Поиск сохраняет фокус, пока загружается чат по прямой ссылке", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  const resume = await delayDialogList(page);
  await page.goto("/#/dialogs/7");
  const search = page.getByRole("textbox", { name: "Поиск по диалогам" });
  try {
    await expect(page.getByText("Загрузка чата…")).toBeVisible();
    await search.fill("al");
  } finally {
    resume();
  }
  await expect(page.getByRole("heading", { name: "alice" })).toBeVisible();
  await expect(search).toBeFocused();
  await page.keyboard.type("ice");
  await expect(search).toHaveValue("alice");
});

for (const id of [8, 0]) {
  test(`Недоступный диалог ${id} на телефоне возвращает к списку`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockReader(page);
    await page.route("**/api/dialogs", (r) => r.fulfill({ json: [] }));
    await page.routeWebSocket("**/api/events", () => {});
    await page.goto("/#/dialogs/" + id);
    const heading = page.getByRole("heading", { name: "Диалог недоступен" });
    await expect(heading).toBeVisible();
    await expect(heading).toBeFocused();
    await page.getByRole("link", { name: "К списку диалогов" }).click();
    await expect(page.getByRole("heading", { name: "Диалоги" })).toBeFocused();
  });
}

test("DOM объявляет входящее сообщение один раз и сохраняет место после переподключения", async ({
  page,
}) => {
  const message = (id: number) => ({
    id,
    sender_id: 2,
    dialog_id: 7,
    body: "Строка " + id,
    created_at: "2026-01-02T10:00:00Z",
  });
  let latest = 43;
  let resume!: () => void;
  const ready = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await mockReader(page);
  await page.route("**/api/dialogs", (r) => r.fulfill({ json: [testDialog] }));
  await page.route("**/api/dialogs/7/messages*", async (r) => {
    await ready;
    const before =
      Number(new URL(r.request().url()).searchParams.get("before")) ||
      latest + 1;
    const start = Math.max(1, before - 40);
    await r.fulfill({
      json: {
        items: Array.from({ length: before - start }, (_, i) =>
          message(start + i),
        ),
        has_more: start > 1,
      },
    });
  });
  let socket!: WebSocketRoute;
  await page.routeWebSocket("**/api/events", (ws) => {
    socket = ws;
    ws.send(JSON.stringify({ type: "heartbeat", activity: [] }));
  });
  await page.goto("/#/dialogs/7");
  let observed: JSHandle<string[]>;
  const log = page.getByRole("log", { name: "История сообщений" });
  try {
    await expect(log).toBeVisible();
    await expect(page.locator(".site-head .identity")).toHaveText("iMSITChat");
    observed = await log.evaluateHandle((el) => {
      const additions: string[] = [];
      new MutationObserver((changes) => {
        for (const change of changes) {
          for (const node of change.addedNodes) {
            const parent = node instanceof Element ? node : node.parentElement;
            if (
              parent?.closest("[aria-live]")?.getAttribute("aria-live") ===
              "polite"
            )
              additions.push(node.textContent ?? "");
          }
        }
      }).observe(el, { subtree: true, childList: true });
      return additions;
    });
  } finally {
    resume();
  }
  const additions = () => observed.jsonValue();
  await expect(log.locator("[data-mid]")).toHaveCount(40);
  await page.getByRole("button", { name: "Ранние сообщения" }).click();
  await expect(log.locator("[data-mid]")).toHaveCount(43);
  expect(await additions()).toEqual([]);
  const draft = page.getByLabel("Текст сообщения");
  await draft.fill("черновик");
  await log.evaluate((el) => {
    el.scrollTop = 300;
  });
  const position = () =>
    log
      .locator('[data-mid="7"]')
      .evaluate((el) => el.getBoundingClientRect().top);
  const top = await position();
  const live = JSON.stringify({
    type: "message.created",
    message: message(++latest),
  });
  socket.send(live);
  socket.send(live);
  socket.send(
    JSON.stringify({
      type: "activity.snapshot",
      activity: [{ dialog_id: 7, online: true, typing: true }],
    }),
  );
  await expect(page.locator(".chat-head .peer-activity")).toHaveText(
    "Печатает…",
  );
  await expect(log.locator("[data-mid]")).toHaveCount(44);
  await expect(draft).toBeFocused();
  expect(await additions()).toEqual(["alice: Строка 44"]);
  expect(await position()).toBe(top);
  latest += 45;
  socket.close({ code: 1001 });
  await expect(log.locator("[data-mid]")).toHaveCount(latest);
  expect(await additions()).toEqual(["alice: Строка 44"]);
  expect(await position()).toBe(top);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("черновик");
  await expect(
    page.getByRole("button", { name: "Новые сообщения" }),
  ).toBeVisible();
});

test("Фото с подписью, повтор после потери ответа и просмотр на телефоне", async ({
  browser,
}) => {
  const sender = await browser.newContext();
  const receiver = await browser.newContext({
    viewport: { width: 360, height: 740 },
    colorScheme: "dark",
  });
  const a = await sender.newPage();
  const b = await receiver.newPage();
  const nameA = "photo_a_" + Date.now().toString(36);
  const nameB = "photo_b_" + Date.now().toString(36);
  try {
    await signup(a, nameA);
    await signup(b, nameB);
    await a.getByRole("button", { name: "Новый диалог" }).click();
    await a.getByLabel("Поиск собеседника").fill(nameB);
    await a.getByRole("button", { name: nameB, exact: true }).click();
    const clip = a.getByRole("button", { name: "Прикрепить", exact: true });
    const menu = a.getByRole("dialog", { name: "Вложения" });
    await clip.click();
    await expect(menu.getByText("Фото или видео")).toBeVisible();
    await expect(menu.getByText("Музыка")).toBeVisible();
    const rect = await menu.boundingBox();
    expect(rect!.y + rect!.height).toBeLessThan((await clip.boundingBox())!.y);
    await a.keyboard.press("ArrowDown");
    await expect(menu.getByRole("button", { name: "Документ" })).toBeFocused();
    await a.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(clip).toBeFocused();
    await clip.click();
    const file = a.getByLabel("Выбор фотографии");
    await file.setInputFiles({
      name: "bad.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("invalid"),
    });
    await expect(a.getByRole("alert")).toContainText("JPEG");
    // Make a PNG larger than the default 64 KiB JSON limit.
    const png = await a.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 800;
      canvas.height = 600;
      const ctx = canvas.getContext("2d")!;
      const frame = ctx.createImageData(800, 600);
      for (let i = 0; i < frame.data.length; i += 4) {
        frame.data[i] = Math.random() * 255;
        frame.data[i + 3] = 255;
      }
      ctx.putImageData(frame, 0, 0);
      return canvas.toDataURL().split(",")[1];
    });
    const data = {
      name: "test.png",
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64"),
    };
    expect(data.buffer.length).toBeGreaterThan(65536);
    await clip.click();
    await file.setInputFiles(data);
    await expect(a.getByAltText("Предпросмотр фотографии")).toBeVisible();
    await a.getByLabel("Убрать фотографию").click();
    await expect(a.getByAltText("Предпросмотр фотографии")).toHaveCount(0);
    await clip.click();
    await file.setInputFiles(data);
    await expect(a.getByAltText("Предпросмотр фотографии")).toBeVisible();
    await a.getByLabel("Текст сообщения").fill("Подпись к фото");
    await a.route(
      "**/api/health",
      (r) => r.fulfill({ json: { status: "ok" } }),
      { times: 1 },
    );
    await a.route(
      "**/api/openapi.json",
      (r) => r.fulfill({ json: { paths: {} } }),
      { times: 1 },
    );
    await a.getByRole("button", { name: "Отправить сообщение" }).click();
    await expect(a.getByRole("alert")).toContainText("Обновите сервер");
    await expect(a.getByAltText("Предпросмотр фотографии")).toBeVisible();
    await a.route(
      "**/api/dialogs/*/photos",
      async (route) => {
        const saved = await route.fetch();
        expect(saved.status()).toBe(201);
        await route.abort();
      },
      { times: 1 },
    );
    const send = a.getByRole("button", { name: "Отправить сообщение" });
    await send.click();
    await expect(a.getByRole("alert")).toContainText("Нет связи");
    await expect(a.getByLabel("Текст сообщения")).toHaveValue("Подпись к фото");
    const retried = a.waitForResponse((r) => r.url().endsWith("/photos"));
    await send.click();
    expect((await retried).status()).toBe(200);
    await expect(a.getByAltText("Предпросмотр фотографии")).toHaveCount(0);
    await expect(a.locator(".photo-tile")).toHaveCount(1);
    await b.getByRole("link", { name: new RegExp(nameA) }).click();
    await b.reload();
    await expect(b.locator(".bubble p")).toHaveText("Подпись к фото");
    await expect(b.locator(".photo-tile img")).toHaveJSProperty(
      "naturalWidth",
      480,
    );
    await b.getByRole("button", { name: "Открыть фотографию" }).click();
    const viewer = b.getByRole("dialog", { name: "Просмотр фотографии" });
    await expect(viewer.locator("img")).toHaveJSProperty("naturalWidth", 800);
    await viewer.getByLabel("Увеличить").click();
    await expect(viewer.getByLabel("Уменьшить")).toBeVisible();
    const downloading = b.waitForEvent("download");
    await viewer.getByLabel("Скачать фотографию").click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^photo-\d+\.webp$/);
    expect(await download.failure()).toBeNull();
    await b.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    expect(
      await b.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBeTruthy();
    await b.emulateMedia({ reducedMotion: "reduce" });
    await b.getByRole("button", { name: "Прикрепить", exact: true }).click();
    await b.getByLabel("Выбор фотографии").setInputFiles(data);
    await expect(b.getByAltText("Предпросмотр фотографии")).toBeVisible();
    await b.getByRole("button", { name: "Отправить сообщение" }).click();
    await expect(a.locator(".photo-tile")).toHaveCount(2);
    await expect(a.locator(".dialog-row p")).toContainText("Фотография");
    await clip.click();
    const chooser = a.waitForEvent("filechooser");
    await menu.getByRole("button", { name: "Документ" }).click();
    await (
      await chooser
    ).setFiles({
      name: "работа.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("pdf"),
    });
    await expect(a.getByLabel("Убрать файл")).toBeVisible();
    await send.click();
    const link = b.getByRole("link", { name: "Скачать файл работа.pdf" });
    await expect(link).toBeVisible();
    const fileDownload = b.waitForEvent("download");
    await link.click();
    const downloaded = await fileDownload;
    expect(downloaded.suggestedFilename()).toBe("работа.pdf");
    expect(await downloaded.failure()).toBeNull();
  } finally {
    await sender.close();
    await receiver.close();
  }
});
