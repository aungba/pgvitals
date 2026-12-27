import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks, MOCK_DB_ID } from "./helpers/mock-api";

const choose = async (page: Page, theme: "Light" | "Dark" | "System") => {
  await page.getByRole("button", { name: "Account and settings" }).click();
  await page.getByRole("group", { name: "Theme" }).getByRole("button", { name: theme }).click();
  await page.keyboard.press("Escape");
};

test.describe("Theme", () => {
  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
  });

  test("a chosen theme survives a reload", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(`/databases/${MOCK_DB_ID}`);
    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-theme", "light");

    await choose(page, "Dark");
    await expect(html).toHaveAttribute("data-theme", "dark");
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(14, 20, 32)");
    await page.reload();
    await expect(html).toHaveAttribute("data-theme", "dark");
  });

  test("System follows the computer, also while the page is open", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(`/databases/${MOCK_DB_ID}`);
    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-theme", "dark");

    await choose(page, "Light");
    await expect(html).toHaveAttribute("data-theme", "light");
    await choose(page, "System");
    await expect(html).toHaveAttribute("data-theme", "dark");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(html).toHaveAttribute("data-theme", "light");
  });
});
