import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks, MOCK_DB_ID } from "./helpers/mock-api";
import { queriesBetween } from "./helpers/sample-data";

const address = `/databases/${MOCK_DB_ID}/queries`;
const table = (page: Page) => page.getByRole("region", { name: "Queries", exact: true });
const ORDERS = 123456789;

test.describe("Queries", () => {
  test.beforeEach(({ page }) => setupApiMocks(page));

  test("shows what got slower, and opens it", async ({ page }) => {
    await page.goto(address);
    await expect(table(page).getByRole("row", { name: /FROM orders/ })).toContainText(/Slower\s*3\.0 ms → 30\.0 ms/);
    await page.getByRole("button", { name: /3\.0 ms → 30\.0 ms.*FROM orders/ }).first().click();
    await expect(page).toHaveURL(new RegExp(`query=${ORDERS}`));
    await expect(page.getByRole("heading", { name: "Query", exact: true })).toBeVisible();
    // Its text alone is no reason to suggest an index
    await expect(page.getByRole("heading", { name: /^Table/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy the index" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Indexes of orders" })).toHaveAttribute("href", `/databases/${MOCK_DB_ID}/indexes?search=orders`);

    // The address opens it again, and closing it takes it out
    await page.reload();
    await expect(page.getByRole("link", { name: "Indexes of orders" })).toBeVisible();
    await page.getByRole("button", { name: "Close" }).click();
    await expect(page).not.toHaveURL(/query=/);
    await expect(page.getByRole("link", { name: "Indexes of orders" })).toHaveCount(0);
  });

  test("a shared query that isn't in the list opens too", async ({ page }) => {
    await page.goto(`${address}?range=1h&query=555`);
    await expect(page.getByText(/^This query isn't in the list for this period/)).toBeVisible();
    await expect(page.getByRole("button", { name: "1h", exact: true })).toHaveAttribute("aria-pressed", "true");
  });

  test("can be searched, filtered and sorted", async ({ page }) => {
    await page.goto(address);
    const rows = table(page).getByRole("rowheader");
    await expect(rows).toHaveText([/orders/, /users/]);
    await page.getByLabel("Sort by").selectOption({ label: "Rows per call" });
    await expect(table(page).getByRole("columnheader", { name: "Rows/call" })).toHaveAttribute("aria-sort", "descending");
    await table(page).getByRole("button", { name: "Database time" }).click();
    await table(page).getByRole("button", { name: "Database time" }).click();
    await expect(rows).toHaveText([/users/, /orders/]);
    await page.getByRole("searchbox", { name: /Search queries/ }).fill("users");
    await expect(rows).toHaveText([/users/]);
    await page.getByLabel("Which queries").selectOption({ label: "Writes" });
    await expect(page.getByText("No query matches your search and filter.")).toBeVisible();
  });

  test("tells similar statements apart, and draws a trend only from enough points", async ({ page }) => {
    await page.route(/\/queries\?/, (route) => {
      const list = queriesBetween(MOCK_DB_ID, new URL(route.request().url()).searchParams);
      const insert = { ...list.queries[0], queryText: "INSERT INTO logs (a, b) VALUES ($1, $2), ($3, $4)", calls: 10, change: null };
      return route.fulfill({
        json: {
          ...list,
          queries: [
            // Runs in every second check only
            { ...insert, queryid: 1111111111, rowsReturned: 1280, pctOfTotalTime: 20, meanTimeMs: 0.977, trend: [1, null, 2, null, 1, null, 2, null, 1, null, 2, null] },
            { ...insert, queryid: 2222222222, rowsReturned: 960, pctOfTotalTime: 10, meanTimeMs: 19060, trend: [1, 2] },
          ],
        },
      });
    });
    await page.goto(address);
    const rows = table(page).locator("tbody tr");
    await expect(rows.nth(0)).toContainText("INSERT INTO logs (…) VALUES (…) 128 rows per call");
    await expect(rows.nth(1)).toContainText("INSERT INTO logs (…) VALUES (…) 96 rows per call");
    await expect(rows.nth(0)).toContainText("0.98 ms");
    await expect(rows.nth(1)).toContainText("19.06 s");
    await expect(rows.nth(0).locator("svg path")).toHaveAttribute("d", /^M[^M]*(L[^M]*){5}$/);
    await expect(rows.nth(1).locator("svg")).toHaveCount(0);
    // The bars compare with the heaviest query
    const [first, second] = await Promise.all([0, 1].map((i) => rows.nth(i).locator("td b").evaluate((b) => b.getBoundingClientRect().width)));
    expect(first / second).toBeCloseTo(2, 1);
  });

  test("says why EXPLAIN failed, and shows a plan when it works", async ({ page }) => {
    let fail = true;
    await page.route(`**/queries/${ORDERS}/explain`, (route) =>
      fail
        ? route.fulfill({ status: 500, json: { error: "permission denied for table orders" } })
        : route.fulfill({
            json: {
              explain: {
                id: "e1", queryid: ORDERS, queryText: "", planJson: null, planText: "Seq Scan on orders", capturedAt: new Date().toISOString(),
                warnings: [{ type: "seq_scan", message: "Reads the whole table", nodeType: "Seq Scan", details: {} }],
              },
            },
          })
    );
    await page.goto(`${address}?query=${ORDERS}`);
    await page.getByRole("button", { name: "Run EXPLAIN" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "permission denied for table orders" })).toBeVisible();
    fail = false;
    await page.getByRole("button", { name: "Run EXPLAIN" }).click();
    await expect(page.getByText("Seq Scan on orders")).toBeVisible();
    await expect(page.getByText("Reads the whole table")).toBeVisible();
    await expect(page.getByText(/permission denied/)).toHaveCount(0);
  });

  test("a suggestion shows its index, tests it and can be dismissed", async ({ page }) => {
    const ddl = "CREATE INDEX CONCURRENTLY idx_users_status ON users (status);";
    await page.route("**/query-suggestions?*", (route) =>
      route.fulfill({
        json: {
          suggestions: [{
            id: "s1", monitoredDbId: MOCK_DB_ID, queryid: 987654321, suggestionType: "missing_index", title: "Reads 13.2 MB of users to find one row",
            description: "No index starts with status. One might help.", severity: "info", metadata: { recommendedIndexDdl: ddl, pctOfTotalTime: 3.12 }, detectedAt: "", dismissed: false,
          }],
        },
      })
    );
    await page.route("**/query-suggestions/s1/dismiss", (route) => route.fulfill({ json: { success: true } }));
    let tested: { indexDdl: string; testQuery: string } | undefined;
    await page.route("**/indexes/simulate", (route) => {
      tested = route.request().postDataJSON();
      return route.fulfill({
        json: { indexDdl: ddl, tableName: "users", testQuery: "", costBefore: 1000, costAfter: 50, costReductionPct: 95, planBefore: "", planAfter: "" },
      });
    });
    await page.goto(address);
    const suggestions = page.locator("section", { has: page.getByRole("heading", { name: "1 suggestion" }) }).last();
    await expect(suggestions).toContainText("Tip");
    await expect(suggestions).toContainText("This query took 3.1% of the database time.");
    await expect(suggestions).not.toContainText(/save|Critical/);
    await page.getByRole("button", { name: "Show the index" }).click();
    await page.getByRole("button", { name: "Test this index" }).click();
    await expect(page.getByRole("heading", { name: /^Index to test/ })).toBeVisible();
    await expect(page.getByLabel(/Compares the plan with and without/)).toHaveValue(ddl);
    await page.getByRole("button", { name: "Run the test" }).click();
    await expect(page.getByText("95.0% cheaper")).toBeVisible();
    expect(tested).toMatchObject({ indexDdl: ddl, testQuery: expect.stringContaining("FROM users") });
    await page.getByRole("button", { name: "Dismiss" }).click();
    await expect(page.getByRole("heading", { name: "1 suggestion" })).toHaveCount(0);
  });

  test("explains how to turn on pg_stat_statements", async ({ page }) => {
    await page.route("**/query-stats/status", (route) => route.fulfill({ json: { available: false } }));
    await page.goto(address);
    await expect(page.getByText("CREATE EXTENSION IF NOT EXISTS pg_stat_statements;")).toBeVisible();
  });

  test("fits a phone, and scrolls to the opened query", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto(address);
    await table(page).getByRole("button", { name: /FROM users/ }).click();
    await expect(page.getByRole("heading", { name: "Query", exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
});
