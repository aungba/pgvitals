import { expect, postgres, test } from "./helpers/stack";
import { TARGET_DB_URL } from "./env.mjs";

test.describe("Monitoring a real database", () => {
  test.beforeEach(async ({ stack }) => {
    await stack.reset("pro");
  });

  test("a query run on a newly added database shows up on its Queries page", async ({ page, stack }) => {
    await page.goto("/databases/new");
    await page.getByLabel("Database Name").fill("orders-db");
    await page.getByLabel("Connection String").fill(TARGET_DB_URL);
    await page.getByRole("button", { name: "Add Database" }).click();
    await expect(page.getByText("Database added successfully")).toBeVisible();

    // Back on the dashboard, with the new database listed
    await page.waitForURL("/");
    await expect(page.locator(".db-card", { hasText: "orders-db" })).toBeVisible();

    // The header lists it too
    await page.getByRole("button", { name: "Switch database, current: All databases" }).click();
    await expect(page.getByRole("banner").getByRole("link", { name: "orders-db" })).toBeVisible();

    const [{ id }] = await stack.listDatabases();
    await expect(async () => {
      // Again on each try: only what runs between two checks counts. The page lists the top 50
      // by time, including the collector's own queries, so take a while
      await stack.targetDb`SELECT sum(total) AS e2e_marker FROM e2e_orders, pg_sleep(0.2) WHERE customer_id = ${7}`;
      await page.goto(`/databases/${id}/queries`);
      await expect(page.locator("tr.alert-table-row", { hasText: "e2e_marker" }).first()).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
  });

  test("the overview shows the real connection count and limit", async ({ page, stack }) => {
    const clients = Array.from({ length: 6 }, () => postgres(TARGET_DB_URL, { max: 1 }));
    try {
      await Promise.all(clients.map((c) => c`SELECT 1`));
      const id = await stack.addDatabase("connections-db");
      await page.goto(`/databases/${id}`);

      // The gauge reads "<current> / <max>"; the test server allows 37
      const gauge = page.getByText(/^\d+ \/ 37$/);
      await expect
        .poll(async () => Number.parseInt((await gauge.textContent({ timeout: 1_000 }).catch(() => "")) ?? "", 10), {
          timeout: 30_000,
        })
        .toBeGreaterThanOrEqual(6);
    } finally {
      await Promise.all(clients.map((c) => c.end()));
    }
  });

  test("a query that gets longer when redacted doesn't stop collection", async ({ page, stack }) => {
    // Each "1" is stored as "$<n>", so this grows well past the 500-character column
    const client = postgres(TARGET_DB_URL, { max: 1, connection: { application_name: "e2e_long_query" } });
    try {
      await client.unsafe(`SELECT ${Array(240).fill("1").join(",")}`);
      const id = await stack.addDatabase("long-query-db");
      const storedQuery = async () =>
        (
          await stack.appDb`
            SELECT query_text FROM sessions_snapshot
            WHERE monitored_db_id = ${id} AND application_name = 'e2e_long_query' LIMIT 1`
        )[0]?.query_text ?? "";
      await expect.poll(storedQuery, { timeout: 15_000 }).toMatch(/^SELECT \$1,\$2,/);

      await page.goto(`/databases/${id}`);
      await expect(page.getByText("e2e_long_query").first()).toBeVisible();
    } finally {
      await client.end();
    }
  });

  test("deleting a database removes it and stops collection", async ({ page, stack }) => {
    const id = await stack.addDatabase("short-lived-db");
    const snapshotCount = async () =>
      Number((await stack.appDb`SELECT count(*) FROM snapshots WHERE monitored_db_id = ${id}`)[0].count);
    await expect.poll(snapshotCount, { timeout: 20_000 }).toBeGreaterThan(0);

    await page.goto(`/databases/${id}`);
    page.on("dialog", (dialog) => dialog.accept());
    await page.getByTitle("Delete database").click();

    await page.waitForURL("/");
    await expect(page.getByText("No databases monitored yet")).toBeVisible();
    expect(await stack.listDatabases()).toEqual([]);
    expect(await snapshotCount()).toBe(0);

    // Still nothing after two more 2s polling cycles
    await page.waitForTimeout(5_000);
    expect(await snapshotCount()).toBe(0);
  });
});
