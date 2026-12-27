import { expect, test, type Page } from "@playwright/test";
import { MOCK_DB_ID, setupApiMocks } from "./helpers/mock-api";

const ADDRESS = "postgresql://pgvitals_monitor:secret@db.example.com/orders";
const FOUND = {
  version: "16.4", databaseName: "orders", user: "pgvitals_monitor", maxConnections: 100,
  access: { canSeeSessions: true, queryStats: true, queryStatsError: null, hypopg: false },
};

/** Answers one address. Returns the bodies that were sent to it. */
async function answer(page: Page, path: string, method: string, status: number, json: unknown) {
  const bodies: unknown[] = [];
  await page.route((url) => url.pathname === path, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    bodies.push(route.request().postDataJSON());
    await route.fulfill({ status, json });
  });
  return bodies;
}
const asMember = (page: Page) => answer(page, "/api/org", "GET", 200, { org: { id: "org-1", name: "Acme", planTier: "pro", createdAt: "2026-01-01T00:00:00Z" }, role: "member" });
const fits = async (page: Page) => {
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
};

test.beforeEach(({ page }) => setupApiMocks(page));

test.describe("Add a database", () => {
  const fill = async (page: Page) => {
    await page.goto("/databases/new");
    await page.getByLabel("Name").fill("orders-prod");
    await page.getByLabel("Address").fill(ADDRESS);
    await page.getByRole("button", { name: "Test the connection" }).click();
  };

  test("the SQL follows the choices", async ({ page }) => {
    await page.goto("/databases/new");
    const sql = page.locator("pre").first();
    await expect(sql).toContainText("GRANT pg_monitor");
    await expect(sql).toContainText("GRANT SELECT ON ALL TABLES");
    await expect(sql).not.toContainText("hypopg");
    await page.getByLabel(/Show query plans/).uncheck();
    await page.getByLabel(/Test indexes/).check();
    await expect(sql).not.toContainText("GRANT SELECT");
    await expect(sql).toContainText("hypopg");
  });

  test("the address is hidden until you ask", async ({ page }) => {
    await page.goto("/databases/new");
    await expect(page.getByLabel("Address")).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: "Show" }).click();
    await expect(page.getByLabel("Address")).toHaveAttribute("type", "text");
  });

  test("tests first, then adds and opens it", async ({ page }) => {
    await answer(page, "/api/databases/validate", "POST", 200, { details: FOUND });
    const added = await answer(page, "/api/databases", "POST", 201, { database: { id: MOCK_DB_ID, name: "orders-prod" } });
    await fill(page);
    await expect(page.getByRole("region", { name: "What was found" })).toContainText("PostgreSQL 16.4, database orders, up to 100 connections");
    expect(added).toEqual([]);
    await fits(page);
    await page.getByRole("button", { name: "Add database" }).click();
    await page.waitForURL(`/databases/${MOCK_DB_ID}?added=1`);
    expect(added).toEqual([{ name: "orders-prod", connectionString: ADDRESS, environment: "production" }]);
    await expect(page.getByText("PG Vitals now watches production-primary.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Set up notifications" })).toHaveAttribute("href", `/databases/${MOCK_DB_ID}/alerts`);
  });

  test("another address needs another test", async ({ page }) => {
    await answer(page, "/api/databases/validate", "POST", 200, { details: FOUND });
    await fill(page);
    await expect(page.getByRole("button", { name: "Add database" })).toBeVisible();
    await page.getByLabel("Address").fill(`${ADDRESS}2`);
    await expect(page.getByRole("button", { name: "Add database" })).toHaveCount(0);
  });

  test("gives the SQL for a right that is missing", async ({ page }) => {
    await answer(page, "/api/databases/validate", "POST", 200, { details: { ...FOUND, access: { ...FOUND.access, canSeeSessions: false } } });
    await fill(page);
    const sessions = page.getByRole("listitem").filter({ hasText: "Sessions and locks" });
    await expect(sessions).toContainText("Not allowed");
    await expect(sessions).toContainText("GRANT pg_monitor TO pgvitals_monitor;");
  });

  test("doesn't call an extension missing when it couldn't look", async ({ page }) => {
    await answer(page, "/api/databases/validate", "POST", 200, { details: { ...FOUND, access: null } });
    await fill(page);
    const found = page.getByRole("region", { name: "What was found" });
    await expect(found).toContainText("Couldn't check what this user may see.");
    await expect(found).not.toContainText("Off");
  });

  test("explains a failed test and a plan limit", async ({ page }) => {
    await answer(page, "/api/databases/validate", "POST", 400, { error: "connect ECONNREFUSED 10.0.0.1:5432" });
    await answer(page, "/api/databases", "POST", 403, { error: "Your Pro plan allows up to 5 database(s)." });
    await fill(page);
    await expect(page.getByRole("alert").filter({ hasText: "Nothing answers on this host and port." })).toContainText("ECONNREFUSED 10.0.0.1:5432");
    await page.getByRole("button", { name: "Add it anyway" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Your Pro plan allows up to 5" })).toBeVisible();
    await expect(page.getByRole("link", { name: "See the plans" })).toHaveAttribute("href", "/settings/billing");
  });

  test("members see who can do it, not a form", async ({ page }) => {
    await asMember(page);
    await page.goto("/databases/new");
    await expect(page.getByText("Only owners and admins of Acme can add databases.")).toBeVisible();
    await expect(page.getByLabel("Address")).toHaveCount(0);
  });
});

