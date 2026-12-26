import type { Page } from "@playwright/test";
import { TARGET_DB_URL } from "./env.mjs";
import { expect, test } from "./helpers/stack";

async function goToConnectionTest(page: Page, connectionString: string) {
  await page.goto("/onboarding");
  await page.getByPlaceholder("e.g. Acme Inc").fill("Acme");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByPlaceholder("e.g. prod-primary").fill("wizard-db");
  await page.getByPlaceholder(/^postgresql:/).fill(connectionString);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: /I've run this SQL/ }).click();
  await page.getByRole("button", { name: /Test Connection/ }).click();
}

test.describe("Setup wizard", () => {
  test.beforeEach(async ({ stack }) => {
    await stack.reset("pro");
  });

  test("connects a database and opens it", async ({ page, stack }) => {
    await goToConnectionTest(page, TARGET_DB_URL);
    await expect(page.getByText("Connection successful!")).toBeVisible();
    await expect(page.getByText("Max Connections: 37")).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();

    // pg_stat_statements is installed on the test server, HypoPG isn't
    await expect(page.getByText("ENABLED", { exact: true })).toHaveCount(1);
    await page.getByRole("button", { name: /Create Database/ }).click();
    await expect(page.getByRole("heading", { name: "Database Connected Successfully!" })).toBeVisible();

    const [database] = await stack.listDatabases();
    expect(database.name).toBe("wizard-db");
    await page.getByRole("button", { name: "Skip for now" }).click();
    await page.waitForURL(`/databases/${database.id}`);
    await expect(page.getByRole("heading", { name: "wizard-db" })).toBeVisible();
  });

  test("explains a wrong password", async ({ page }) => {
    await goToConnectionTest(page, TARGET_DB_URL.replace("e2e:e2e@", "e2e:wrong@"));
    await expect(page.getByText("Connection failed")).toBeVisible();
    await expect(page.getByText(/Authentication failed/)).toBeVisible();
  });
});
