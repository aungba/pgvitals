import { expect, postgres, test } from "./helpers/stack";
import { TARGET_DB_URL } from "./env.mjs";

test("a real outage: from Now to its cause, taken, noted, fixed and over", async ({ page, context, stack }) => {
  test.setTimeout(150_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await stack.reset("team");
  const id = await stack.addDatabase("incident-db");
  await stack.appDb`UPDATE alert_rules SET threshold_value = 1 WHERE monitored_db_id = ${id} AND alert_type = 'blocking_chain'`;
  await stack.targetDb.unsafe("DROP TABLE IF EXISTS e2e_stock; CREATE TABLE e2e_stock (id int PRIMARY KEY, v int); INSERT INTO e2e_stock VALUES (1, 0)");
  const connect = (name: string) => postgres(TARGET_DB_URL, { max: 1, connection: { application_name: name } });
  const holder = connect("checkout-e2e");
  const waiter = connect("worker-e2e");
  try {
    // Something normal to compare with
    await expect.poll(async () => (await stack.appDb`SELECT id FROM snapshots WHERE monitored_db_id = ${id}`).length, { timeout: 40_000 }).toBeGreaterThan(4);
    await holder.unsafe("BEGIN; UPDATE e2e_stock SET v = 1 WHERE id = 1");
    const waiting = waiter.unsafe("UPDATE e2e_stock SET v = 2 WHERE id = 1").execute();
    waiting.catch(() => {});

    await page.goto(`/databases/${id}`);
    await page.getByRole("link", { name: "Why it happens, and what changed first" }).click({ timeout: 40_000 });
    await expect(page.getByRole("heading", { name: "1 session waits for a lock", level: 2 })).toBeVisible();
    await expect(page.getByRole("list", { name: "Incidents" }).getByRole("button")).toHaveCount(1);
    await expect(page.getByText(/^checkout-e2e (leaves|left)/).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("slider", { name: "Moment to compare" })).toBeVisible();

    await page.getByRole("button", { name: "Take this incident" }).click();
    await expect(page.getByText(/is on it\. No more reminders/)).toBeVisible();
    await page.getByRole("textbox", { name: "Note for your team" }).fill("Ending the stuck session");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("list", { name: "Activity" })).toContainText("Ending the stuck session");
    await page.getByRole("button", { name: "Copy report" }).click();
    await expect(page.getByRole("button", { name: "Report copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/- Database: incident-db[\s\S]*checkout-e2e[\s\S]*Ending the stuck session/);

    await holder.unsafe("ROLLBACK");
    await waiting;
    // It is over after 5 quiet minutes. Instead of waiting, the last time it was seen moves back
    await expect(async () => {
      await stack.appDb`
        UPDATE incidents SET problems = (SELECT jsonb_object_agg(key, value || jsonb_build_object('lastSeen', to_char(now() AT TIME ZONE 'UTC' - interval '6 minutes', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) FROM jsonb_each(problems))
        WHERE monitored_db_id = ${id} AND ended_at IS NULL`;
      await expect.poll(async () => (await stack.appDb`SELECT id FROM incidents WHERE monitored_db_id = ${id} AND ended_at IS NOT NULL`).length, { timeout: 5_000 }).toBe(1);
    }).toPass({ timeout: 40_000 });
    await page.reload();
    await expect(page.getByText(/^Ended, was/)).toBeVisible();
    await expect(page.getByText("None open")).toBeVisible();
    await expect(page.getByRole("button", { name: "Take this incident" })).toHaveCount(0);
    // Nothing to end any more
    await expect(page.getByText(/pg_terminate_backend/)).toHaveCount(0);
  } finally {
    await holder.end();
    await waiter.end();
    await stack.targetDb.unsafe("DROP TABLE e2e_stock");
  }
});
