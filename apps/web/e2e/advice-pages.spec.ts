import { readFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { badPlan, configAdvice, hints, indexAdvice, queryAdvice } from "./helpers/advice-data";
import { setupApiMocks, MOCK_DB_ID } from "./helpers/mock-api";

const home = `/databases/${MOCK_DB_ID}`;
const table = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
/** Answers one address differently. The last route added wins. */
const answer = (page: Page, end: string, body: unknown, status = 200) =>
  page.route((url) => url.pathname === `/api/databases/${MOCK_DB_ID}${end}`, (route) => route.fulfill({ status, json: body }));
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });

test.beforeEach(({ page }) => setupApiMocks(page));

test.describe("Plans", () => {
  test("tells similar queries apart, and says since when it counts", async ({ page }) => {
    const insert = { queryText: "INSERT INTO logs (a, b) VALUES ($1, $2), ($3, $4)", calls: 6_254_032, totalTimeMs: 100, meanTimeMs: 4.4, pctOfTotalTime: 3.9 };
    await answer(page, "/queries", { queries: [{ ...insert, queryid: 11, rowsReturned: 6_254_032 * 128 }, { ...insert, queryid: 12, rowsReturned: 6_254_032 * 96 }], latestCapturedAt: null });
    await page.goto(`${home}/plans`);
    const list = page.getByRole("list", { name: "Queries", exact: true }).getByRole("listitem");
    await expect(list.nth(0)).toContainText("INSERT INTO logs (…) VALUES (…) 128 rows per call");
    await expect(list.nth(1)).toContainText("96 rows per call");
    await expect(list.nth(0)).toContainText("3.9% of time, 6.3M calls, 4.4 ms");
    await expect(page.getByText("Since the last reset", { exact: true })).toBeVisible();
  });

  test("compares a plan that got worse with the last good one", async ({ page }) => {
    await page.goto(`${home}/plans?query=1001`);
    await expect(page.getByRole("heading", { name: "The cost is 234 times as high" })).toBeVisible();
    await expect(page.getByText("ANALYZE orders;")).toBeVisible();
    const changed = table(page, "What changed").getByRole("row");
    await expect(changed.nth(1)).toHaveText(/How orders is read\s*Index Scan, orders_customer_created\s*Seq Scan/);
    await expect(page.getByLabel("Compared with").locator("option")).toHaveCount(3);
    await expect(page.getByLabel("Plan", { exact: true }).locator("option")).toHaveCount(4);
    await page.getByLabel("Plan", { exact: true }).selectOption({ index: 3 });
    await expect(page).toHaveURL(/plan=p1/);
    await expect(page.getByRole("heading", { name: "The cost is 234 times as high" })).toHaveCount(0);
  });

  test("shows the own cost of each step in a tree and a list", async ({ page }) => {
    await page.goto(`${home}/plans?query=1001&view=tree`);
    const tree = table(page, "Plan tree");
    await expect(button(page, /^Limit/)).toContainText("0%");
    await expect(button(page, /^Seq Scan/)).toContainText("90%");
    await button(page, /^Seq Scan/).click();
    await expect(page.getByRole("region", { name: "Step", exact: true })).toContainText("(customer_id = 42)");
    await button(page, "Close all").click();
    await expect(tree.getByText("Seq Scan")).toHaveCount(0);
    await button(page, "Open all").click();
    await button(page, "Zoom out").click();
    await expect(button(page, "85%")).toBeVisible();
    await button(page, "List").click();
    await expect(table(page, "Steps").getByRole("row", { name: /^Sort/ })).toContainText("created_at DESC");
    await button(page, "JSON").click();
    await expect(page.getByText('"Node Type": "Seq Scan"')).toBeVisible();
    await expect(page).toHaveURL(/view=json/);
  });

  test("explains with typed values, and says when values are made up", async ({ page }) => {
    const sent: unknown[] = [];
    await page.route("**/queries/1001/explain", (route) => {
      const body = route.request().postDataJSON();
      sent.push(body.parameters);
      return route.fulfill(sent.length === 1 ? { status: 500, json: { error: "permission denied" } } : { json: { explain: { exampleValues: !body.parameters } } });
    });
    await page.goto(`${home}/plans?query=1001`);
    await button(page, "Save a plan now").click();
    await expect(page.getByRole("alert").filter({ hasText: "No plan was saved. permission denied" })).toBeVisible();
    await button(page, "Save a plan now").click();
    await expect(page.getByText(/PG Vitals made up values/)).toBeVisible();
    await button(page, /^Use my values/).click();
    await page.getByLabel("$1", { exact: true }).fill("O'Brien");
    await button(page, "Run EXPLAIN").click();
    await expect(page.getByText("It is the newest plan below.")).toBeVisible();
    expect(sent).toEqual([undefined, undefined, { $1: "'O''Brien'" }]);
  });

  test("finds queries, also those that only have a plan", async ({ page }) => {
    await page.goto(`${home}/plans`);
    const list = page.getByRole("list", { name: "Queries", exact: true });
    await button(page, "With plans").click();
    await expect(list.getByRole("listitem")).toHaveCount(2);
    await list.getByText("Query 4242").click();
    await expect(page).toHaveURL(/query=4242/);
    await expect(page.getByText(/No plan of this query is saved yet/)).toBeVisible();
    await page.getByRole("searchbox", { name: "Search queries" }).fill("nothing like this");
    await expect(page.getByText("No query matches your search.")).toBeVisible();
  });

  test("shows a pasted plan without sending it", async ({ page }) => {
    await page.goto(`${home}/plans?query=4242`);
    await button(page, "Paste a plan").click();
    const field = page.getByLabel(/The output of EXPLAIN/);
    await field.fill("Seq Scan on orders");
    await button(page, "Show the plan").click();
    await expect(page.getByText(/This isn't a plan in JSON/)).toBeVisible();
    await field.fill(JSON.stringify([{ Plan: badPlan }], null, 2).replace(/\n/g, " +\n"));
    await button(page, "Show the plan").click();
    await expect(button(page, /^Seq Scan/)).toContainText("90%");
    await button(page, "Close it").click();
    await expect(page.getByText("Your pasted plan")).toHaveCount(0);
  });

  test("says what is wrong when plans or queries can't be loaded", async ({ page }) => {
    await answer(page, "/queries/1001/plans", { error: "Broken" }, 500);
    await page.goto(`${home}/plans?query=1001`);
    await expect(page.getByText("Couldn't load the plans. Broken")).toBeVisible({ timeout: 15_000 });
    await answer(page, "/queries", { error: "Upgrade" }, 403);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Plans needs the Pro or Team plan" })).toBeVisible();
    await expect(page.getByRole("link", { name: "See the plans" })).toHaveAttribute("href", "/settings/billing");
  });
});

test.describe("Advice for a query", () => {
  test("sends nothing until asked, and keeps the answer", async ({ page }) => {
    const sent: { rulesOnly?: boolean }[] = [];
    await page.route("**/queries/ai-optimize", (route) => {
      sent.push(route.request().postDataJSON());
      return sent.length === 1 ? route.fulfill({ status: 502, json: { error: "Google Gemini can't be reached" } }) : route.fulfill({ json: queryAdvice(sent[sent.length - 1].rulesOnly ? "rules" : "gemini") });
    });
    await page.goto(`${home}/queries`);
    await table(page, "Queries").getByRole("rowheader").first().click();
    await button(page, "Get advice").click();
    const dialog = page.getByRole("dialog", { name: "Advice for this query" });
    await expect(dialog.getByText(/to Google Gemini\. It leaves your server/)).toBeVisible();
    expect(sent).toHaveLength(0);

    await dialog.getByRole("button", { name: "Ask Google Gemini" }).click();
    await expect(dialog.getByText("No advice. Google Gemini can't be reached")).toBeVisible();
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(dialog.getByText("Another way to write it")).toBeVisible();
    await expect(dialog.getByText(/faster/)).toHaveCount(0);

    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
    await button(page, "Get advice").click();
    await expect(dialog.getByText("The query reads the whole orders table.")).toBeVisible();
    expect(sent.map((s) => s.rulesOnly)).toEqual([false, false]);
    await dialog.getByRole("button", { name: "Use the built-in rules" }).click();
    await expect(dialog.getByText(/From the built-in rules/)).toBeVisible();
    expect(sent[2].rulesOnly).toBe(true);

    // Straight to a test of the index
    await dialog.getByRole("button", { name: "Test this index" }).click();
    await expect(page.getByLabel(/HypoPG only pretends/)).toHaveValue(/idx_orders_customer/);
  });

  test("offers only the built-in rules without a key", async ({ page }) => {
    await answer(page, "/queries/ai-provider", { provider: null });
    await page.goto(`${home}/plans?query=1001`);
    await button(page, "Get advice").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(/No AI is set up on this server/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: /^Ask/ })).toHaveCount(0);
  });
});

