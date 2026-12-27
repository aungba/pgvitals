import type { Page } from "@playwright/test";
import { expect, postgres, test } from "./helpers/stack";
import { API_URL, TARGET_DB_URL } from "./env.mjs";

const SLOT = "e2e_idle_slot";
const on = (page: Page) => page.getByRole("switch", { name: / alert$/, checked: true });
const save = (page: Page) => page.getByRole("button", { name: "Save changes" });

test("a new database has its recommended alerts on, and channels survive saving a rule", async ({ page, stack }) => {
  await stack.reset("pro");
  const id = await stack.addDatabase("defaults-db");
  await page.goto(`/databases/${id}/alerts`);

  await expect(page.getByText("Alerts only show here.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn on recommended alerts" })).toHaveCount(0);
  await expect(on(page)).toHaveCount(9);
  for (const name of ["CPU Pressure", "Connection Spike", "Stalled Replication Slot"]) {
    await expect(page.getByRole("switch", { name: `${name} alert` })).not.toBeChecked();
  }

  await page.getByRole("button", { name: "Set up PagerDuty" }).click();
  await page.getByLabel("Routing key").fill("routing-key-1");
  // Saving a rule must not lose what was typed there
  await page.getByLabel("Lock Queue: at least").fill("8");
  await save(page).click();
  await expect(page.getByText(/unsaved change/)).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit PagerDuty" })).toBeVisible();
  await expect(page.getByText("Alerts only show here.")).toHaveCount(0);

  await page.reload();
  await expect(page.getByLabel("Lock Queue: at least")).toHaveValue("8");
  await page.getByRole("switch", { name: "Connection Hog alert" }).click();
  await save(page).click();
  await expect(page.getByText(/unsaved change/)).toHaveCount(0);

  // The key never comes back, and saving without typing it again keeps it
  await page.getByRole("button", { name: "Edit PagerDuty" }).click();
  await expect(page.getByLabel("Routing key")).toHaveValue("");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Edit PagerDuty" })).toBeVisible();
  const rules = await stack.appDb`
    SELECT enabled, count(*)::int FROM alert_rules
    WHERE monitored_db_id = ${id} AND channels->'pagerduty'->>'routingKey' = 'routing-key-1'
    GROUP BY enabled ORDER BY enabled`;
  expect(rules).toEqual([{ enabled: false, count: 1 }, { enabled: true, count: 8 }]);
});

test("recommended alerts can be turned on for an older database", async ({ page, stack }) => {
  await stack.reset("pro");
  const id = await stack.addDatabase("older-db");
  await stack.appDb`DELETE FROM alert_rules WHERE monitored_db_id = ${id} AND alert_type <> 'blocking_chain'`;
  await page.goto(`/databases/${id}/alerts`);

  await expect(page.getByText("8 recommended alerts are off")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Lock Queue alert" })).not.toBeChecked();
  await page.getByRole("button", { name: "Turn on recommended alerts" }).click();
  await expect(page.getByText("recommended alerts are off")).toHaveCount(0);
  await expect(on(page)).toHaveCount(9);
});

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

  const cpu = page.getByRole("switch", { name: "CPU Pressure alert" });
  await expect(cpu).not.toBeChecked();
  await cpu.click();
  await save(page).click();
  await expect(page.getByText("Enter the number of CPU cores first")).toBeVisible();
  await page.getByLabel("CPU cores on this server").fill("1");
  await save(page).click();
  await expect(page.getByText(/unsaved change/)).toHaveCount(0);
  await expect(cpu).toBeChecked();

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
    await page.getByRole("region", { name: "Alerts", exact: true }).getByRole("rowheader").getByRole("button").first().click();
    await expect(page.getByText(/queries at a time were using or waiting for 1 CPU cores/).first()).toBeVisible();
    await Promise.all(work);
    await expect.poll(alert, { timeout: 30_000 }).toEqual([{ resolved: true }]);
  } finally {
    await Promise.all(busy.map((c) => c.end()));
  }
});
