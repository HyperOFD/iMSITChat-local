import { _android, chromium, expect } from "@playwright/test";

const origin = "http://127.0.0.1:18080";
const emulatorOrigin = "http://10.0.2.2:18080";
const pkg = "ru.imsit.chat";
const serial = process.env.ANDROID_SERIAL;
if (!serial) throw new Error("Укажите ANDROID_SERIAL тестового устройства.");
const devices = await _android.devices();
const device = devices.find((item) => item.serial() === serial);
if (!device) throw new Error("Тестовое устройство не подключено.");

let browser;
async function androidPage() {
  const page = await (await device.webView({ pkg }, { timeout: 15000 })).page();
  if (![origin, emulatorOrigin].includes(new URL(page.url()).origin)) {
    throw new Error(
      `Для теста выберите ${origin} с adb reverse или ${emulatorOrigin} в эмуляторе.`,
    );
  }
  page.setDefaultTimeout(10000);
  return page;
}
async function register(page, username) {
  await page.getByRole("link", { name: "Регистрация" }).click();
  await expect(
    page.getByRole("heading", { name: "Регистрация" }),
  ).toBeVisible();
  await page.getByLabel("Имя пользователя", { exact: true }).fill(username);
  await page.getByLabel("Пароль", { exact: true }).fill("Android QA " + suffix);
  await page.getByRole("button", { name: "Создать аккаунт" }).click();
  await expect(page.getByRole("heading", { name: "Диалоги" })).toBeVisible();
  await expect(page.locator(".site-head .identity")).toHaveText("iMSITChat");
  await expect(page.locator(".account .avatar")).toHaveText(
    username.slice(0, 2).toUpperCase(),
  );
  await expect(page.locator(".account .user-name")).toHaveText("@" + username);
}
const suffix = Date.now().toString(36);
const phoneName = "android_" + suffix;
const webName = "desktop_" + suffix;
const profile = (page) =>
  page.getByRole("link", { name: "Профиль", exact: true });