test.describe("Hints", () => {
  test("shows each problem once, with what to do", async ({ page }) => {
    await page.goto(`${home}/hints`);
    const rows = table(page, "Hints").getByRole("rowheader");
    await expect(rows).toHaveCount(3);
    await expect(table(page, "Hints").getByRole("row").nth(1)).toContainText(/report-job left a transaction open.*Now/);
    await rows.first().click();
    await expect(page.getByText("SELECT pg_terminate_backend(4412);")).toBeVisible();
    await expect(page.getByRole("link", { name: "Open this moment" })).toHaveAttribute("href", /\?at=/);
    await expect(page).toHaveURL(/hint=p1\./);
    // It goes on, so its latest hint is another one
    const { incidents: [first, ...rest], ...others } = hints();
    await answer(page, "/hints", { ...others, incidents: [{ ...first, id: "new", lastSeen: new Date(Date.now() + 5000).toISOString() }, ...rest] });
    await page.reload();
    await expect(page.getByText("SELECT pg_terminate_backend(4412);")).toBeVisible();
  });

  test("filters by address, search and severity, and saves what is shown", async ({ page }) => {
    await page.goto(`${home}/hints?rule=cpu_pressure`);
    const rows = table(page, "Hints").getByRole("rowheader");
    await expect(rows).toHaveText(["More queries are running than your CPU can handle"]);
    await page.getByLabel("Show").selectOption("all");
    await page.getByRole("searchbox", { name: "Search hints" }).fill("report-job");
    await expect(rows).toHaveCount(1);
    const [download] = await Promise.all([page.waitForEvent("download"), button(page, "Save as CSV").click()]);
    expect(download.suggestedFilename()).toMatch(/^hints-.*\.csv$/);
    const lines = readFileSync(await download.path(), "utf8").split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(",'=Idle,");
    await page.getByRole("searchbox", { name: "Search hints" }).fill("");
    await page.getByLabel("Severity").selectOption("critical");
    await expect(rows).toHaveCount(1);
  });

  test("an error isn't the same as no problems", async ({ page }) => {
    await answer(page, "/hints", { incidents: [], complete: true, checkedAt: new Date().toISOString() });
    await page.goto(`${home}/hints`);
    await expect(page.getByText("The checks noticed no problem in this period.")).toBeVisible();
    await answer(page, "/hints", { error: "Broken" }, 500);
    await page.reload();
    await expect(page.getByText("Couldn't load the hints. Broken")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/noticed no problem/)).toHaveCount(0);
  });
});

