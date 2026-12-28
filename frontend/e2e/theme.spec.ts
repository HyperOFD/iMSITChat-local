import { expect, test } from "@playwright/test";

test("На настольном сайте тема из профиля применяется в обеих вкладках и после перезагрузки", async ({
  page,
  context,
}) => {
  await context.route("**/api/me", (route) =>
    route.fulfill({ json: { id: 1, username: "reader", role: "admin" } }),
  );
  await context.route("**/api/dialogs", (route) => route.fulfill({ json: [] }));
  await context.routeWebSocket("**/api/events", (socket) =>
    socket.send(JSON.stringify({ type: "heartbeat", activity: [] })),
  );
  const other = await context.newPage();
  for (const tab of [page, other]) {
    await tab.setViewportSize({ width: 1280, height: 820 });
    await tab.emulateMedia({ colorScheme: "light" });
    await tab.goto("/#/dialogs");
    await expect(tab.getByRole("heading", { name: "Диалоги" })).toBeVisible();
    await expect(tab.locator("html")).toHaveCSS("color-scheme", "light");
  }

  const header = page.getByRole("banner");
  await expect(header.locator("a, button, select")).toHaveCount(1);
  const account = header.getByRole("link", { name: "Профиль" });
  await expect(account.locator(".avatar")).toHaveText("RE");
  await expect(account.getByText("@reader", { exact: true })).toBeVisible();
  await account.click();
  const profile = page.getByRole("main");
  await expect(profile.getByRole("heading", { name: "Профиль" })).toBeVisible();
  await expect(profile.getByText("@reader", { exact: true })).toBeVisible();
  await expect(
    profile.getByRole("link", { name: "Адрес сервера" }),
  ).toHaveCount(0);
  await expect(
    profile.getByRole("link", { name: "Пользователи" }),
  ).toBeVisible();
  await expect(profile.getByRole("button", { name: "Выйти" })).toBeVisible();
  await profile.getByRole("button", { name: "Включить тёмную тему" }).click();
  await expect(other.locator("html")).toHaveCSS("color-scheme", "dark");
  await profile.getByRole("button", { name: "Назад" }).click();
  await expect(page).toHaveURL(/#\/dialogs$/);
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Диалоги" })).toBeVisible();
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
});

test("Тема следует системе, а ручной выбор сохраняется при переходе и перезагрузке", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/#/login");
  const root = page.locator("html");
  const toggle = page.getByRole("button", { name: "Включить светлую тему" });
  await expect(root).toHaveCSS("color-scheme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root).toHaveCSS("color-scheme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await toggle.click();
  await expect(root).toHaveCSS("color-scheme", "light");
  await page.getByRole("link", { name: "Регистрация" }).click();
  await page.reload();
  await expect(root).toHaveCSS("color-scheme", "light");
  await page.getByRole("button", { name: "Включить тёмную тему" }).click();
  await page.emulateMedia({ colorScheme: "light" });
  await page.reload();
  await expect(toggle).toBeVisible();
  await expect(root).toHaveCSS("color-scheme", "dark");
});

test("На узком экране выбор темы занимает одну иконку и получает фокус с клавиатуры", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/#/login");
  const control = page.getByRole("button", { name: "Включить тёмную тему" });
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await page.getByLabel("Имя пользователя", { exact: true }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(control).toBeFocused();
  await expect(control).toHaveCSS("outline-style", "solid");
  await expect(control.locator("svg.lucide-moon")).toBeVisible();
  await expect(control).toHaveCSS("width", "40px");
  await page.keyboard.press("Enter");
  const light = page.getByRole("button", { name: "Включить светлую тему" });
  await expect(light).toBeFocused();
  await expect(light.locator("svg.lucide-sun")).toBeVisible();
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await page.keyboard.press("Space");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
});
