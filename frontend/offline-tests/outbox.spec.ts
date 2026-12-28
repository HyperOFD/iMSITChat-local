import { expect, test, type Page, type Request } from "@playwright/test";
import type { Message } from "../src/api/client";
import { full, ids, message, offline, range, saved, start } from "./mock";

type Post = { kind: "photo" | "text"; client_id: string; body: string };
type Sent = Message & { client_id: string };

// Проверяем настоящий multipart и байты, восстановленные из хранилища телефона.
async function parsePost(req: Request): Promise<Post> {
  expect(req.headers()["x-imsit-request"]).toBe("1");
  if (new URL(req.url()).pathname.endsWith("/messages")) {
    const { client_id, body } = req.postDataJSON();
    return { kind: "text", client_id, body };
  }
  const form = await new Response(new Uint8Array(req.postDataBuffer()!), {
    headers: req.headers(),
  }).formData();
  const file = form.get("file") as File;
  expect(file.type).toBe("image/webp");
  expect(Buffer.from(await file.arrayBuffer())).toEqual(full);
  return {
    kind: "photo",
    client_id: String(form.get("client_id")),
    body: String(form.get("caption")),
  };
}

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

async function chat(page: Page) {
  const server = await start(page);
  const control = {
    attempts: [] as Post[],
    committed: new Map<string, Sent>(),
    dropOnce: false,
    rejectOnce: 0,
    hold: Promise.resolve(),
  };
  await page.route("**/_device/gallery", (route) =>
    route.fulfill({ json: { status: "system", ids: [] } }),
  );
  await page.route(/\/api\/dialogs\/7\/(messages|photos)$/, async (route) => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    server.posts++;
    if (!server.online || server.user !== 1)
      return route.abort("connectionrefused");
    const post = await parsePost(req);
    expect(post.client_id).toMatch(/^[a-f0-9]{32}$/);
    control.attempts.push(post);
    if (control.rejectOnce) {
      const status = control.rejectOnce;
      control.rejectOnce = 0;
      return route.fulfill({
        status,
        json: { error: { message: "Запрос отклонён" } },
      });
    }
    const prior = control.committed.get(post.client_id);
    const item = prior ?? {
      ...message(server.count + 1),
      sender_id: 1,
      client_id: post.client_id,
      body: post.kind === "text" ? post.body : "📷 Фотография",
      attachments:
        post.kind === "photo"
          ? [{ ...message(1).attachments![0], id: 9, caption: post.body }]
          : [],
    };
    control.committed.set(post.client_id, item);
    if (control.dropOnce) {
      // Запись состоялась, ответ потерян, а снимок истории пока отстаёт.
      control.dropOnce = false;
      server.online = false;
      return route.abort("connectionreset");
    }
    await control.hold;
    server.count = item.id;
    server.messages.set(item.id, item);
    return route.fulfill({ status: prior ? 200 : 201, json: item });
  });
  server.online = false;
  await page.reload();
  await expect(offline(page)).toBeVisible();
  await page.getByRole("link", { name: /alice/ }).click();
  await expect.poll(() => ids(page)).toEqual([1, 2, 3]);

  const pending = page.locator(".timeline [data-client-id]");
  async function send(body: string, photo = false) {
    const before = await pending.count();
    if (photo) {
      await page
        .getByRole("button", { name: "Прикрепить", exact: true })
        .click();
      await page.getByLabel("Выбор фотографии", { exact: true }).setInputFiles({
        name: "test.webp",
        mimeType: "image/webp",
        buffer: full,
      });
      await expect(page.getByAltText("Предпросмотр фотографии")).toBeVisible();
    }
    const input = page.getByLabel("Текст сообщения");
    await input.fill(body);
    await page.getByRole("button", { name: "Отправить сообщение" }).click();
    await expect(input).toHaveValue("");
    await expect(pending).toHaveCount(before + 1);
    await expect(pending.last()).toContainText(body);
    await expect(pending.last()).toContainText("В очереди");
    return (await pending.last().getAttribute("data-client-id"))!;
  }
  async function reconnect() {
    server.online = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
  }
  return { server, control, pending, send, reconnect };
}

test("Текст, фото с подписью и повторный ввод того же текста переживают перезапуск и уходят по порядку", async ({
  page,
}) => {
  const { server, control, pending, send, reconnect } = await chat(page);
  const keys = [
    await send("Повтор"),
    await send("Подпись", true),
    await send("Повтор"),
  ];
  expect(new Set(keys).size).toBe(3);
  await page.reload();
  await expect(offline(page)).toBeVisible();
  await expect(pending).toHaveCount(3);
  await expect(pending.nth(1)).toContainText("Подпись");
  expect(
    await pending.evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-client-id")),
    ),
  ).toEqual(keys);
  expect(server.posts).toBe(0);
  await reconnect();
  await expect.poll(() => ids(page)).toEqual(range(6));
  await expect(pending).toHaveCount(0);
  expect(control.attempts).toEqual([
    { kind: "text", client_id: keys[0], body: "Повтор" },
    { kind: "photo", client_id: keys[1], body: "Подпись" },
    { kind: "text", client_id: keys[2], body: "Повтор" },
  ]);
  await saved(page, 6, 2);
  server.online = false;
  await page.reload();
  await expect.poll(() => ids(page)).toEqual(range(6));
  await expect(pending).toHaveCount(0);
  await expect(page.locator('[data-mid="5"]')).toContainText("Подпись");
  await reconnect();
  await expect(offline(page)).toBeHidden();
  expect(server.posts).toBe(3);
});