test.describe("Indexes", () => {
  test("warns before an index is dropped", async ({ page }) => {
    await page.goto(`${home}/indexes`);
    await expect(table(page, "Index advice").getByRole("rowheader")).toHaveCount(4);
    await expect(page.getByText("100 MB")).toBeVisible();
    await button(page, "orders_legacy").click();
    await expect(page.getByText(/This database has replicas/)).toBeVisible();
    await expect(page.getByText('DROP INDEX CONCURRENTLY "public"."orders_legacy";')).toBeVisible();
    await page.getByRole("switch", { name: "Without blocking writes" }).click();
    await expect(page.getByText('DROP INDEX "public"."orders_legacy";')).toBeVisible();
    await expect(button(page, "Run the test")).toHaveCount(0);
  });

  test("shows the most useful of many first, and filters by the tiles", async ({ page }) => {
    const { recommendations: [example], ...rest } = indexAdvice();
    const make = (id: string, values: object, metadata: object = {}) => ({ ...example, id, indexName: id, ...values, metadata: { ...example.metadata, ...metadata } });
    const MB = 1024 ** 2;
    await answer(page, "/index-recommendations", {
      ...rest,
      recommendations: [
        ...Array.from({ length: 140 }, (_, i) => make(`small_${i}`, { impact: "low" }, { index_size_bytes: MB })),
        ...Array.from({ length: 60 }, (_, i) => make(`big_${i}`, { impact: "high" }, { index_size_bytes: (i + 1) * 10 * MB })),
        make("bloat_59", { impact: "high", indexName: "big_59", recommendationType: "bloat" }, { bloat_bytes: 30 * MB }),
        make("other", { impact: "medium", recommendationType: "bloat" }, { bloat_bytes: 20 * MB }),
      ],
    });
    await page.goto(`${home}/indexes`);
    const rows = table(page, "Index advice").getByRole("rowheader");
    await expect(rows).toHaveCount(20);
    await expect(rows.first()).toHaveText("big_59");
    await rows.first().getByRole("button").click();
    await expect(page.getByText("It is also bloated: about 30.0 MB of it is empty.")).toBeVisible();
    await button(page, "Show all 61").click();
    await expect(rows).toHaveCount(61);
    await button(page, "Show 140 with low impact, 140 MB together").click();
    await expect(rows).toHaveCount(201);
    await button(page, "Hide 140 with low impact, 140 MB together").click();

    // The bloated one that is also unused counts once
    await page.getByRole("link", { name: "Bloated: 1" }).click();
    await expect(rows).toHaveText(["other"]);
    await page.getByRole("link", { name: "Bloated: 1" }).click();
    await expect(rows).toHaveCount(61);
    // Whoever searches finds the small ones too
    await page.getByRole("searchbox", { name: "Search indexes" }).fill("small_13");
    await expect(rows).toHaveCount(11);
  });

  test("tests a missing index with the query that needs it", async ({ page }) => {
    let sent: unknown;
    await page.route("**/indexes/simulate", (route) => {
      sent = route.request().postDataJSON();
      return route.fulfill({ json: { costBefore: 1000, costAfter: 10, costReductionPct: 99, planBefore: "Seq Scan", planAfter: "Index Scan" } });
    });
    await page.goto(`${home}/indexes?type=missing`);
    await button(page, "New index on orders").click();
    await button(page, "Run the test").click();
    await expect(page.getByText("99.0% cheaper")).toBeVisible();
    expect(sent).toEqual({ indexDdl: "CREATE INDEX idx_orders_customer ON orders (customer_id);", testQuery: "SELECT * FROM orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 20" });
    // Without a known query, there is nothing to test
    await button(page, "New index on audit.events").click();
    await expect(page.getByRole("link", { name: "Queries of this table" })).toHaveAttribute("href", `${home}/queries?search=events`);
    await expect(button(page, "Run the test")).toHaveCount(0);
  });

  test("follows a link with a search, dismisses, restores and checks again", async ({ page }) => {
    const sent: string[] = [];
    await page.route("**/index-recommendations/**", (route) => {
      sent.push(new URL(route.request().url()).pathname.split("index-recommendations/")[1]);
      return sent.length === 3 ? route.fulfill({ status: 502, json: { error: "The database can't be read: timeout" } }) : route.fulfill({ json: {} });
    });
    await page.goto(`${home}/indexes?search=orders_a`);
    const rows = table(page, "Index advice").getByRole("rowheader");
    await expect(rows).toHaveText(["orders_a"]);
    await rows.first().click();
    await button(page, "Dismiss").click();
    await expect(page.getByText("No advice matches your search and filters.")).toBeVisible();
    await button(page, "Dismissed").click();
    await rows.first().click();
    await button(page, "Restore").click();
    await button(page, "Check now").click();
    await expect(page.getByText("The check failed. The database can't be read: timeout")).toBeVisible();
    expect(sent).toEqual(["orders_a/dismiss", "orders_a/restore", "analyze"]);
  });

  test("members, other plans, failures and good news", async ({ page }) => {
    await answer(page, "/index-recommendations", { ...indexAdvice(), access: "view", error: "timeout" });
    await page.goto(`${home}/indexes`);
    await expect(page.getByText(/The last check failed: timeout/)).toBeVisible();
    await button(page, "orders_legacy").click();
    await expect(button(page, "Dismiss")).toHaveCount(0);
    await answer(page, "/index-recommendations", { ...indexAdvice(), recommendations: [] });
    await page.goto(`${home}/indexes`);
    await expect(page.getByText("The indexes look good. Nothing to change.")).toBeVisible();
    await answer(page, "/index-recommendations", { error: "Upgrade" }, 403);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Indexes needs the Pro or Team plan" })).toBeVisible();
    await answer(page, "/index-recommendations", { error: "Broken" }, 500);
    await page.reload();
    await expect(page.getByText("Couldn't load the advice. Broken")).toBeVisible({ timeout: 15_000 });
  });
});

