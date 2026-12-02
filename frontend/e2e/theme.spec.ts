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
