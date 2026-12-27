import { PRO_PRICE_ID, TARGET_DB_URL, TEAM_PRICE_ID } from "./env.mjs";
import { expect, test } from "./helpers/stack";

test.describe("Billing", () => {
  test.beforeEach(async ({ stack }) => {
    await stack.reset("free");
  });

  test("an upgrade webhook lifts the Free database limit", async ({ page, stack }) => {
    await stack.addDatabase("first-db");

    const addSecond = async () => {
      await page.goto("/databases/new");
      await page.getByLabel("Name").fill("second-db");
      await page.getByLabel("Address").fill(TARGET_DB_URL);
      await page.getByRole("button", { name: "Test the connection" }).click();
      await page.getByRole("button", { name: "Add database" }).click();
    };

    await addSecond();
    await expect(page.getByText(/Free plan allows up to 1 database.*Upgrade to Pro/)).toBeVisible();
    expect(await stack.listDatabases()).toHaveLength(1);

    const res = await stack.sendStripeEvent("customer.subscription.updated", PRO_PRICE_ID);
    expect(res.status()).toBe(200);

    await page.goto("/settings/billing");
    await expect(page.getByRole("heading", { name: "Pro", exact: true, level: 2 })).toBeVisible();
    await expect(page.getByRole("main").getByText("1 / 5 DBs")).toBeVisible();

    await addSecond();
    await expect(page.getByText("PG Vitals now watches second-db.")).toBeVisible();
    expect(await stack.listDatabases()).toHaveLength(2);
  });

  test("webhooks move the organization to Team and back to Free", async ({ page, stack }) => {
    await stack.sendStripeEvent("customer.subscription.updated", TEAM_PRICE_ID);
    await page.goto("/settings/billing");
    await expect(page.getByRole("heading", { name: "Team", exact: true, level: 2 })).toBeVisible();
    await expect(page.getByRole("main").getByText("0 / 15 DBs")).toBeVisible();

    await stack.sendStripeEvent("customer.subscription.deleted", TEAM_PRICE_ID);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Free", exact: true, level: 2 })).toBeVisible();
    await expect(page.getByRole("main").getByText("0 / 1 DBs")).toBeVisible();
  });

  test("a webhook changed after signing is rejected", async ({ stack }) => {
    const res = await stack.sendStripeEvent("customer.subscription.updated", PRO_PRICE_ID, (body) =>
      body.replace(PRO_PRICE_ID, TEAM_PRICE_ID),
    );
    expect(res.status()).toBe(400);
    expect(await stack.plan()).toBe("free");
  });
});
