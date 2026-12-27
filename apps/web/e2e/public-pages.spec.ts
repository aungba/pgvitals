import { expect, test, type Page } from "@playwright/test";
import { setupApiMocks } from "./helpers/mock-api";

const PAGES = {
  "/landing": "See what slows PostgreSQL down, and why",
  "/quickstart": "Watch your first database",
  "/docs": "Docs",
  "/faq": "Questions",
  "/security": "Security",
  "/privacy": "Privacy Policy",
  "/terms": "Terms of Service",
};
const LEGAL = ["/privacy", "/terms"];

/** Things we once promised and don't have. */
const UNSUPPORTED = /SOC ?2|KMS|HashiCorp|Discord|Supavisor|hundreds of|99\.99|0\.5 ?%|60 seconds|dedicated architect|private collector|VPC|1-click|terminate from slack|ChatOps|never reads?\b|zero customer|openapi\.json/i;

const main = (page: Page) => page.getByRole("main");
const topicOf = (page: Page) => main(page).getByRole("article").getByRole("heading", { level: 2 }).first();

const crashes: Error[] = [];
test.beforeEach(async ({ page }) => {
  crashes.length = 0;
  page.on("pageerror", (error) => crashes.push(error));
  await setupApiMocks(page);
});
test.afterEach(() => expect(crashes).toEqual([]));

for (const [path, title] of Object.entries(PAGES)) {
  test(`${path} opens, fits on a phone and promises only what exists`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("contentinfo").getByRole("link", { name: "Terms of Service" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Pricing" })).toHaveCount(0);
    if (!LEGAL.includes(path) && path !== "/docs") {
      await page.locator("details").evaluateAll((all) => all.forEach((d) => d.setAttribute("open", "")));
      expect(await main(page).innerText()).not.toMatch(UNSUPPORTED);
      expect(await main(page).innerText()).not.toMatch(/\$(?!1\b)\d/); // prices, not the $1 of SQL
    }
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
}

test("on a phone, the links are in a menu", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/landing");
  await expect(page.getByRole("navigation", { name: "Website" })).toBeHidden();
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("link", { name: "Quickstart", exact: true }).click();
  await expect(page).toHaveURL(/\/quickstart$/);
  await expect(page.getByRole("link", { name: "FAQ", exact: true })).toBeHidden();
});

test("the landing page shows the parts of the app, marked as an example", async ({ page }) => {
  await page.goto("/landing");
  const example = page.getByRole("region", { name: "Example", exact: true });
  await expect(example).toContainText("An example with made-up data.");
  await expect(example.getByRole("heading", { name: "Session 4211 is blocking 23 others" })).toBeVisible();
  await expect(example).toContainText("and 17 more");
  await expect(example.locator(".recharts-area")).toHaveCount(3);
  // The time in the title is the one on the chart, in every time zone
  await expect(example.locator("svg")).toContainText("14:03");
});

test("the theme can be changed", async ({ page }) => {
  await page.goto("/faq");
  await page.getByRole("contentinfo").getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test.describe("Docs", () => {
  test("every topic opens from the list and only describes what exists", async ({ page }) => {
    await page.goto("/docs");
    const links = page.getByRole("navigation", { name: "Topics" }).getByRole("link");
    const count = await links.count();
    expect(count).toBe(16);
    for (let i = 0; i < count; i++) {
      await links.nth(i).click();
      await expect(links.nth(i)).toHaveAttribute("aria-current", "page");
      const text = await main(page).getByRole("article").innerText();
      // The plans are described with the prices, which are set up later
      expect(text.replace(/Subscription Plan Tiers[\s\S]*/, "")).not.toMatch(UNSUPPORTED);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    }
  });

  test("an address opens its topic, and the browser's back button returns", async ({ page }) => {
    await page.goto("/docs#pooler-monitoring");
    await expect(topicOf(page)).toHaveText("PgBouncer");
    await page.getByRole("navigation", { name: "Previous and next topic" }).getByRole("link", { name: /Next/ }).click();
    await expect(topicOf(page)).toHaveText("Schema Changes");
    await page.goBack();
    await expect(topicOf(page)).toHaveText("PgBouncer");
  });

  test("search finds topics by keyword", async ({ page }) => {
    await page.goto("/docs");
    await page.getByRole("searchbox", { name: "Search topics" }).fill("debezium");
    await expect(page.getByRole("navigation", { name: "Topics" }).getByRole("link")).toHaveText(["Replication & Slots"]);
    await page.getByRole("searchbox", { name: "Search topics" }).fill("nothing like this");
    await expect(page.getByRole("status").filter({ hasText: "No topic matches" })).toBeVisible();
  });

  test("on a phone, the list closes after a choice", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/docs");
    await page.getByRole("button", { name: /All topics/ }).click();
    await page.getByRole("link", { name: "Autovacuum" }).click();
    await expect(topicOf(page)).toHaveText("Autovacuum");
    await expect(page.getByRole("searchbox", { name: "Search topics" })).toBeHidden();
  });
});

test("questions can be searched and filtered", async ({ page }) => {
  await page.goto("/faq");
  await page.getByRole("searchbox", { name: "Search questions" }).fill("datadog");
  await expect(page.locator("details")).toHaveCount(1);
  await page.locator("summary").click();
  await expect(page.getByText("PG Vitals only does PostgreSQL")).toBeVisible();
  await page.getByRole("button", { name: "Alerts", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "No question matches" })).toBeVisible();
});

test("the setup script gives access to tables only by choice", async ({ page }) => {
  await page.goto("/quickstart");
  const script = page.locator("pre").first();
  await expect(script).toContainText("GRANT SELECT ON ALL TABLES");
  await page.getByRole("checkbox", { name: /Show query plans/ }).uncheck();
  await expect(script).not.toContainText("GRANT SELECT");
  await expect(script).toContainText("GRANT pg_monitor");
});

test("the browser tab has our icon", async ({ page, request }) => {
  await page.goto("/landing");
  const icon = await page.locator('link[rel="icon"]').first().getAttribute("href");
  expect(await (await request.get(icon!)).text()).toContain("#2F5BFF");
  const apple = await page.locator('link[rel="apple-touch-icon"]').getAttribute("href");
  expect((await request.get(apple!)).status()).toBe(200);
});