for (const photo of [false, true]) {
  test(
    (photo ? "Фото" : "Текст") +
      " после потери ответа и перезапуска отправляется с исходным ключом",
    async ({ page }) => {
      const { server, control, pending, send, reconnect } = await chat(page);
      const key = await send("Проверка повтора", photo);
      control.dropOnce = true;
      await reconnect();
      await expect.poll(() => control.committed.size).toBe(1);
      await expect.poll(() => server.online).toBe(false);
      await page.reload();
      await expect(offline(page)).toBeVisible();
      await expect(pending).toHaveAttribute("data-client-id", key);
      await reconnect();
      await expect.poll(() => ids(page), { timeout: 15000 }).toEqual(range(4));
      await expect(pending).toHaveCount(0);
      expect(control.attempts).toHaveLength(2);
      expect(control.attempts[1]).toEqual(control.attempts[0]);
      expect(control.attempts[0].client_id).toBe(key);
      expect(control.committed.size).toBe(1);
      expect(server.posts).toBe(2);
    },
  );
}

test("Повторы WS, история и задержанный ответ POST объединяются только для своего отправителя", async ({
  page,
}) => {
  const { server, control, pending, send, reconnect } = await chat(page);
  const key = await send("Исходящее");
  const peer = { ...message(4), client_id: key };
  server.messages.set(4, peer);
  server.count = 4;
  const sockets = server.sockets;
  const history = gate(),
    reply = gate();
  server.waitForHistory = history.wait;
  control.hold = reply.wait;
  try {
    await reconnect();
    await expect.poll(() => server.sockets).toBeGreaterThan(sockets);
    await expect.poll(() => control.committed.size).toBe(1);
    server.emit({ type: "message.created", message: peer });
    await expect(page.locator('[data-mid="4"]')).toHaveCount(1);
    await expect(pending).toHaveCount(1);
    const own = control.committed.get(key)!;
    server.messages.set(own.id, own);
    server.count = own.id;
    server.emit({ type: "message.created", message: own });
    server.emit({ type: "message.created", message: own });
    await expect(page.locator('[data-mid="5"]')).toHaveCount(1);
    await expect(pending).toHaveCount(0);
    history.open();
    await expect.poll(() => ids(page)).toEqual(range(5));
  } finally {
    history.open();
    reply.open();
  }
  await saved(page, 5);
  await page.reload();
  await expect.poll(() => ids(page)).toEqual(range(5));
  await expect(pending).toHaveCount(0);
  expect(server.posts).toBe(1);
});

test("Очередь ждёт подтверждения ключа LAN даже при доступности сети", async ({
  page,
}) => {
  const { server, pending, send } = await chat(page);
  await send("Проверка сервера");
  server.pending = true;
  server.online = true;
  server.requests = 0;
  await page.reload();
  await expect(pending).toHaveCount(1);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(offline(page)).toBeVisible();
  expect(server.requests).toBe(0);
  expect(server.posts).toBe(0);
  await page.evaluate(() => {
    window.imsitServerReady = true;
    window.dispatchEvent(new Event("imsit-server"));
  });
  await expect.poll(() => ids(page)).toEqual(range(4));
  await expect(pending).toHaveCount(0);
  expect(server.posts).toBe(1);
});

for (const user of [0, 3]) {
  test(
    (user ? "Смена аккаунта" : "Ответ 401") +
      " исключает отправку предыдущей очереди",
    async ({ page }) => {
      const { server, pending, send, reconnect } = await chat(page);
      await send("Прежний профиль");
      await send("Фото прежнего профиля", true);
      server.user = user;
      await reconnect();
      if (user)
        await expect(page.locator(".account")).toHaveAttribute(
          "title",
          "@reader3",
        );
      else
        await expect(
          page.getByRole("button", { name: "Войти", exact: true }),
        ).toBeVisible();
      await expect(
        page.getByText("Прежний профиль", { exact: true }),
      ).toHaveCount(0);
      await expect(pending).toHaveCount(0);
      expect(server.posts).toBe(0);
      server.user = 1;
      await page.goto("/?again#/dialogs/7");
      await expect.poll(() => ids(page)).toEqual(range(3));
      await expect(pending).toHaveCount(0);
      expect(server.posts).toBe(0);
    },
  );
}

