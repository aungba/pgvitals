import { expect, test } from "./helpers/stack";
import { PGBOUNCER_URL, TARGET_DB_URL } from "./env.mjs";

test.describe("Health and Pooler", () => {
  test.beforeEach(async ({ stack }) => {
    await stack.reset("pro");
  });

  test("a table full of dead rows and a slot without a reader need attention", async ({ page, stack }) => {
    await stack.targetDb.unsafe(`
      DROP TABLE IF EXISTS e2e_dirty;
      CREATE TABLE e2e_dirty (id int) WITH (autovacuum_enabled = false);
      INSERT INTO e2e_dirty SELECT generate_series(1, 30000);
      DELETE FROM e2e_dirty WHERE id <= 20000;
      SELECT pg_create_physical_replication_slot('e2e_slot', true)`);
    try {
      const id = await stack.addDatabase("health-db");
      const attention = page.getByRole("list", { name: "What needs attention" });
      await expect(async () => {
        await page.goto(`/databases/${id}/health`);
        await expect(attention.getByText("e2e_dirty needs a vacuum")).toBeVisible({ timeout: 2_000 });
        await expect(attention.getByText("Nothing reads from the slot e2e_slot")).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 40_000 });
      await expect(page.getByRole("region", { name: "Tables waiting for autovacuum" })).toContainText("Autovacuum off");

      // Doing what the page says makes it go away
      await attention.getByRole("link", { name: "Open e2e_dirty" }).click();
      const sql = page.getByText('VACUUM (ANALYZE) "public"."e2e_dirty";');
      await expect(sql).toBeVisible();
      await stack.targetDb.unsafe((await sql.textContent())!);
      await stack.targetDb`SELECT pg_drop_replication_slot('e2e_slot')`;
      await expect(async () => {
        await page.goto(`/databases/${id}/health?tab=replication`);
        await expect(page.getByText("This server has no replication slots.")).toBeVisible({ timeout: 2_000 });
        await expect(page.getByText("e2e_dirty needs a vacuum")).toHaveCount(0);
      }).toPass({ timeout: 40_000 });
    } finally {
      await stack.targetDb.unsafe("DROP TABLE e2e_dirty; SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots WHERE slot_name = 'e2e_slot'");
    }
  });

  test("a real PgBouncer can be set up and removed", async ({ page, stack }) => {
    const id = await stack.addDatabase("pooler-db");
    await page.goto(`/databases/${id}/pooler`);
    const address = page.getByLabel("Address of its admin console");
    await address.fill(TARGET_DB_URL);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/must end in \/pgbouncer/)).toBeVisible();

    await address.fill(PGBOUNCER_URL);
    await page.getByRole("button", { name: "Test" }).click();
    await expect(page.getByText(/^It works/)).toBeVisible();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/^PgBouncer was read/)).toBeVisible();
    expect(await page.content()).not.toContain("e2e:e2e");

    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Remove" }).click();
    await expect(address).toHaveValue("");
  });
});
