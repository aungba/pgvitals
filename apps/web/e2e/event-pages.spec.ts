import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks, MOCK_DB_ID } from "./helpers/mock-api";
import { alertSettings } from "./helpers/sample-data";

const home = `/databases/${MOCK_DB_ID}`;
const table = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
/** Answers one address differently. The last route added wins. */
const answer = (page: Page, end: string, body: unknown, status = 200) =>
  page.route((url) => url.pathname === `/api/databases/${MOCK_DB_ID}${end}`, (route) => route.fulfill({ status, json: body }));

test.beforeEach(({ page }) => setupApiMocks(page));

test.describe("Alerts", () => {
  const rows = (page: Page) => table(page, "Alerts").getByRole("rowheader");

  test("shows open alerts first, and the rest page by page", async ({ page }) => {
    await page.goto(`${home}/alerts?range=30d`);
    await expect(rows(page)).toHaveCount(23);
    await expect(table(page, "Alerts").getByRole("row").nth(1)).toContainText("Open 20 min");
    await expect(page.getByText("23 of 63")).toBeVisible();
    await page.getByRole("button", { name: "Show more" }).click();
    await expect(rows(page)).toHaveCount(43);
    await page.getByRole("button", { name: "Show more" }).click();
    await expect(rows(page)).toHaveCount(63);
    await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0);

    await page.getByRole("button", { name: "Open 3" }).click();
    await expect(rows(page)).toHaveCount(3);
    await page.reload();
    await expect(rows(page)).toHaveCount(3);
  });

  test("opens an alert, and the address opens it again", async ({ page }) => {
    await page.goto(`${home}/alerts?status=resolved`);
    // Closed 6 minutes after it fired, but only one check saw it
    await expect(table(page, "Alerts").getByRole("row").nth(1)).toContainText("One check");
    await expect(table(page, "Alerts").getByRole("row").nth(2)).toContainText("4 min");
    await rows(page).first().getByRole("button").click();
    const cause = page.getByText("Connection count jumped by 88%.");
    await expect(cause).toBeVisible();
    await expect(page.getByRole("link", { name: "Open this moment" })).toHaveAttribute("href", /\?at=/);
    await page.getByText("What was measured").click();
    await expect(page.getByText("Increase percent")).toBeVisible();
    await page.reload();
    await expect(cause).toBeVisible();
    await page.getByRole("button", { name: "Close" }).click();
    await expect(page).not.toHaveURL(/alert=/);
  });

  test("a link in a message opens an alert that isn't in the list", async ({ page }) => {
    await answer(page, "/alerts/old", {
      alert: { id: "old", alertType: "deadlock_x", severity: "warning", rootCauseHint: "Long ago.", details: {}, firedAt: "2026-01-01T00:00:00Z", resolvedAt: "2026-01-01T01:00:00Z", feedback: null },
    });
    await page.goto(`${home}/alerts?alert=old`);
    await expect(page.getByText("Long ago.")).toBeVisible();
    await answer(page, "/alerts/gone", { error: "Alert not found" }, 404);
    await page.goto(`${home}/alerts?alert=gone`);
    await expect(page.getByText("Couldn't load this alert. Alert not found")).toBeVisible();
  });

  test("saves all changed rules together, and refuses an empty number", async ({ page }) => {
    const saved: unknown[] = [];
    await page.route(`**${home.replace("/databases", "/api/databases")}/alert-rules`, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      saved.push(route.request().postDataJSON());
      await route.fulfill({ status: 201, json: {} });
    });
    await page.goto(`${home}/alerts`);
    await page.getByLabel("Lock Queue: at least").fill("");
    await page.getByRole("switch", { name: "Connection Exhaustion alert" }).click();
    await expect(page.getByText("2 unsaved changes")).toBeVisible();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Enter a whole number of 2 or more")).toBeVisible();
    expect(saved).toEqual([]);

    await page.getByLabel("Lock Queue: at least").fill("9");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText(/unsaved change/)).toHaveCount(0);
    expect(saved).toEqual([
      { alertType: "lock_queue_storm", enabled: true, thresholdValue: 9, cooldownMinutes: 15 },
      { alertType: "connection_exhaustion", enabled: true, thresholdValue: 80, cooldownMinutes: 15 },
    ]);
  });

  test("a saved address stays on the server and is kept", async ({ page }) => {
    const sent: any[] = [];
    await page.route("**/alert-channels", async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: {} });
    });
    await page.goto(`${home}/alerts`);
    await page.getByRole("button", { name: "Edit Slack" }).click();
    await expect(page.getByLabel("Webhook URL")).toHaveValue("");
    await expect(page.getByLabel("Webhook URL")).toHaveAttribute("placeholder", "Saved. Leave empty to keep it");
    await page.getByRole("switch", { name: "Send alerts to Slack" }).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("button", { name: "Edit Slack" })).toBeVisible();
    expect(sent).toEqual([{ channels: { slack: { enabled: false } } }]);
  });

  test("says why a test failed", async ({ page }) => {
    await answer(page, "/alert-rules/test", { error: "Slack answered 404" }, 502);
    await page.goto(`${home}/alerts`);
    await page.getByRole("button", { name: "Edit Slack" }).click();
    await page.getByRole("button", { name: "Send a test" }).click();
    await expect(page.getByText("The test failed. Slack answered 404")).toBeVisible();
  });

  test("members can look but not change, and a plan without alerts says so", async ({ page }) => {
    await answer(page, "/alert-rules", { ...alertSettings(), access: "view" });
    await page.goto(`${home}/alerts`);
    await expect(page.getByText("Owners and admins can change these")).toBeVisible();
    await expect(page.getByRole("switch", { name: "Lock Queue alert" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Edit Slack" })).toHaveCount(0);

    await answer(page, "/alert-rules", { ...alertSettings(), rules: [], channels: {}, access: "plan" });
    await page.reload();
    await expect(page.getByText("Your plan has no alerts.")).toBeVisible();
    await expect(page.getByRole("link", { name: "See the plans" })).toHaveAttribute("href", "/settings/billing");
  });
});

test.describe("Server events", () => {
  test("says which bars are spread over a pause of the checks", async ({ page }) => {
    await page.goto(`${home}/logs`);
    await expect(page.getByText(/^Pale bars: PG Vitals didn't check then/)).toBeVisible();
    await page.getByRole("button", { name: "Rollbacks", exact: true }).click();
    await expect(page.locator('.recharts-bar-rectangle [fill-opacity="0.4"]')).toHaveCount(1);
  });

  test("shows counts, and joins checks in a row into one event", async ({ page }) => {
    await page.goto(`${home}/logs`);
    const rows = table(page, "Events").getByRole("rowheader");
    await expect(rows).toHaveText(["4 sessions waited for locks", "1 deadlock", "15% of transactions rolled back"]);
    await rows.first().getByRole("button").click();
    await expect(page.getByText("UPDATE orders SET status = $1")).toBeVisible();
    await expect(page.getByText(/noticed in 3 checks/)).toBeVisible();
    await page.getByRole("combobox", { name: /^Show/ }).selectOption("deadlock");
    await expect(rows).toHaveText(["1 deadlock"]);
    await expect(page).toHaveURL(/filter=deadlock/);
  });

  test("the link from Now shows only deadlocks", async ({ page }) => {
    await page.goto(`${home}/logs?filter=deadlock`);
    await expect(table(page, "Events").getByRole("rowheader")).toHaveText(["1 deadlock"]);
  });
});

test.describe("Schema changes", () => {
  test("shows what a column was before, by day", async ({ page }) => {
    await page.goto(`${home}/schema`);
    const rows = table(page, "Schema changes").getByRole("row");
    await expect(rows.filter({ hasText: "orders.total" })).toContainText("integer → bigint");
    // The head, two days and three changes
    await expect(rows).toHaveCount(6);
    await page.getByRole("searchbox", { name: "Search schema changes" }).fill("customer");
    await expect(rows).toHaveCount(3);
    await page.getByRole("searchbox", { name: "Search schema changes" }).fill("");
    await page.getByLabel("Which changes").selectOption({ label: "Table created (1)" });
    await expect(rows).toHaveCount(3);
    await expect(page).toHaveURL(/type=create_table/);
  });
});

test("says so when nothing happened", async ({ page }) => {
  await answer(page, "/alerts", { alerts: [], total: 0 });
  await page.goto(`${home}/alerts`);
  await expect(page.getByText("No alert fired in this period.")).toBeVisible();

  await answer(page, "/log-insights", { insights: [], complete: true });
  await answer(page, "/error-stats", { points: [], totals: null, checkedAt: null });
  await page.goto(`${home}/logs`);
  await expect(page.getByText("Waiting for the first check, about 5 minutes.")).toBeVisible();

  await answer(page, "/schema-events", { events: [], total: 0, checkedAt: null });
  await page.goto(`${home}/schema`);
  await expect(page.getByText(/^Waiting for the first comparison/)).toBeVisible();
});

test("a failed request never looks like all is well", async ({ page }) => {
  for (const end of ["/alerts", "/alert-rules", "/log-insights", "/error-stats", "/schema-events"]) await answer(page, end, { error: "Broken" }, 500);
  await page.goto(`${home}/alerts`);
  await expect(page.getByText("Couldn't load the alerts. Broken")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Couldn't load the alert settings. Broken")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("No alert fired")).toHaveCount(0);
  // Nothing to save over what couldn't be read
  await expect(page.getByRole("button", { name: /Set up|Edit/ })).toHaveCount(0);

  await page.goto(`${home}/logs`);
  await expect(page.getByText("Couldn't load the counts. Broken")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Couldn't load the events. Broken")).toBeVisible({ timeout: 15_000 });
  await page.goto(`${home}/schema`);
  await expect(page.getByText("Couldn't load the schema changes. Broken")).toBeVisible({ timeout: 15_000 });
});

test("nothing scrolls the page sideways on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [path, name] of [["alerts?alert=p1", "Alerts"], ["logs?event=e1", "Events"], ["schema", "Schema changes"]]) {
    await page.goto(`${home}/${path}`);
    await expect(table(page, name).getByRole("rowheader").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(0);
  }
});
