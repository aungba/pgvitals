import { test, expect } from "@playwright/test";
import { setupApiMocks, MOCK_DB_ID, OTHER_DB_ID } from "./helpers/mock-api";
import { overviewAt, snapshotsBetween } from "./helpers/sample-data";

const home = `/databases/${MOCK_DB_ID}`;
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const TITLE = "Session 4101 is blocking 2 others";

test.describe("All databases", () => {
  test.beforeEach(({ page }) => setupApiMocks(page));

  test("puts the one with a problem first and links to that problem", async ({ page }) => {
    await page.goto("/");
    const names = page.getByRole("region", { name: "All databases" }).getByRole("rowheader");
    await expect(names).toHaveText([/production-primary/, /staging-replica/]);
    await expect(page.getByText("2 databases, 1 needs attention")).toBeVisible();

    await page.getByRole("columnheader", { name: "Database" }).first().getByRole("button").click();
    await page.getByRole("columnheader", { name: "Connections" }).getByRole("button").click();
    await page.getByRole("columnheader", { name: "Connections" }).getByRole("button").click();
    await expect(names).toHaveText([/staging-replica/, /production-primary/]);

    await page.getByRole("link", { name: "report-job left a transaction open", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${home}\\?problem=idle_in_transaction`));
    await expect(page.getByRole("heading", { name: "report-job left a transaction open" })).toBeVisible();
  });

  test("says that a database sends no data", async ({ page }) => {
    await page.route("**/api/databases/summary", (route) =>
      route.fulfill({
        json: {
          databases: [{
            id: OTHER_DB_ID, name: "silent", environment: "staging", updatedAt: minutesAgo(12.5), stale: true, connections: null, history: [],
            cacheHitRatio: null, dbSizeBytes: null, replicaLagSeconds: null, problems: [],
          }],
        },
      })
    );
    await page.goto("/");
    await expect(page.getByText("No data for 12 min")).toBeVisible();
    await expect(page.getByText("Nothing is wrong right now.")).toHaveCount(0);
  });

  test("offers to add the first database, and to try again after an error", async ({ page }) => {
    let fail = true;
    await page.route("**/api/databases/summary", (route) =>
      fail ? route.fulfill({ status: 400, json: { error: "Out of order" } }) : route.fulfill({ json: { databases: [] } })
    );
    await page.goto("/");
    await expect(page.getByRole("alert").filter({ hasText: "Couldn't load your databases" })).toBeVisible({ timeout: 15_000 });
    fail = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("heading", { name: "No databases yet" })).toBeVisible();
  });
});

test.describe("Now", () => {
  test.beforeEach(({ page }) => setupApiMocks(page));

  test("says that many transactions are rolled back, and leads to them", async ({ page }) => {
    await page.route(`**/api/databases/${MOCK_DB_ID}/overview**`, async (route) => {
      const now = overviewAt(MOCK_DB_ID, null);
      await route.fulfill({ json: { ...now, snapshot: { ...now.snapshot, id: "calm" }, problems: [], rollbacks: { percent: 15.2, count: 1800 } } });
    });
    await page.goto(home);
    await expect(page.getByRole("heading", { name: "Nothing is wrong right now" })).toBeVisible();
    await expect(page.getByText("Worth a look: 15% of transactions were rolled back in the last hour.")).toBeVisible();
    await page.getByRole("link", { name: "15% of transactions were rolled back" }).click();
    await expect(page).toHaveURL(/logs\?filter=high_rollback_rate/);
    const row = page.getByRole("region", { name: "Events", exact: true }).getByRole("row", { name: /15% of transactions rolled back/ });
    await expect(row).toContainText("Warning");
    await expect(row).toContainText("1,800");
  });

  test("without a problem, shows the last incident", async ({ page }) => {
    const now = overviewAt(MOCK_DB_ID, null);
    await page.route(`**/api/databases/${MOCK_DB_ID}/overview**`, (route) => route.fulfill({ json: { ...now, snapshot: { ...now.snapshot, id: "calm" }, problems: [] } }));
    await page.goto(home);
    await expect(page.getByText(/^Last incident: .*, over since /)).toBeVisible();
    await expect(page.getByText(/Worth a look/)).toHaveCount(0);
    await page.getByText(/^Last incident/).getByRole("link").click();
    await expect(page).toHaveURL(/incidents\?incident=/);
  });

  test("the charts of a young database start at its first check", async ({ page }) => {
    const first = new Date(Date.now() - 65 * 60_000);
    const asked: string[] = [];
    await page.route(`**/api/databases/${MOCK_DB_ID}/overview**`, (route) => route.fulfill({ json: { ...overviewAt(MOCK_DB_ID, null), firstCheckAt: first.toISOString() } }));
    page.on("request", (r) => r.url().includes("/snapshots?") && asked.push(new URL(r.url()).searchParams.get("from")!));
    await page.goto(home);
    await expect(page.getByText(/^Since \d\d:\d\d$/)).toBeVisible();
    await expect(page.getByText(/when PG Vitals started to watch/)).toBeVisible();
    await expect.poll(() => asked.at(-1)).toBe(first.toISOString());
    await page.getByRole("button", { name: "1h", exact: true }).click();
    await expect(page.getByText(/^Since \d\d:\d\d$/)).toHaveCount(0);
  });

  test("a chart far below the limit is drawn up to its highest value", async ({ page }) => {
    await page.goto(home);
    await expect(page.getByText(/The dotted line is the limit/)).toBeVisible();
    await expect(page.getByText(/^Peak: /)).toHaveCount(0);
    await page.route(`**/api/databases/${MOCK_DB_ID}/snapshots**`, (route) => {
      const { searchParams } = new URL(route.request().url());
      return route.fulfill({ json: { snapshots: snapshotsBetween(MOCK_DB_ID, searchParams).map((s) => ({ ...s, maxConnections: 3421 })) } });
    });
    await page.route(`**/api/databases/${MOCK_DB_ID}/overview**`, (route) =>
      route.fulfill({ json: { ...overviewAt(MOCK_DB_ID, null), utilization: { percent: 1, connectionCount: 42, maxConnections: 3421 } } }));
    await page.reload();
    await expect(page.getByText(/Far below the limit of 3,421 for every database on this server/)).toBeVisible();
    await expect(page.getByText("Peak: 1% of the limit")).toBeVisible();
  });

  test("names the cause and the fix, and lets you choose another problem", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(home);
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    await page.getByRole("button", { name: "Copy the fix" }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("SELECT pg_terminate_backend(4101);");

    await page.getByRole("group", { name: "Problems" }).getByRole("button", { name: /report-job/ }).click();
    await expect(page.getByRole("heading", { name: "report-job left a transaction open" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "2 sessions wait for another" })).toBeVisible();
  });

  test("goes to a past moment and back", async ({ page }) => {
    await page.goto(home);
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    await page.goto(`${home}?at=${minutesAgo(120)}`);
    await expect(page.getByRole("heading", { name: "Nothing was wrong at this moment" })).toBeVisible();
    await expect(page.getByText(/wait for another/)).toHaveCount(0);

    // While it still lasted, the fix comes with a warning
    await page.goto(`${home}?at=${minutesAgo(15)}`);
    await expect(page.getByText(/^This is how it looked at \d\d:\d\d\. Go back to live and check before you run anything\./)).toBeVisible();
    await page.getByRole("button", { name: "Back to live" }).click();
    await expect(page.getByText(/^Live, /)).toBeVisible();
    await expect(page.getByText(/This is how it looked/)).toHaveCount(0);
  });

  test("doesn't show today's numbers for a moment without data", async ({ page }) => {
    await page.goto(`${home}?at=${minutesAgo(570)}`);
    await expect(page.getByRole("heading", { name: "No data at this moment" })).toBeVisible();
    await expect(page.getByText("of 100 connections")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Sessions" })).toHaveCount(0);
  });

  test("sessions can be filtered, searched and opened", async ({ page }) => {
    await page.goto(home);
    const table = page.getByRole("region", { name: "Sessions" });
    // The cause first, then who waits, then the other open transaction
    await expect(table.getByRole("rowheader")).toHaveText(["4101", "4102", "4103", "4104"]);
    await page.getByRole("button", { name: "All 12", exact: true }).click();
    await expect(table.getByRole("rowheader")).toHaveCount(12);
    await page.getByRole("searchbox", { name: /Search sessions/ }).fill("report-job");
    await expect(table.getByRole("rowheader")).toHaveText(["4104"]);
    await table.getByRole("button", { name: "4104" }).click();
    await expect(table.getByText("SELECT pg_terminate_backend(4104);")).toBeVisible();
  });

  test("the link in the Slack message opens the blocked sessions", async ({ page }) => {
    await page.goto(`${home}?filter=blocked`);
    await expect(page.getByRole("button", { name: "Locks 3" })).toHaveAttribute("aria-pressed", "true");
  });

  test("one failing part leaves the rest of the page", async ({ page }) => {
    await page.route("**/snapshots?*", (route) => route.fulfill({ status: 400, json: { error: "Broken" } }));
    await page.goto(home);
    await expect(page.getByRole("alert").filter({ hasText: "Couldn't load the history" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    await expect(page.getByRole("region", { name: "Sessions" })).toBeVisible();
  });

  test("fits a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ["/", home]) {
      await page.goto(path);
      await expect(page.getByText(/4101/).first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), path).toBeLessThanOrEqual(0);
    }
  });
});
