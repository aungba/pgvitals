import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks, MOCK_DB_ID } from "./helpers/mock-api";
import { health, pooler, replicas, slots, tableXids } from "./helpers/health-data";

const home = `/databases/${MOCK_DB_ID}`;
const table = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
/** Answers one address differently. The last route added wins. */
const answer = (page: Page, end: string, body: unknown, status = 200) =>
  page.route((url) => url.pathname === `/api/databases/${MOCK_DB_ID}${end}`, (route) => route.fulfill({ status, json: body }));
const attention = (page: Page) => page.getByRole("list", { name: "What needs attention" }).getByRole("listitem");

test.beforeEach(({ page }) => setupApiMocks(page));

test.describe("Health", () => {
  test("says what needs attention, and opens it", async ({ page }) => {
    await page.goto(`${home}/health`);
    await expect(attention(page)).toHaveCount(5);
    await expect(attention(page).first()).toContainText("orders needs a vacuum");
    await page.getByRole("link", { name: "Open orders" }).click();
    await expect(page.getByText('VACUUM (ANALYZE) "public"."orders";')).toBeVisible();
    await expect(page).toHaveURL(/table=public\.orders/);
    await page.reload();
    await expect(page.getByText("Let autovacuum start earlier")).toBeVisible();
    await page.getByRole("button", { name: "Close" }).click();
    await expect(page).not.toHaveURL(/table=/);
  });

  test("sorts and searches the tables, and shows the workers", async ({ page }) => {
    await page.goto(`${home}/health`);
    const rows = table(page, "Dead rows by table").getByRole("rowheader");
    await expect(rows).toHaveText(["orders", "audit.events", "customers", "countries"]);
    await page.getByRole("button", { name: "Table", exact: true }).click();
    await expect(rows.first()).toHaveText("audit.events");
    await page.getByRole("button", { name: "Last vacuum" }).click();
    await expect(rows.last()).toHaveText("countries");
    await page.getByRole("searchbox", { name: "Search tables" }).fill("cust");
    await expect(rows).toHaveText(["customers"]);

    await expect(page.getByText("VACUUM ANALYZE audit.events, for 12m 34s")).toBeVisible();
    await expect(table(page, "Tables waiting for autovacuum")).toContainText("192,050");
    // Close to where autovacuum starts, which is normal
    await expect(table(page, "Oldest transaction IDs")).toContainText("8.4%");
    await expect(page.getByText(/VACUUM \(FREEZE/)).toHaveCount(0);
  });

  test("a table that autovacuum should have renewed comes with the command", async ({ page }) => {
    const { tables, ...rest } = tableXids();
    await answer(page, "/xid-per-table", { ...rest, tables: tables.map((t) => ({ ...t, xidAge: 900_000_000, xidPercent: 41.9 })) });
    await page.goto(`${home}/health`);
    await expect(page.getByText('VACUUM (FREEZE, ANALYZE) "audit"."events";')).toBeVisible();
  });

  test("storage shows growth, without guessing when the disk is full", async ({ page }) => {
    await page.goto(`${home}/health`);
    await page.getByRole("button", { name: "Storage" }).click();
    await expect(page).toHaveURL(/tab=storage/);
    await expect(table(page, "Size by table").getByRole("row", { name: /audit\.events/ })).toContainText("+210 MB/day");
    await expect(page.getByText(/days? (to|left)/i)).toHaveCount(0);
  });

  test("only a slot without a reader can be dropped", async ({ page }) => {
    await page.goto(`${home}/health?tab=replication`);
    await expect(table(page, "Replicas").getByRole("row", { name: /reporting/ })).toContainText("1m 4s");
    await table(page, "Replication slots").getByRole("button", { name: "replica_1" }).click();
    await expect(page.getByText("A slot in use can't be dropped.")).toBeVisible();
    await expect(page.getByText(/pg_drop_replication_slot/)).toHaveCount(0);
    await table(page, "Replication slots").getByRole("button", { name: "old_warehouse" }).click();
    await expect(page.getByText("SELECT pg_drop_replication_slot('old_warehouse');")).toBeVisible();
    await expect(page.getByText(/This can't be undone/)).toBeVisible();
  });

  test("tells no replicas, not checked yet and a failed check apart", async ({ page }) => {
    await answer(page, "/replication", { ...replicas(), replicas: [] });
    await answer(page, "/replication/slots", { capturedAt: null, error: null, slots: [] });
    await page.goto(`${home}/health?tab=replication`);
    await expect(page.getByText(/^No replica is connected/)).toBeVisible();
    await expect(page.getByText("Waiting for the first check, about 5 minutes.")).toBeVisible();

    await answer(page, "/replication/slots", { ...slots(), error: "permission denied" });
    await page.reload();
    await expect(page.getByText(/The last check failed: permission denied/)).toBeVisible();
    await expect(page.getByText(/Couldn't check replication slots/)).toBeVisible();
  });

  test("before the first check, and when all is well", async ({ page }) => {
    const nothing = Object.fromEntries(Object.keys(health().day).map((k) => [k, null]));
    await answer(page, "/vacuum-stats", { tables: [], capturedAt: null });
    await answer(page, "/replication", { ...replicas(), replicas: [] });
    await answer(page, "/replication/slots", { ...slots(), slots: [] });
    await answer(page, "/health", { current: null, history: [], day: nothing });
    await page.goto(`${home}/health`);
    await expect(page.getByText("Waiting for the first check, about 5 minutes.").first()).toBeVisible();
    await expect(page.getByText(/^Nothing\./)).toHaveCount(0);

    await answer(page, "/health", { ...health(), day: { ...health().day, deadlocks: 0 } });
    await page.reload();
    await expect(page.getByText(/^Nothing\. Autovacuum keeps up/)).toBeVisible();
  });

  test("a failed request never looks like all is well", async ({ page }) => {
    for (const end of ["/health", "/vacuum-stats", "/autovacuum/starvation", "/xid-per-table", "/replication", "/replication/slots", "/disk-growth"]) {
      await answer(page, end, { error: "Broken" }, 500);
    }
    await page.goto(`${home}/health`);
    await expect(page.getByText(/this page can't say whether all is well/)).toBeVisible({ timeout: 15_000 });
    for (const what of ["numbers", "tables", "autovacuum", "transaction IDs"]) {
      await expect(page.getByText(new RegExp(`Couldn't load (the )?${what}\\. Broken`))).toBeVisible({ timeout: 15_000 });
    }
    await expect(page.getByText(/^Nothing\./)).toHaveCount(0);
  });

  test("a plan without it says so, and still shows replication", async ({ page }) => {
    for (const end of ["/health", "/vacuum-stats", "/autovacuum/starvation", "/xid-per-table", "/disk-growth"]) {
      await answer(page, end, { error: "This feature requires a Pro or Team plan.", code: "FEATURE_NOT_AVAILABLE" }, 403);
    }
    await page.goto(`${home}/health`);
    await expect(page.getByRole("link", { name: "See the plans" })).toHaveAttribute("href", "/settings/billing");
    await expect(table(page, "Replicas")).toBeVisible();
    await expect(page.getByText(/Couldn't/)).toHaveCount(0);
  });
});

test.describe("Pooler", () => {
  test("shows who waits", async ({ page }) => {
    await page.goto(`${home}/pooler`);
    await expect(page.getByRole("heading", { name: "Up to 7 clients waited at once" })).toBeVisible();
    await expect(table(page, "Pools").getByRole("row").nth(1)).toContainText(/shop\s*web\s*7\s*4\.20 s/);
    await expect(page.getByText("What to do when clients wait")).toBeVisible();
  });

  test("is set up by testing and saving an address", async ({ page }) => {
    const sent: unknown[] = [];
    let configured = false;
    await page.route(`**/api/databases/${MOCK_DB_ID}/pooler**`, (route) => {
      const method = route.request().method();
      if (method === "GET") {
        return route.fulfill({ json: configured ? { ...pooler(), pools: [] } : { ...pooler(), configured: false, checkedAt: null, pools: [] } });
      }
      sent.push([method, new URL(route.request().url()).pathname.split("/").pop(), route.request().postDataJSON()]);
      if (method === "PUT") configured = true;
      if (method === "DELETE") configured = false;
      return route.fulfill({ json: { pools: 2 } });
    });
    await page.route(`**/pooler/history`, (route) => route.fulfill({ json: { history: [] } }));
    await page.goto(`${home}/pooler`);
    await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
    const address = "postgresql://s:p@host:6432/pgbouncer";
    await page.getByLabel("Address of its admin console").fill(address);
    await page.getByRole("button", { name: "Test" }).click();
    await expect(page.getByText("It works. PgBouncer has 2 pools now.")).toBeVisible();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/^PgBouncer has no pools now/)).toBeVisible();

    // The saved address isn't in the form
    await page.getByRole("button", { name: "Change the address" }).click();
    await expect(page.getByLabel("Address of its admin console")).toHaveValue("");
    await page.getByRole("button", { name: "Cancel" }).click();
    page.once("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("heading", { name: "Set up PgBouncer" })).toBeVisible();
    expect(sent).toEqual([["POST", "test", { address }], ["PUT", "pooler", { address }], ["DELETE", "pooler", null]]);
  });

  test("says why an address isn't saved", async ({ page }) => {
    await answer(page, "/pooler", { ...pooler(), configured: false, checkedAt: null, pools: [] });
    await page.goto(`${home}/pooler`);
    await page.getByLabel("Address of its admin console").fill("postgresql://x/shop");
    await answer(page, "/pooler", { error: "The address must end in /pgbouncer" }, 400);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Not saved. The address must end in /pgbouncer")).toBeVisible();
  });

  test("members can look but not change", async ({ page }) => {
    await answer(page, "/pooler", { ...pooler(), access: "view" });
    await page.goto(`${home}/pooler`);
    await expect(table(page, "Pools")).toBeVisible();
    await expect(page.getByRole("button", { name: /Change|Remove/ })).toHaveCount(0);
    await answer(page, "/pooler", { ...pooler(), access: "view", configured: false, checkedAt: null, pools: [] });
    await page.reload();
    await expect(page.getByText(/An owner or admin of your organization can enter it/)).toBeVisible();
  });

  test("says so when it can't be read", async ({ page }) => {
    await answer(page, "/pooler", { ...pooler(), error: "connect ECONNREFUSED" });
    await page.goto(`${home}/pooler`);
    await expect(page.getByText(/PgBouncer can't be read: connect ECONNREFUSED\. Below is what it said/)).toBeVisible();
    await answer(page, "/pooler", { error: "Broken" }, 500);
    await page.reload();
    await expect(page.getByText("Couldn't load the pools. Broken")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
  });
});

test("nothing scrolls the page sideways on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [path, name] of [
    ["health?table=public.orders", "Dead rows by table"], ["health?tab=storage", "Size by table"],
    ["health?tab=replication&slot=old_warehouse", "Replication slots"], ["pooler", "Pools"],
  ]) {
    await page.goto(`${home}/${path}`);
    await expect(table(page, name).getByRole("rowheader").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(0);
  }
});
