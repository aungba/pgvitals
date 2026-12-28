import { expect, postgres, test } from "./helpers/stack";
import { TARGET_DB_URL } from "./env.mjs";

test.describe("Monitoring a real database", () => {
  test.beforeEach(async ({ stack }) => {
    await stack.reset("pro");
  });

  test("a query run on a newly added database shows up on its Queries page", async ({ page, stack }) => {
    await page.goto("/databases/new");
    await page.getByLabel("Name").fill("orders-db");
    await page.getByLabel("Address").fill(TARGET_DB_URL);
    await page.getByRole("button", { name: "Test the connection" }).click();
    await page.getByRole("button", { name: "Add database" }).click();
    await expect(page.getByText("PG Vitals now watches orders-db.")).toBeVisible();

    // All databases has it
    await page.goto("/");
    await expect(page.getByRole("region", { name: "All databases" }).getByRole("link", { name: "orders-db" })).toBeVisible();

    // The header lists it too
    await page.getByRole("button", { name: "Switch database, current: All databases" }).click();
    await expect(page.getByRole("banner").getByRole("link", { name: "orders-db" })).toBeVisible();

    const [{ id }] = await stack.listDatabases();
    await expect(async () => {
      // Again on each try: only what runs between two checks counts. The page lists the top 50
      // by time, including the collector's own queries, so take a while
      await stack.targetDb`SELECT sum(total) AS e2e_marker FROM e2e_orders, pg_sleep(0.2) WHERE customer_id = ${7}`;
      await page.goto(`/databases/${id}/queries`);
      await expect(page.getByRole("region", { name: "Queries", exact: true }).getByRole("row", { name: /e2e_marker/ }).first()).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
  });

  test("the overview shows the real connection count and limit", async ({ page, stack }) => {
    const clients = Array.from({ length: 6 }, () => postgres(TARGET_DB_URL, { max: 1 }));
    try {
      await Promise.all(clients.map((c) => c`SELECT 1`));
      const id = await stack.addDatabase("connections-db");
      await page.goto(`/databases/${id}`);

      // The ring reads "<current> of 37 connections", which is what the test server allows
      const ring = page.getByRole("img", { name: /^\d+ of 37 connections/ });
      await expect
        .poll(async () => Number.parseInt((await ring.getAttribute("aria-label", { timeout: 1_000 }).catch(() => "")) ?? "", 10), {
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
      await page.getByRole("button", { name: /^All \d+$/ }).click();
      await expect(page.getByRole("region", { name: "Sessions" }).getByText("e2e_long_query").first()).toBeVisible();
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
    await page.getByRole("button", { name: "Database options" }).click();
    await page.getByRole("button", { name: "Delete database" }).click();

    await page.waitForURL("/");
    await expect(page.getByText("No databases yet")).toBeVisible();
    expect(await stack.listDatabases()).toEqual([]);
    expect(await snapshotCount()).toBe(0);

    // Still nothing after two more 2s polling cycles
    await page.waitForTimeout(5_000);
    expect(await snapshotCount()).toBe(0);
  });

  test("a really blocked session shows what blocks it and how to end that", async ({ page, stack }) => {
    // It counts as a problem after 30 seconds
    test.setTimeout(120_000);
    const connect = (name: string) => postgres(TARGET_DB_URL, { max: 1, connection: { application_name: name } });
    const [holder, waiter] = [connect("e2e_holder"), connect("e2e_waiter")];
    await stack.targetDb`CREATE TABLE IF NOT EXISTS e2e_lock (id int PRIMARY KEY, n int)`;
    await stack.targetDb`INSERT INTO e2e_lock VALUES (1, 0) ON CONFLICT DO NOTHING`;
    let blocked: Promise<unknown> | undefined;
    try {
      const [{ pid }] = await holder`SELECT pg_backend_pid() AS pid`;
      await holder.unsafe("BEGIN");
      await holder.unsafe("UPDATE e2e_lock SET n = 1 WHERE id = 1");
      blocked = waiter.unsafe("UPDATE e2e_lock SET n = 2 WHERE id = 1").execute().catch(() => {});
      const id = await stack.addDatabase("locked-db");

      await page.goto(`/databases/${id}?filter=blocked`);
      await expect(page.getByRole("heading", { name: "A short wait, not a problem yet" })).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole("heading", { name: `Session ${pid} is blocking 1 other` })).toBeVisible({ timeout: 60_000 });
      await expect(page.getByText(`SELECT pg_terminate_backend(${pid});`)).toBeVisible();
      await expect(page.getByRole("heading", { name: "1 session waits for another" })).toBeVisible();
      const row = (name: string) => page.getByRole("region", { name: "Sessions" }).getByRole("row", { name: new RegExp(name) });
      await expect(row("e2e_holder")).toContainText("Blocks 1");
      await expect(row("e2e_waiter")).toContainText(`Waits for ${pid}`);

      // Once it is over, the page says so by itself
      await holder.unsafe("ROLLBACK");
      await blocked;
      await expect(page.getByRole("heading", { name: /wait.* for another/ })).toHaveCount(0, { timeout: 40_000 });
    } finally {
      await holder.end();
      await blocked;
      await waiter.end();
      await stack.targetDb`DROP TABLE e2e_lock`;
    }
  });

  test("many rollbacks show on Now, and lead to Server events", async ({ page, stack }) => {
    const id = await stack.addDatabase("rollbacks-db");
    await expect(async () => {
      // Again on each try: only what happens between two checks counts
      // They read a table, because PostgreSQL doesn't report the rollbacks of a session that never did
      await stack.targetDb.unsafe("DO $$ BEGIN FOR i IN 1..400 LOOP PERFORM 1 FROM pg_database; ROLLBACK; END LOOP; END $$");
      await page.goto(`/databases/${id}`);
      await expect(page.getByText(/Worth a look: \d+% of transactions were rolled back/)).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 45_000 });
    await page.getByRole("link", { name: /of transactions were rolled back/ }).click();
    const row = page.getByRole("region", { name: "Events", exact: true }).getByRole("row", { name: /% of transactions rolled back/ }).first();
    await expect(row).toContainText("Warning", { timeout: 30_000 });
    // Not a problem, so no incident
    await page.goto(`/databases/${id}/incidents`);
    await expect(page.getByText(/rolled back/)).toHaveCount(0);
  });
});
