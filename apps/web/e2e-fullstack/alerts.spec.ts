import { expect, test } from "./helpers/stack";
import { API_URL } from "./env.mjs";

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
