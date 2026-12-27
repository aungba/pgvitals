import { test, expect, type Page } from "@playwright/test";
import { ENDED, OPEN, UNCLEAR, incidentDetail } from "./helpers/incident-data";
import { MOCK_DB_ID, setupApiMocks } from "./helpers/mock-api";

const page_ = `/databases/${MOCK_DB_ID}/incidents`;
const api = `/api/databases/${MOCK_DB_ID}/incidents`;
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const title = (page: Page, name: string) => page.getByRole("heading", { name, level: 2, exact: true });
const list = (page: Page) => page.getByRole("list", { name: "Incidents" }).getByRole("button");
const answer = (page: Page, path: string, body: unknown, status = 200) =>
  page.route((url) => url.pathname === path, (route) => route.fulfill({ status, json: body as object }));

test.beforeEach(({ page }) => setupApiMocks(page));

test("shows the open one first, with its cause and what to do", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(page_);
  await expect(list(page)).toHaveText([/4 sessions wait.*Critical · Open for 20 min/, /worse plan.*Warning.*Lasted 60 min|worse plan.*Warning.*Lasted 1 hr/, /running out.*Lasted 10 min/]);
  await expect(page.getByText("1 open", { exact: true })).toBeVisible();
  await expect(title(page, "4 sessions wait for a lock")).toBeVisible();
  await expect(page.getByText("Strong evidence")).toBeVisible();
  await expect(page.getByText("7 of its sessions never committed. One of them, 4101, holds a lock.")).toBeVisible();

  await expect(page.getByRole("heading", { name: "Do now End the stuck transactions" })).toBeVisible();
  await button(page, "Copy SQL").first().click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("SELECT pg_terminate_backend(4101);");

  // Times are the reader's own, and a cause that is ruled out doesn't claim anything
  const causes = page.getByRole("list", { name: "Causes we checked" });
  await expect(causes.getByText(/^They began at \d\d:\d\d\.$/)).toBeVisible();
  await expect(causes.getByRole("listitem").nth(1)).toHaveText(/More traffic than usual\s*Ruled out\s*Against\s*As many queries ran as before\./);
  await expect(page.getByText("It would need more connections.")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("{{");
});

test("compares any moment with the time before, by mouse and keyboard", async ({ page }) => {
  await page.goto(page_);
  const slider = page.getByRole("slider", { name: "Moment to compare" });
  const waits = page.getByRole("img", { name: /^Average time, Orders/ });
  await expect(waits).toHaveAccessibleName(/12\.0 ms before, 480 ms at/);
  await expect(page.getByRole("link", { name: "Open the sessions now" })).toHaveAttribute("href", `/databases/${MOCK_DB_ID}`);

  await slider.focus();
  await page.keyboard.press("Home");
  await expect(waits).toHaveAccessibleName(/12\.0 ms before, 12\.0 ms at/);
  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue("10");
  await expect(waits).toHaveAccessibleName(/before, – at/);
  await expect(page.getByRole("link", { name: /^Open the sessions at \d\d:\d\d$/ })).toHaveAttribute("href", /\?at=20/);
  await page.keyboard.press("End");
  await expect(page.getByRole("link", { name: "Open the sessions now" })).toBeVisible();

  await slider.click({ position: { x: 5, y: 20 } });
  await expect(waits).toHaveAccessibleName(/12\.0 ms at/);
  await button(page, /First change/).click();
  await expect(button(page, /First change/)).toHaveAttribute("aria-pressed", "true");
  // The value after the change, and only this step although another began at the same time
  await expect(slider).toHaveValue("60");
  await expect(waits).toHaveAccessibleName(/480 ms at/);
  await expect(page.getByRole("list", { name: "Changes" }).locator("[aria-pressed=true]")).toHaveCount(1);
});

test("an ended one shows its end, and offers no way to take it", async ({ page }) => {
  await page.goto(page_);
  await button(page, /A query got a worse plan/).click();
  await expect(page).toHaveURL(new RegExp(`incident=${ENDED}`));
  await expect(title(page, "A query got a worse plan")).toBeVisible();
  await expect(page.getByText("Ended, was warning")).toBeVisible();
  await expect(button(page, "Take this incident")).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Activity" })).toContainText("The incident ended");
  await expect(page.getByRole("link", { name: /^Open the sessions at/ })).toBeVisible();
});

test("says when there is no clear cause, or it couldn't be found", async ({ page }) => {
  await page.goto(`${page_}?incident=${UNCLEAR}`);
  await expect(page.getByText(/None of the causes we checked fits what was measured\. The first change was at .*: checkout-api leaves transactions open\./)).toBeVisible();
  await expect(page.getByText("Do now")).toHaveCount(0);

  await answer(page, `${api}/${OPEN}`, { ...incidentDetail(OPEN), analysis: null });
  await page.goto(`${page_}?incident=${OPEN}`);
  await expect(page.getByRole("alert").filter({ hasText: "PG Vitals couldn't read the data to show what changed" })).toBeVisible();
  await expect(page.getByText("checkout-api leaves transactions open")).toBeVisible();
});