test.describe("Config", () => {
  const describe = async (page: Page, ram = "16") => {
    await page.getByLabel("Memory in GB").fill(ram);
    await button(page, "Get advice").click();
  };

  test("gives no advice before it knows the server, and remembers it", async ({ page }) => {
    await page.goto(`${home}/config`);
    await expect(table(page, "Settings").getByRole("rowheader")).toHaveCount(4);
    await expect(page.getByRole("heading", { name: "Make the changes" })).toHaveCount(0);
    await expect(page.getByLabel("CPU cores")).toHaveValue("4");
    await expect(page.getByLabel("Most connections")).toHaveValue("200");
    await expect(button(page, "Get advice")).toBeDisabled();
    await describe(page);
    await expect(page.getByText(/ALTER SYSTEM SET shared_buffers = '4GB';/)).toBeVisible();
    await page.reload();
    await expect(page.getByText("16 GB of memory, 4 cores")).toBeVisible();
    await button(page, "Change").click();
    await describe(page, "32");
    await expect(page.getByText(/ALTER SYSTEM SET shared_buffers = '8GB';/)).toBeVisible();
  });

  test("adds a risky change only when ticked, and fits the host", async ({ page }) => {
    await page.goto(`${home}/config`);
    await describe(page);
    const script = page.getByText(/ALTER SYSTEM SET shared_buffers/);
    await expect(script).not.toContainText("max_wal_size");
    await page.getByRole("checkbox").check();
    await expect(script).toContainText("max_wal_size = '3GB'");
    await button(page, "postgresql.conf").click();
    await expect(page.getByText(/shared_buffers = '4GB'\s+# needs a restart/)).toBeVisible();
    await page.getByLabel("Runs on").selectOption("rds");
    await expect(page.getByText(/shared_buffers = 524288\s+\(8kB, so 4GB\)/)).toBeVisible();
    await expect(page.getByText(/ALTER SYSTEM SET/)).toHaveCount(0);
    await button(page, "Memory").click();
    await page.getByLabel("Which settings").selectOption("good");
    await expect(table(page, "Settings").getByRole("rowheader")).toHaveText(["work_mem"]);
  });

  test("no advice without the real settings", async ({ page }) => {
    await answer(page, "/guc-advice", { error: "The settings can't be read: timeout" }, 502);
    await page.goto(`${home}/config`);
    await expect(page.getByText(/The settings can't be read: timeout\. Without the real values/)).toBeVisible({ timeout: 15_000 });
    await expect(table(page, "Settings")).toHaveCount(0);
  });

  test("a managed database is found by itself", async ({ page }) => {
    await page.route("**/guc-advice**", (route) => route.fulfill({ json: { ...configAdvice(new URL(route.request().url()).searchParams), host: "azure" } }));
    await page.goto(`${home}/config`);
    await describe(page);
    await expect(page.getByLabel("Runs on")).toHaveValue("azure");
    await expect(page.getByText(/under Server parameters in the Azure portal/)).toBeVisible();
  });
});

test("nothing scrolls the page sideways on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { incidents: [first] } = hints();
  for (const [path, name] of [
    ["plans?query=1001", "What changed"], ["plans?query=1001&view=tree", "Plan tree"], ["plans?query=1001&view=list", "Steps"],
    [`hints?hint=p1.${Date.parse(first.lastSeen) - 60_000}`, "Hints"], ["indexes?advice=orders_legacy", "Index advice"], ["config", "Settings"],
  ]) {
    await page.goto(`${home}/${path}`);
    await expect(table(page, name)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(0);
  }
});
