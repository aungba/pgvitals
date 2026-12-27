import type { Page } from "@playwright/test";
import { TARGET_DB_URL } from "./env.mjs";
import { expect, test } from "./helpers/stack";

async function testConnection(page: Page, address: string) {
  await page.goto("/databases/new");
  await page.getByLabel("Name").fill("setup-db");
  await page.getByLabel("Address").fill(address);
  await page.getByRole("button", { name: "Test the connection" }).click();
}

test.describe("Add a database", () => {
  test.beforeEach(async ({ stack }) => {
    await stack.reset("pro");
  });

  test("tests a database, adds it and opens it", async ({ page, stack }) => {
    await testConnection(page, TARGET_DB_URL);
    const found = page.getByRole("region", { name: "What was found" });
    await expect(found).toContainText("up to 37 connections");
    // pg_stat_statements is installed on the test server, HypoPG isn't
    await expect(found.getByRole("listitem").filter({ hasText: "Query speed" })).toContainText("Works");
    await expect(found.getByRole("listitem").filter({ hasText: "Index tests" })).toContainText("Off");
    expect(await stack.listDatabases()).toHaveLength(0);

    await page.getByRole("button", { name: "Add database" }).click();
    await page.waitForURL(/\/databases\/[^/]+\?added=1$/);
    const [database] = await stack.listDatabases();
    expect(database.name).toBe("setup-db");
    await expect(page.getByRole("heading", { name: /^setup-db/ })).toBeAttached();

    await page.getByRole("link", { name: "Set up notifications" }).click();
    await page.waitForURL(`/databases/${database.id}/alerts`);
    await expect(page.getByRole("listitem", { name: "Slack" })).toBeVisible();
  });

  test("explains a wrong password, and can add the database anyway", async ({ page, stack }) => {
    await testConnection(page, TARGET_DB_URL.replace("e2e:e2e@", "e2e:wrong@"));
    await expect(page.getByRole("alert").filter({ hasText: "The user or password is wrong." })).toBeVisible();
    await page.getByRole("button", { name: "Add it anyway" }).click();
    await page.waitForURL(/\?added=1$/);
    expect(await stack.listDatabases()).toHaveLength(1);
  });

  test("the address of the old wizard still leads here", async ({ page }) => {
    await page.goto("/onboarding");
    await page.waitForURL("/databases/new");
  });
});

test.describe("Team", () => {
  test.beforeEach(async ({ stack }) => {
    await stack.appDb`DELETE FROM users WHERE email = 'jo@example.com'`;
  });

  test("invites someone and cancels it", async ({ page, stack }) => {
    await stack.reset("team");
    await page.goto("/settings/team");
    await page.getByLabel("Email address").fill("Jo@Example.com");
    await page.getByRole("combobox", { name: "Role", exact: true }).selectOption("admin");
    await page.getByRole("button", { name: "Invite", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("jo@example.com is invited.");

    const row = page.getByRole("row", { name: /jo@example\.com/ });
    await expect(row).toContainText("Invited");
    await expect(row.getByRole("combobox")).toHaveValue("admin");
    await row.getByRole("button", { name: "Cancel the invitation of jo@example.com" }).click();
    await row.getByRole("button", { name: "Cancel it" }).click();
    await expect(row).toHaveCount(0);
    expect(await stack.appDb`SELECT 1 FROM users WHERE email = 'jo@example.com'`).toHaveLength(0);
  });

  test("says why someone can't be invited", async ({ page, stack }) => {
    await stack.reset("free");
    await page.goto("/settings/team");
    await page.getByLabel("Email address").fill("jo@example.com");
    await page.getByRole("button", { name: "Invite", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Upgrade to Team" })).toBeVisible();
  });
});