test.describe("Team", () => {
  const row = (page: Page, name: RegExp) => page.getByRole("row", { name });

  test("tells people, open invitations and missing addresses apart", async ({ page }) => {
    await page.goto("/settings/team");
    await expect(page.getByText("2 people, 1 open invitation")).toBeVisible();
    await expect(row(page, /boss@acme\.com \(you\)/).getByRole("button")).toHaveCount(0);
    await expect(row(page, /Address not available/)).toContainText("2026");
    await expect(row(page, /jo@example\.com/)).toContainText("Invited");
    await row(page, /jo@example\.com/).getByRole("button", { name: "Message for" }).click();
    await expect(page.locator("pre")).toContainText("I invited you to Mock Org on PG Vitals");
    await expect(page.locator("pre")).toContainText("/sign-up");
    await fits(page);
  });

  test("an invitation says that no email is sent", async ({ page }) => {
    const sent = await answer(page, "/api/org/members", "POST", 201, { member: {} });
    await page.goto("/settings/team");
    await page.getByLabel("Email address").fill("New@Example.com");
    await page.getByRole("button", { name: "Invite", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "is invited" })).toContainText("PG Vitals doesn't send an email");
    expect(sent).toEqual([{ email: "new@example.com", role: "member" }]);
  });

  test("shows the reason when something fails", async ({ page }) => {
    await answer(page, "/api/org/members", "POST", 409, { error: "User already exists in this organization" });
    await answer(page, "/api/org/members/m-2", "PUT", 500, { error: "Failed to update member role" });
    await answer(page, "/api/org", "PUT", 500, { error: "Failed to update organization" });
    await page.goto("/settings/team");
    await page.getByLabel("Email address").fill("boss@acme.com");
    await page.getByRole("button", { name: "Invite", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "User already exists" })).toBeVisible();
    await page.getByLabel("Role of this person").selectOption("member");
    await expect(page.getByRole("alert").filter({ hasText: "Failed to update member role" })).toBeVisible();
    await expect(page.getByLabel("Role of this person")).toHaveValue("admin");
    await page.getByLabel("Name", { exact: true }).fill("Acme");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Failed to update organization" })).toBeVisible();
  });

  test("on a phone, every address and button is in sight", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 1200 });
    await page.goto("/settings/team");
    const invited = row(page, /jo@example\.com/);
    await expect(invited.getByRole("rowheader")).toBeInViewport({ ratio: 1 });
    await expect(invited.getByRole("button", { name: "Cancel the invitation of" })).toBeInViewport({ ratio: 1 });

    await invited.getByRole("button", { name: "Message for" }).click();
    const code = page.locator("pre").filter({ hasText: "accept the invitation" });
    expect((await code.boundingBox())!.height).toBeLessThan(150);
  });

  test("removing someone asks first", async ({ page }) => {
    const removed = await answer(page, "/api/org/members/m-2", "DELETE", 200, { success: true });
    await page.goto("/settings/team");
    await page.getByRole("button", { name: "Remove this person" }).click();
    await page.getByRole("button", { name: "Keep" }).click();
    expect(removed).toHaveLength(0);
    await page.getByRole("button", { name: "Remove this person" }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect.poll(() => removed.length).toBe(1);
  });

  test("members can look, not change", async ({ page }) => {
    await asMember(page);
    await page.goto("/settings/team");
    await expect(row(page, /jo@example\.com/)).toBeVisible();
    await expect(page.getByLabel("Email address")).toHaveCount(0);
    await expect(page.getByRole("main").getByRole("combobox")).toHaveCount(0);
    await expect(page.getByRole("main").getByRole("button")).toHaveCount(0);
  });

  test("a failed load is an error, not an empty team", async ({ page }) => {
    await answer(page, "/api/org/members", "GET", 500, { error: "Failed to list members" });
    await page.goto("/settings/team");
    await expect(page.getByRole("alert").filter({ hasText: "Couldn't load your team." })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  });
});