try {
  let phone = await androidPage();
  await phone.locator(".auth-card, .workspace").first().waitFor();
  if (await phone.locator(".workspace").count()) {
    if (new URL(phone.url()).hash === "#/profile")
      await phone.getByRole("button", { name: "Назад", exact: true }).click();
    await expect(profile(phone)).toHaveAttribute(
      "title",
      /^@android_[a-z0-9]+$/,
    );
    await profile(phone).click();
    await phone.getByRole("button", { name: "Выйти" }).click();
  }
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  });
  const desktop = await browser.newPage();
  await desktop.goto(origin);
  await register(desktop, webName);
  await register(phone, phoneName);
  await phone.getByRole("button", { name: "Новый диалог" }).click();
  await phone.getByLabel("Поиск собеседника").fill(webName);
  await phone.getByRole("button", { name: webName, exact: true }).click();
  await phone.getByLabel("Текст сообщения").fill("Привет с Android");
  await phone.getByRole("button", { name: "Отправить сообщение" }).click();
  await desktop.getByRole("link", { name: new RegExp(phoneName) }).click();
  await expect(desktop.locator(".bubble p").last()).toHaveText(
    "Привет с Android",
  );
  await desktop.getByLabel("Текст сообщения").fill("Ответ с компьютера");
  await expect(phone.locator(".peer-activity")).toHaveText("Печатает…");
  await desktop.getByLabel("Текст сообщения").press("Enter");
  await expect(phone.locator(".bubble p").last()).toHaveText(
    "Ответ с компьютера",
  );
  await expect(phone.locator(".message-who .avatar")).toHaveText(["AN", "DE"]);
  const activity = desktop.locator(".peer-activity");
  await expect(activity).toHaveText("В сети");
  await device.shell("input keyevent KEYCODE_HOME");
  await expect(activity).toContainText("Был(а) в сети", { timeout: 10000 });
  await desktop.getByLabel("Текст сообщения").fill("Сообщение в фоне");
  await desktop.getByLabel("Текст сообщения").press("Enter");
  await device.shell("am start -f 0x10200000 -n ru.imsit.chat/.ChatActivity");
  await expect(activity).toHaveText("В сети", { timeout: 10000 });
  await expect(phone.locator(".bubble p").last()).toHaveText(
    "Сообщение в фоне",
  );
  await phone.getByRole("button", { name: "Профиль собеседника" }).click();
  const peer = phone.getByRole("dialog", { name: "Профиль собеседника" });
  await expect(peer).toContainText(webName);
  await device.shell("input keyevent KEYCODE_BACK");
  await expect(peer).toHaveCount(0);
  await profile(phone).click();
  await expect(
    phone.getByRole("link", { name: "Адрес сервера" }),
  ).toBeVisible();
  await phone.getByLabel("Выбрать фото профиля").setInputFiles({
    name: "avatar.png",
    mimeType: "image/png",
    buffer: await desktop.locator(".brand").screenshot(),
  });
  await expect(phone.getByAltText("Предпросмотр фото профиля")).toBeVisible();
  await phone.getByRole("button", { name: "Сохранить" }).click();
  await expect(phone.locator(".profile .avatar img")).toHaveJSProperty(
    "naturalWidth",
    256,
  );
  await expect(desktop.locator(".chat-head .avatar img")).toHaveJSProperty(
    "naturalWidth",
    256,
  );
  await expect(desktop.locator(".message-who .avatar img")).toHaveCount(1);
  const status = "Отвечу вечером";
  await phone.getByRole("button", { name: "Установить статус" }).click();
  await phone.getByRole("textbox", { name: "Статус" }).fill(status);
  await phone.getByRole("button", { name: "Сохранить" }).click();
  await expect(phone.getByText(status)).toBeVisible();
  await desktop.getByRole("button", { name: "Профиль собеседника" }).click();
  await expect(desktop.getByRole("dialog")).toContainText(status);
  await desktop.keyboard.press("Escape");
  const root = phone.locator("html");
  const next =
    (await root.getAttribute("data-theme")) === "light" ? "dark" : "light";
  await phone.getByRole("button", { name: /^Включить .* тему$/ }).click();
  await expect(root).toHaveAttribute("data-theme", next);
  await device.shell("input keyevent KEYCODE_BACK");
  await expect(phone.getByRole("heading", { name: webName })).toBeVisible();
  await device.shell("input keyevent KEYCODE_BACK");
  await expect(phone.getByRole("heading", { name: "Диалоги" })).toBeVisible();
  await device.shell("am force-stop ru.imsit.chat");
  await device.shell("am start -W -n ru.imsit.chat/.ChatActivity");
  phone = await androidPage();
  await expect(profile(phone)).toHaveAttribute("title", "@" + phoneName);
  await expect(profile(phone).locator(".avatar img")).toHaveJSProperty(
    "naturalWidth",
    256,
  );
  await expect(phone.locator("html")).toHaveAttribute("data-theme", next);
  await phone.getByRole("link", { name: new RegExp(webName) }).click();
  await expect(phone.locator(".bubble p")).toHaveCount(3);
  await profile(phone).click();
  await expect(phone.getByText(status)).toBeVisible();
  await phone.getByRole("button", { name: "Удалить фото" }).click();
  await device.shell("input keyevent KEYCODE_BACK");
  await expect(phone.locator(".profile .avatar img")).toBeVisible();
  await phone.getByRole("button", { name: "Удалить фото" }).click();
  await phone.getByRole("button", { name: "Удалить", exact: true }).click();
  await expect(phone.locator(".profile .avatar")).toHaveText("AN");
  await expect(desktop.locator(".chat-head .avatar")).toHaveText("AN");
  await phone.getByRole("button", { name: "Выйти" }).click();
  await expect(
    phone.getByRole("heading", { name: "Вход в аккаунт" }),
  ).toBeVisible();
  console.log(
    "Проверены регистрация, переписка Android с браузером, фон, навигация, фото профиля, статус, тема, сохранение сессии и выход.",
  );
} finally {
  await browser?.close();
  await Promise.all(devices.map((item) => item.close()));
}
