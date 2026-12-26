import { test, expect, type Page } from "@playwright/test";
import { setupApiMocks, MOCK_DB_ID } from "./helpers/mock-api";

/** Serves one pending invite and answers accept/decline with the given response. */
async function mockInvitation(page: Page, response: { status: number; body: object }) {
  const calls: string[] = [];
  await page.route(/\/api\/invitations/, async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      calls.push(new URL(request.url()).pathname);
      return route.fulfill({ status: response.status, json: response.body });
    }
    return route.fulfill({
      json: { invitations: [{ id: "inv-1", organizationName: "Acme", role: "admin" }] },
    });
  });
  return calls;
}

test.describe("Invitation banner", () => {
  test.beforeEach(async ({ page }) => {
    await setupApiMocks(page);
  });

  test("accepting joins and reloads the dashboard", async ({ page }) => {
    const calls = await mockInvitation(page, { status: 200, body: { success: true } });
    await page.goto(`/databases/${MOCK_DB_ID}`);
    const banner = page.getByRole("region", { name: "Invitation from Acme" });
    await expect(banner).toContainText("Acme invited you as an admin.");
    await banner.getByRole("button", { name: "Accept" }).click();
    await page.waitForURL("/");
    expect(calls).toEqual(["/api/invitations/inv-1/accept"]);
  });

  test("declining removes the banner", async ({ page }) => {
    const calls = await mockInvitation(page, { status: 200, body: { success: true } });
    await page.goto(`/databases/${MOCK_DB_ID}`);
    const banner = page.getByRole("region", { name: "Invitation from Acme" });
    await banner.getByRole("button", { name: "Decline" }).click();
    await expect(banner).toBeHidden();
    expect(calls).toEqual(["/api/invitations/inv-1/decline"]);
  });

  test("shows why an invite can't be accepted", async ({ page }) => {
    await mockInvitation(page, { status: 409, body: { error: "You own an organization that is still in use." } });
    await page.goto(`/databases/${MOCK_DB_ID}`);
    const banner = page.getByRole("region", { name: "Invitation from Acme" });
    await banner.getByRole("button", { name: "Accept" }).click();
    await expect(banner.getByRole("alert")).toHaveText("You own an organization that is still in use.");
    await expect(banner.getByRole("button", { name: "Accept" })).toBeEnabled();
  });
});