test("can be taken and given back, and says when that fails", async ({ page }) => {
  let by: string | null = null;
  await page.route((url) => url.pathname === `${api}/${OPEN}`, (route) => {
    const detail = incidentDetail(OPEN)!;
    return route.fulfill({ json: { ...detail, incident: { ...detail.incident, acknowledgedAt: by && new Date().toISOString(), acknowledgedBy: by } } });
  });
  await answer(page, `${api}/${OPEN}/acknowledge`, { error: "This incident is over" }, 409);
  await page.goto(page_);
  await button(page, "Take this incident").click();
  await expect(page.getByRole("alert").filter({ hasText: "This incident is over" })).toBeVisible();

  await page.route((url) => url.pathname === `${api}/${OPEN}/acknowledge`, (route) => {
    by = route.request().method() === "POST" ? "boss@acme.com" : null;
    return route.fulfill({ json: {} });
  });
  await button(page, "Take this incident").click();
  await expect(page.getByText("boss@acme.com is on it. No more reminders, unless it gets worse")).toBeVisible();
  await button(page, "Give it back").click();
  await expect(button(page, "Take this incident")).toBeVisible();
});

test("notes can be added and deleted, and stay in the field when saving fails", async ({ page }) => {
  const notes = [...incidentDetail(OPEN)!.notes];
  await page.route((url) => url.pathname === `${api}/${OPEN}`, (route) => route.fulfill({ json: { ...incidentDetail(OPEN), notes } }));
  await answer(page, `${api}/${OPEN}/notes`, { error: "Broken" }, 500);
  await page.goto(page_);
  const field = page.getByRole("textbox", { name: "Note for your team" });
  const log = page.getByRole("list", { name: "Activity" });
  await expect(log).toContainText("jo@example.com");
  await expect(log.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await field.fill("Rolled back the release");
  await button(page, "Add").click();
  await expect(page.getByRole("alert").filter({ hasText: "Your note wasn't saved. Broken" })).toBeVisible();
  await expect(field).toHaveValue("Rolled back the release");

  await page.route((url) => url.pathname === `${api}/${OPEN}/notes`, (route) => {
    const note = { id: "n2", author: "boss@acme.com", body: route.request().postDataJSON().body, createdAt: new Date().toISOString(), canDelete: true };
    notes.push(note);
    return route.fulfill({ status: 201, json: { note } });
  });
  await page.route((url) => url.pathname === `${api}/${OPEN}/notes/n2`, (route) => { notes.pop(); return route.fulfill({ json: { success: true } }); });
  await button(page, "Add").click();
  await expect(log.getByRole("listitem").first()).toContainText("Rolled back the release");
  await expect(field).toHaveValue("");
  await log.getByRole("button", { name: "Delete" }).click();
  await button(page, "Keep it").click();
  await expect(log).toContainText("Rolled back the release");
  await log.getByRole("button", { name: "Delete" }).click();
  await button(page, "Delete this note").click();
  await expect(log).not.toContainText("Rolled back the release");
});

test("copies the whole incident as a report", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(page_);
  await button(page, "Copy report").click();
  await expect(button(page, "Report copied")).toBeVisible();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  for (const part of ["# 4 sessions wait for a lock", "- Database: production-primary", "**checkout-api leaves transactions open** (strong evidence)", "```sql\nSELECT pg_terminate_backend(4101);\n```", "- Average time (Orders): 12.0 ms before, 480 ms at", "jo@example.com wrote: Checkout was deployed", `incidents?incident=${OPEN}`]) {
    expect(text).toContain(part);
  }
  expect(text).not.toContain("{{");
});

test("never says that all is well when it doesn't know", async ({ page }) => {
  await answer(page, api, { error: "Broken" }, 500);
  await page.goto(page_);
  await expect(page.getByRole("alert").filter({ hasText: "Couldn't load the incidents. Broken" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Nothing went wrong")).toHaveCount(0);

  await answer(page, api, { incidents: [], complete: true });
  await button(page, "Try again").click();
  await expect(title(page, "Nothing went wrong")).toBeVisible();

  await page.goto(`${page_}?incident=gone`);
  await expect(page.getByRole("alert").filter({ hasText: "This incident doesn't exist any more" })).toBeVisible();
  await answer(page, `${api}/${OPEN}`, { error: "Broken" }, 500);
  await page.goto(`${page_}?incident=${OPEN}`);
  await expect(page.getByRole("alert").filter({ hasText: "Couldn't load this incident. Broken" })).toBeVisible({ timeout: 15_000 });
});

test("can be filtered, and a link works outside the period", async ({ page }) => {
  await page.goto(`${page_}?incident=${UNCLEAR}&range=1h`);
  await expect(title(page, "Connections are running out")).toBeVisible();
  await expect(list(page)).toHaveCount(1);
  await page.getByRole("combobox").selectOption("ended");
  await expect(page.getByText("None of the 1 incident in this period has ended.")).toBeVisible();
  await button(page, "7d").click();
  await expect(list(page)).toHaveCount(2);
  await expect(title(page, "A query got a worse plan")).toBeVisible();
});

test("is one click away from Now, All databases and an alert", async ({ page }) => {
  await page.goto(`/databases/${MOCK_DB_ID}`);
  await page.getByRole("link", { name: "Why it happens, and what changed first" }).click();
  await expect(title(page, "4 sessions wait for a lock")).toBeVisible();
  await page.goto("/");
  await page.getByRole("link", { name: "Open incident: Session 4101 is blocking 2 others" }).click();
  await expect(page).toHaveURL(new RegExp(`${page_}\\?incident=${OPEN}`));
  await page.goto(`/databases/${MOCK_DB_ID}/alerts?alert=p1`);
  await expect(page.getByRole("link", { name: "Find the cause" })).toHaveAttribute("href", `${page_}?incident=${OPEN}`);
});

test("fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(page_);
  await expect(title(page, "4 sessions wait for a lock")).toBeVisible();
  await expect(page.getByRole("slider", { name: "Moment to compare" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
