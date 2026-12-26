import { expect, test } from "@playwright/test";

test("Тема следует системе, а ручной выбор сохраняется при переходе и перезагрузке", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/#/login");
  const root = page.locator("html");
  const picker = page.getByLabel("Тема оформления");
  await expect(root).toHaveCSS("color-scheme", "dark");
  await picker.selectOption("light");
  await page.getByRole("link", { name: "Регистрация" }).click();
  await page.reload();
  await expect(picker).toHaveValue("light");
  await expect(root).toHaveCSS("color-scheme", "light");
  await picker.selectOption("system");
  await expect(root).toHaveCSS("color-scheme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root).toHaveCSS("color-scheme", "light");
});

test("На узком экране выбор темы занимает одну иконку и получает фокус с клавиатуры", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/#/login");
  const control = page.locator(".theme-picker");
  const picker = page.getByRole("combobox", { name: "Тема оформления" });
  await page.getByLabel("Имя пользователя", { exact: true }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(picker).toBeFocused();
  await expect(control).toHaveCSS("outline-style", "solid");
  await expect(control.locator("svg")).toBeVisible();
  await expect(control).toHaveAttribute("title", "Системная тема");
  await expect(control).toHaveCSS("width", "40px");
  await picker.selectOption("dark");
  await expect(picker).toHaveValue("dark");
  await expect(control).toHaveAttribute("title", "Тёмная тема");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await picker.selectOption("system");
  await expect(picker).toHaveValue("system");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
});
