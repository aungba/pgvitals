import { test, expect } from "@playwright/test";
import { setupApiMocks } from "./helpers/mock-api";

test.describe("Time bar", () => {
  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
    await page.goto("/design?range=6h");
    await expect(page.getByText(/^Live, \d\d:\d\d$/)).toBeVisible();
  });

  test("goes back in time by keyboard, keeps it in the address, and returns to live", async ({ page }) => {
    const slider = page.getByRole("slider", { name: "Moment to view" });
    await slider.focus();
    for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowLeft");
    await expect(page.getByText(/^Viewing \d\d:\d\d$/)).toBeVisible();
    await expect(slider).toHaveAttribute("aria-valuetext", /% of connections used/);
    await expect(page).toHaveURL(/range=6h&at=/);

    const minutesAgo = (Date.now() - Date.parse(new URL(page.url()).searchParams.get("at")!)) / 60_000;
    expect(minutesAgo).toBeGreaterThan(29);
    expect(minutesAgo).toBeLessThan(32);

    const viewed = await page.getByText(/^Viewing/).textContent();
    await page.reload();
    await expect(page.getByText(viewed!, { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Back to live" }).click();
    await expect(page.getByText(/^Live,/)).toBeVisible();
    await expect(page).toHaveURL(/\/design\?range=6h$/);
  });

  test("says when a moment has no data", async ({ page }) => {
    const slider = page.getByRole("slider", { name: "Moment to view" });
    await slider.focus();
    await page.keyboard.press("Home");
    for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
    await expect(slider).toHaveAttribute("aria-valuetext", /no data/);
  });

  test("an issue mark and a click on the bars go to their moment", async ({ page }) => {
    await page.getByRole("button", { name: /Order lookup now scans/ }).click();
    await expect(page).toHaveURL(/at=/);
    const at = () => new URL(page.url()).searchParams.get("at");
    const first = at();
    const box = (await page.getByRole("slider", { name: "Moment to view" }).boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.8, box.y + box.height - 6);
    await expect.poll(at).not.toBe(first);
    const minutesAgo = (Date.now() - Date.parse(at()!)) / 60_000;
    expect(minutesAgo).toBeGreaterThan(60);
    expect(minutesAgo).toBeLessThan(84);
  });

  test("shows a custom period, and refuses a reversed one", async ({ page }) => {
    await page.getByRole("button", { name: "Custom", exact: true }).click();
    await page.getByLabel("From").fill("2026-01-02T10:00");
    await page.getByLabel("To", { exact: true }).fill("2026-01-02T09:00");
    await expect(page.getByRole("button", { name: "Apply" })).toBeDisabled();
    await page.getByLabel("To", { exact: true }).fill("2026-01-02T12:00");
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByText("Viewing 12:00")).toBeVisible();
    await expect(page).toHaveURL(/from=.*&to=/);
  });
});
