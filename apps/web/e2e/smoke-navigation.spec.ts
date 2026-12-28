import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks, MOCK_DB_ID, OTHER_DB_ID } from "./helpers/mock-api";

const GROUPS = {
  Now: [""],
  Incidents: ["Incidents", "Hints"],
  Queries: ["Queries", "Plans"],
  Tune: ["Indexes", "Config"],
  Health: ["Health", "Pooler"],
  Events: ["Alerts", "Server events", "Schema"],
};
const home = `/databases/${MOCK_DB_ID}`;
const pathOf = (page: Page) => new URL(page.url()).pathname;

test.describe("Header and menu", () => {
  const crashes: Error[] = [];
  test.beforeEach(async ({ page }) => {
    crashes.length = 0;
    page.on("pageerror", (error) => crashes.push(error));
    await setupApiMocks(page);
  });
  test.afterEach(() => expect(crashes).toEqual([]));

  test("pages outside a database have no database menu", async ({ page }) => {
    await page.goto("/settings/team");
    await expect(page).toHaveTitle(/PG Vitals/i);
    await expect(page.getByRole("button", { name: "Switch database, current: All databases" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Database" })).toHaveCount(0);
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Billing" }).click();
    await expect.poll(() => pathOf(page)).toBe("/settings/billing");
  });

  test("a wrong address or database says so, and leads back", async ({ page }) => {
    for (const [path, title] of [["/nope", "This page doesn't exist"], ["/databases/gone/queries", "This database isn't here"]]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 2, name: title })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Database", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
      await page.getByRole("main").getByRole("link", { name: "All databases" }).click();
      await expect.poll(() => pathOf(page)).toBe("/");
    }
  });

  test("every database page is reachable from the menu", async ({ page }) => {
    await page.goto(home);
    const menu = page.getByRole("navigation", { name: "Database", exact: true });

    for (const [group, pages] of Object.entries(GROUPS)) {
      // The first one: Queries and Health are also the name of a page in the list
      await menu.getByRole("link", { name: group, exact: true }).first().click();
      const row = page.getByRole("navigation", { name: `${group} pages` });
      if (pages.length === 1) {
        await expect.poll(() => pathOf(page)).toBe(home);
        await expect(row).toHaveCount(0);
        continue;
      }
      await expect(row.getByRole("link")).toHaveText(pages);
      for (const name of pages) {
        await row.getByRole("link", { name, exact: true }).click();
        await expect.poll(() => pathOf(page)).toBe(`${home}/${name === "Server events" ? "logs" : name.toLowerCase()}`);
        await expect(row.getByRole("link", { name, exact: true })).toHaveAttribute("aria-current", "page");
        await expect(menu.locator("> div > [aria-current]")).toHaveText(group);
      }
    }
  });

  test("a page of the menu opens without waiting for the server", async ({ page }) => {
    await page.goto(home);
    await page.waitForLoadState("networkidle");
    // From here on the server doesn't answer for pages any more
    await page.route(/[?&]_rsc=/, () => {});
    const menu = page.getByRole("navigation", { name: "Database", exact: true });
    await menu.getByRole("link", { name: "Tune", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Indexes" })).toBeAttached({ timeout: 2000 });
    expect(pathOf(page)).toBe(`${home}/indexes`);
  });

  test("the menu shows the clicked page at once when the server is slow", async ({ page }) => {
    let answer = () => {};
    const slow = new Promise<void>((resolve) => (answer = resolve));
    await page.route(/[?&]_rsc=/, async (route) => {
      await slow;
      await route.continue();
    });
    await page.goto(home);
    const menu = page.getByRole("navigation", { name: "Database", exact: true });
    await menu.getByRole("link", { name: "Tune", exact: true }).click();
    await expect(menu.locator("> div > [aria-current]")).toHaveText("Tune", { timeout: 1000 });
    await expect(page.getByRole("main")).toHaveAttribute("aria-busy", "true");
    expect(pathOf(page)).toBe(home);
    answer();
    await expect.poll(() => pathOf(page)).toBe(`${home}/indexes`);
    await expect(page.getByRole("main")).not.toHaveAttribute("aria-busy");
  });

  test("the menu can be minimized, and stays so", async ({ page }) => {
    await page.goto(`${home}/indexes`);
    const menu = page.getByRole("navigation", { name: "Database", exact: true });
    const width = async () => (await page.getByRole("banner").boundingBox())!.width;
    expect(await width()).toBeGreaterThan(150);

    await page.getByRole("button", { name: "Minimize menu" }).click();
    expect(await width()).toBeLessThan(80);
    await page.reload();
    await expect(page.getByRole("button", { name: "Expand menu" })).toBeVisible();
    expect(await width()).toBeLessThan(80);

    // Every page is still one click away, also for groups that are not open
    const pages = page.getByRole("navigation", { name: "Events pages" });
    const panel = pages.locator("../..");
    await expect(panel).toHaveCSS("opacity", "0");
    await menu.getByRole("link", { name: "Events", exact: true }).hover();
    await pages.getByRole("link", { name: "Server events" }).click();
    await expect.poll(() => pathOf(page)).toBe(`${home}/logs`);
    await page.mouse.move(700, 600);
    await expect(panel).toHaveCSS("opacity", "0");

    // And by keyboard
    await page.getByRole("button", { name: /^Switch database/ }).focus();
    // Now, Incidents with its two pages, and Queries with its first one
    for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
    await expect(page.getByRole("navigation", { name: "Queries pages" }).getByRole("link", { name: "Queries" })).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect.poll(() => pathOf(page)).toBe(`${home}/plans`);

    // A phone has its own layout, where it changes nothing
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("button", { name: "Expand menu" })).toBeHidden();
    await expect(page.getByRole("navigation", { name: "Queries pages" })).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.getByRole("button", { name: "Expand menu" }).click();
    expect(await width()).toBeGreaterThan(150);
  });

  test("switching database keeps the page", async ({ page }) => {
    await page.goto(`${home}/config`);
    await page.getByRole("button", { name: "Switch database, current: production-primary" }).click();
    await page.getByRole("link", { name: "staging-replica" }).click();
    await expect.poll(() => pathOf(page)).toBe(`/databases/${OTHER_DB_ID}/config`);
    await expect(page.getByRole("button", { name: "Switch database, current: staging-replica" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Add database" })).toHaveCount(0);
  });

  test("the account menu leads to billing, team, docs and the website", async ({ page }) => {
    await page.goto(home);
    const button = page.getByRole("button", { name: "Account and settings" });
    await button.click();
    for (const [name, href] of [["Billing", "/settings/billing"], ["Team", "/settings/team"], ["Docs", "/docs"], ["Website", "/landing"]]) {
      await expect(page.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
    }
    await page.getByRole("link", { name: "Team", exact: true }).click();
    await expect.poll(() => pathOf(page)).toBe("/settings/team");
  });

  test("menus work by keyboard", async ({ page }) => {
    await page.goto(home);
    const switcher = page.getByRole("button", { name: /^Switch database/ });
    const all = page.getByRole("link", { name: "All databases", exact: true });

    await switcher.focus();
    await page.keyboard.press("Enter");
    await expect(switcher).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Tab");
    await expect(all).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(all).toHaveCount(0);
    await expect(switcher).toBeFocused();

    // Leaving the menu closes it
    await page.keyboard.press("Enter");
    await expect(all).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await expect(all).toHaveCount(0);

    await switcher.click();
    await expect(all).toBeVisible();
    await page.mouse.click(700, 600);
    await expect(all).toHaveCount(0);
  });

  test("nothing scrolls the page sideways on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    for (const path of [home, `${home}/schema`, "/settings/billing", "/design"]) {
      await page.goto(path);
      await expect(page.getByRole("button", { name: "Account and settings" })).toBeVisible();
      expect(await overflow(), path).toBeLessThanOrEqual(0);
    }

    // The current group is in view, and both menus fit
    await page.goto(`${home}/schema`);
    await expect(page.getByRole("link", { name: "Events", exact: true })).toBeInViewport({ ratio: 1 });
    for (const name of [/^Switch database/, "Account and settings"]) {
      await page.getByRole("button", { name }).click();
      const last = page.locator("header [aria-expanded=true] + div");
      await expect(last).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Escape");
    }
  });
});
