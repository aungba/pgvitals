import { expect, postgres, test } from "./helpers/stack";
import { API_URL, TARGET_DB_URL } from "./env.mjs";

const SLOT = "e2e_idle_slot";

test("an alert from the slower checks stays open until the problem is gone", async ({ page, request, stack }) => {
  await stack.reset("pro");
  const id = await stack.addDatabase("alerts-db");
  const rule = await request.post(`${API_URL}/api/databases/${id}/alert-rules`, {
    data: { alertType: "replication_slot_stalled", thresholdValue: 1 },
  });
  expect(rule.status()).toBe(201);

  const alerts = () => stack.appDb`
    SELECT resolved_at IS NOT NULL AS resolved FROM alerts
    WHERE monitored_db_id = ${id} AND alert_type = 'replication_slot_stalled'`;

  await stack.targetDb`SELECT pg_create_physical_replication_slot(${SLOT})`;
  try {
    await expect.poll(alerts, { timeout: 20_000 }).toEqual([{ resolved: false }]);

    // Several 2s connection cycles and at least one more 5s check
    await page.waitForTimeout(8_000);
    expect(await alerts()).toEqual([{ resolved: false }]);
    await page.goto(`/databases/${id}/alerts`);
    await expect(page.getByText(SLOT).first()).toBeVisible();
  } finally {
    await stack.targetDb`SELECT pg_drop_replication_slot(${SLOT})`;
  }

  await expect.poll(alerts, { timeout: 20_000 }).toEqual([{ resolved: true }]);
});

test("CPU pressure can be turned on, and alerts while the server is busy", async ({ page, stack }) => {
  test.setTimeout(90_000);
  await stack.reset("pro");
  const id = await stack.addDatabase("busy-db");
  await page.goto(`/databases/${id}/alerts`);

  const card = (name: string) => page.locator(".alert-rule-card", { hasText: name });
  await expect(card("Monitoring Failure")).toContainText("Not active until you save it");
  await card("Monitoring Failure").getByRole("button", { name: "Save Rule" }).click();
  await expect(card("Monitoring Failure")).not.toContainText("Not active until you save it");

  const cpu = card("CPU Pressure");
  await cpu.getByRole("button", { name: "Save Rule" }).click();
  await expect(cpu.getByRole("alert")).toHaveText("Enter the number of CPU cores first");
  await cpu.getByLabel("CPU cores on this server").fill("1");
  await cpu.getByRole("button", { name: "Save Rule" }).click();
  await expect(cpu).not.toContainText("Not active until you save it");

  const alert = () => stack.appDb`
    SELECT resolved_at IS NOT NULL AS resolved FROM alerts
    WHERE monitored_db_id = ${id} AND alert_type = 'cpu_pressure'`;
  const busy = Array.from({ length: 2 }, () => postgres(TARGET_DB_URL, { max: 1 }));
  try {
    // execute(): postgres.js otherwise sends a query only once it is awaited
    const work = busy.map((c) =>
      c.unsafe("DO $$ BEGIN WHILE clock_timestamp() < now() + interval '25 seconds' LOOP END LOOP; END $$").execute(),
    );
    // Six checks, 2s apart
    await expect.poll(alert, { timeout: 25_000 }).toEqual([{ resolved: false }]);
    await page.reload();
    await expect(page.getByText(/queries at a time were using or waiting for 1 CPU cores/).first()).toBeVisible();
    await Promise.all(work);
    await expect.poll(alert, { timeout: 30_000 }).toEqual([{ resolved: true }]);
  } finally {
    await Promise.all(busy.map((c) => c.end()));
  }
});
