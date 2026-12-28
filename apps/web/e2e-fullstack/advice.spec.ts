import { expect, postgres, test } from "./helpers/stack";
import { TARGET_DB_URL } from "./env.mjs";

test.describe("Plans, Hints, Indexes and Config", () => {
  test.beforeEach(async ({ stack }) => {
    await stack.reset("pro");
  });

  test("indexes: doing what the advice says makes it go away", async ({ page, stack }) => {
    await stack.targetDb.unsafe(`
      DROP TABLE IF EXISTS e2e_idx;
      CREATE TABLE e2e_idx (a int, b int);
      CREATE INDEX e2e_idx_a ON e2e_idx (a);
      CREATE INDEX e2e_idx_a_b ON e2e_idx (a, b)`);
    try {
      const id = await stack.addDatabase("index-db");
      await page.goto(`/databases/${id}/indexes`);
      const check = page.getByRole("button", { name: "Check now" });
      const row = page.getByRole("rowheader").filter({ hasText: /e2e_idx_a(?!_b)/ });
      await expect(async () => {
        await check.click();
        await expect(row).toBeVisible({ timeout: 3_000 });
      }).toPass({ timeout: 30_000 });
      await row.click();
      const sql = page.getByText('DROP INDEX CONCURRENTLY "public"."e2e_idx_a";').first();
      await expect(sql).toBeVisible();
      await stack.targetDb.unsafe((await sql.textContent())!);
      await page.goto(`/databases/${id}/indexes`);
      await expect(async () => {
        await check.click();
        await expect(row).toHaveCount(0, { timeout: 3_000 });
      }).toPass({ timeout: 30_000 });
    } finally {
      await stack.targetDb.unsafe("DROP TABLE e2e_idx");
    }
  });

  test("plans: a plan saved now is shown, and a refused one says why", async ({ page, stack }) => {
    await stack.targetDb.unsafe(`
      DROP TABLE IF EXISTS e2e_plan;
      CREATE TABLE e2e_plan (id int PRIMARY KEY, customer int);
      INSERT INTO e2e_plan SELECT i, i % 50 FROM generate_series(1, 5000) i; ANALYZE e2e_plan`);
    try {
      const id = await stack.addDatabase("plan-db");
      const query = page.getByRole("list", { name: "Queries", exact: true }).getByText(/count\(\*\) FROM e2e_plan WHERE/i).first();
      await expect(async () => {
        // Again on each try: only what runs between two checks counts
        for (let i = 0; i < 20; i++) await stack.targetDb`SELECT count(*) FROM e2e_plan WHERE customer = ${i}`;
        await page.goto(`/databases/${id}/plans`);
        await expect(query).toBeVisible({ timeout: 3_000 });
      }).toPass({ timeout: 60_000 });
      await query.click();
      await page.getByRole("button", { name: "Save a plan now" }).click();
      await expect(page.getByRole("button", { name: /^Seq Scan/ })).toBeVisible();

      await stack.targetDb`DROP TABLE e2e_plan`;
      await page.getByRole("button", { name: "Save a plan now" }).click();
      await expect(page.getByRole("alert").filter({ hasText: 'relation "e2e_plan" does not exist' })).toBeVisible();
    } finally {
      await stack.targetDb.unsafe("DROP TABLE IF EXISTS e2e_plan");
    }
  });

  test("hints: a problem that goes on for several checks is one row", async ({ page, stack }) => {
    const id = await stack.addDatabase("hint-db");
    await stack.targetDb.unsafe("DROP TABLE IF EXISTS e2e_hint; CREATE TABLE e2e_hint (id int PRIMARY KEY, v int); INSERT INTO e2e_hint VALUES (1, 0)");
    const holder = postgres(TARGET_DB_URL, { max: 1 });
    const waiter = postgres(TARGET_DB_URL, { max: 1 });
    try {
      await stack.appDb`UPDATE alert_rules SET threshold_value = 1 WHERE monitored_db_id = ${id} AND alert_type = 'blocking_chain'`;
      await holder.unsafe("BEGIN; UPDATE e2e_hint SET v = 1 WHERE id = 1");
      const waiting = waiter.unsafe("UPDATE e2e_hint SET v = 2 WHERE id = 1").execute();
      waiting.catch(() => {});
      await expect.poll(async () => (await stack.appDb`SELECT id FROM root_cause_hints WHERE monitored_db_id = ${id} AND rule_type = 'blocking_chain_long'`).length, { timeout: 60_000 }).toBeGreaterThan(2);
      await page.goto(`/databases/${id}/hints`);
      await expect(page.getByRole("rowheader").filter({ hasText: /waits for session/ })).toHaveCount(1);
      await holder.unsafe("ROLLBACK");
      await waiting;
    } finally {
      await holder.end();
      await waiter.end();
      await stack.targetDb.unsafe("DROP TABLE e2e_hint");
    }
  });

  test("config: the real settings are shown, and advice comes after the server's size", async ({ page, stack }) => {
    const id = await stack.addDatabase("config-db");
    const [{ setting }] = await stack.targetDb`SELECT setting FROM pg_settings WHERE name = 'max_connections'`;
    await page.goto(`/databases/${id}/config`);
    const buffers = page.getByRole("rowheader").filter({ hasText: "shared_buffers" });
    await expect(buffers).toBeVisible();
    await expect(page.getByLabel("Most connections")).toHaveValue(String(setting));
    await expect(page.getByText(/ALTER SYSTEM/)).toHaveCount(0);
    await page.getByLabel("Memory in GB").fill("16");
    await page.getByLabel("CPU cores").fill("4");
    await page.getByRole("button", { name: "Get advice" }).click();
    await expect(page.getByRole("row").filter({ hasText: "shared_buffers" }).first()).toContainText("4GB");
    await page.reload();
    await expect(page.getByRole("row").filter({ hasText: "shared_buffers" }).first()).toContainText("4GB");
  });
});
