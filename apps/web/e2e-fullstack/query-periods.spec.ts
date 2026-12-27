import type { Page } from "@playwright/test";
import { expect, test } from "./helpers/stack";

const rows = (page: Page) => page.getByRole("region", { name: "Queries", exact: true }).getByRole("rowheader");
const slowed = (page: Page) => page.getByRole("region", { name: "Queries", exact: true }).getByRole("row", { name: /e2e_slowed/ });

test.describe("Queries in a period", () => {
  let id: string;

  test.beforeEach(async ({ stack }) => {
    await stack.reset("pro");
    id = await stack.addDatabase("periods-db");
    // One query, 10 ms an hour ago and 400 ms now. Its all-time average doesn't show it.
    await stack.appDb`
      INSERT INTO query_stats (monitored_db_id, captured_at, queryid, query_text, calls, total_time_ms, mean_time_ms,
        max_time_ms, min_time_ms, rows_returned, period_started_at, period_calls, period_time_ms, period_rows,
        period_blks_hit, period_blks_read, period_temp_blks_written)
      SELECT ${id}, now() - ago * interval '1 minute', 42, 'SELECT e2e_slowed', 1000000, 10000000, 10, 900, 1, 1,
        now() - (ago + 5) * interval '1 minute', 200, 200 * mean, 200, 1, 0, 0
      FROM (VALUES (70, 10), (10, 400)) AS checks (ago, mean)`;
  });

  test("a slowdown shows both times, and the period stays after a reload", async ({ page }) => {
    await page.goto(`/databases/${id}/queries`);
    await page.getByRole("button", { name: "1h", exact: true }).click();
    const row = slowed(page);
    await expect(row).toContainText(/10\.0 ms\s*→\s*400 ms/);
    await expect(row).toContainText("Slower");
    await page.getByLabel("Sort by").selectOption({ label: "Added time" });
    await expect(rows(page).first()).toContainText("e2e_slowed");

    await page.reload();
    await expect(page.getByRole("button", { name: "1h", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(row).toContainText(/10\.0 ms\s*→\s*400 ms/);

    await page.getByLabel("Compare with").selectOption("week");
    await expect(page.getByText(/Nothing to compare with/)).toBeVisible();
    await expect(row).not.toContainText("Slower");

    await page.getByRole("button", { name: "Since reset" }).click();
    await expect(page.getByText("since the last reset").first()).toBeVisible();
  });

  test("a chosen period shows only what ran in it", async ({ page }) => {
    await page.goto(`/databases/${id}/queries?range=1h`);
    await page.getByRole("button", { name: "Custom" }).click();
    const local = (minutesAgo: number) =>
      page.evaluate((m) => {
        const d = new Date(Date.now() - m * 60_000);
        return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
      }, minutesAgo);
    await page.getByLabel("From").fill(await local(90));
    await page.getByLabel("To", { exact: true }).fill(await local(50));
    await page.getByRole("button", { name: "Apply" }).click();
    const row = slowed(page);
    await expect(row).toContainText("10.0 ms");
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByText(/^Data for 5 minutes of 40 minutes/)).toBeVisible();
  });

  test("an alert links to the queries around it", async ({ page, stack }) => {
    await stack.appDb`
      INSERT INTO alerts (monitored_db_id, alert_type, severity, fingerprint, fired_at, resolved_at)
      VALUES (${id}, 'connection_spike', 'warning', 'e2e', now() - interval '20 minutes', now())`;
    await page.goto(`/databases/${id}/alerts`);
    await page.getByRole("region", { name: "Alerts", exact: true }).getByRole("rowheader").getByRole("button").click();
    await page.getByRole("link", { name: "Queries at this time" }).click();
    await page.waitForURL(/\/queries\?from=/);
    const row = slowed(page);
    await expect(row).toContainText("400 ms");
    await expect(row).toContainText("Slower");
  });
});