test("У текста и фото статус собеседника меняется по WS и сверяется с REST без отката", async ({
  page,
}) => {
  const { server, send, reconnect } = await chat(page);
  await send("Фото в очереди", true);
  await send("Текст в очереди");
  const sockets = server.sockets;
  await reconnect();
  await expect.poll(() => server.sockets).toBeGreaterThan(sockets);
  const mark = (id: number, status: string) =>
    page.locator(`[data-mid="${id}"] [aria-label="${status}"]`);
  await expect(mark(4, "Отправлено")).toBeVisible();
  await expect(mark(5, "Отправлено")).toBeVisible();

  const peer = server.receipts[1];
  function update(delivered_id: number, read_id: number) {
    server.emit({
      type: "receipt.updated",
      receipt: { ...peer, delivered_id, read_id },
    });
  }
  update(5, 0);
  await expect(mark(4, "Доставлено")).toBeVisible();
  await expect(mark(5, "Доставлено")).toBeVisible();
  update(5, 4);
  await expect(mark(4, "Прочитано")).toBeVisible();
  update(4, 0);
  // Следующее событие того же сокета позволяет дождаться обработки старой отметки.
  server.count = 6;
  server.emit({ type: "message.created", message: message(6) });
  await expect(page.locator('[data-mid="6"]')).toHaveCount(1);
  await expect(mark(4, "Прочитано")).toBeVisible();
  await expect(mark(5, "Доставлено")).toBeVisible();

  // Новая отметка стала известна только через список диалогов.
  peer.delivered_id = peer.read_id = 5;
  await page.reload();
  await expect(mark(5, "Прочитано")).toBeVisible();
  await saved(page, 6, 2);
  server.online = false;
  await page.reload();
  await expect(offline(page)).toBeVisible();
  await expect(mark(5, "Прочитано")).toBeVisible();
});

test("Ошибка записи оставляет черновик и исключает отправку до сохранения", async ({
  page,
}) => {
  const { pending, server, reconnect } = await chat(page);
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      const request = add.call(this, value, key);
      if (this.name === "outbox") {
        this.transaction.abort();
        IDBObjectStore.prototype.add = add;
      }
      return request;
    };
  });
  const draft = page.getByLabel("Текст сообщения");
  await draft.fill("Проверка хранилища");
  await draft.press("Enter");
  await expect(page.getByText(/Не удалось записать сообщение/)).toBeVisible();
  await expect(draft).toHaveValue("Проверка хранилища");
  await reconnect();
  await expect(offline(page)).toBeHidden();
  await expect(pending).toHaveCount(0);
  expect(server.posts).toBe(0);
  await draft.press("Enter");
  await expect.poll(() => ids(page)).toEqual(range(4));
  expect(server.posts).toBe(1);
});

test("Отказ по одному сообщению не блокирует очередь, повтор сохраняет ключ", async ({
  page,
}) => {
  const { control, pending, send, reconnect } = await chat(page);
  const first = await send("Первое");
  const second = await send("Второе");
  control.rejectOnce = 422;
  await reconnect();
  await expect(pending).toHaveCount(1);
  await expect(pending).toContainText("Запрос отклонён");
  await expect.poll(() => ids(page)).toEqual(range(4));
  await page.reload();
  await pending.getByRole("button", { name: "Повторить" }).click();
  await expect.poll(() => ids(page)).toEqual(range(5));
  await expect(pending).toHaveCount(0);
  expect(control.attempts.map((m) => m.client_id)).toEqual([
    first,
    second,
    first,
  ]);
});

test("После 503 очередь автоматически повторяет операцию с тем же ключом", async ({
  page,
}) => {
  const { control, pending, send, reconnect } = await chat(page);
  const key = await send("Повтор без перезапуска", true);
  control.rejectOnce = 503;
  await reconnect();
  await expect.poll(() => ids(page), { timeout: 10000 }).toEqual(range(4));
  await expect(pending).toHaveCount(0);
  expect(control.attempts.map((m) => m.client_id)).toEqual([key, key]);
});

test("Фото открывается из очереди и после подтверждения до получения WebP", async ({
  page,
}) => {
  const { server, pending, send, reconnect } = await chat(page);
  await send("Сохранённое фото", true);
  await page.reload();
  await expect(offline(page)).toBeVisible();
  const image = page.getByAltText("Фотография из переписки");
  await pending.getByRole("button", { name: "Открыть фотографию" }).click();
  await expect(image).toHaveJSProperty("naturalWidth", 16);
  await page.getByRole("button", { name: "Закрыть фотографию" }).click();
  let downloads = 0;
  await page.route(/\/api\/attachments\/9/, (route) => {
    downloads++;
    server.online = false;
    return route.abort("connectionreset");
  });
  await reconnect();
  await expect.poll(() => downloads).toBeGreaterThan(0);
  await page.reload();
  await expect(offline(page)).toBeVisible();
  await expect(pending).toHaveCount(0);
  await page
    .locator('[data-mid="4"]')
    .getByRole("button", { name: "Открыть фотографию" })
    .click();
  await expect(image).toHaveJSProperty("naturalWidth", 16);
  expect(server.posts).toBe(1);
});
