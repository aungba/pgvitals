import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { alerts, db, snapshots } from "@pgvitals/db";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { purgeOldData } from "../src/collector/retention.js";
import routes from "../src/routes/index.js";
import { clerkEmails, clerkState, verified } from "./clerk-fake.js";
import { addMonitoredDb, as, buildApp, createOrg, createUser, orgIds, removeCreatedOrgs } from "./helpers.js";

let app: FastifyInstance;
let before: Set<string>;
const DAY = 24 * 60 * 60_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;

beforeAll(async () => {
  before = await orgIds();
  app = await buildApp(routes);
});
afterEach(async () => {
  clerkState.down = false;
  vi.restoreAllMocks();
  await removeCreatedOrgs(before);
});
afterAll(() => app.close());

describe("data retention", () => {
  /** Data of 0.5, 2, 45 and 100 days old. Returns which of them are left after the purge. */
  async function setUp(values: Parameters<typeof createOrg>[1]) {
    const id = await addMonitoredDb((await createOrg("Acme", values)).id, TARGET_DB_URL);
    await db.insert(snapshots).values([0.5, 2, 45, 100].map((days) => ({
      monitoredDbId: id, timestamp: ago(days), connectionCount: Math.round(days), activeCount: 0, idleCount: 0, idleInTxnCount: 0, maxConnections: 100,
    })) as never);
    return async () =>
      (await db.select({ days: snapshots.connectionCount }).from(snapshots).where(eq(snapshots.monitoredDbId, id))).map((r) => r.days).sort((a, b) => a - b);
  }

  it("keeps what each plan promises, and 30 days during the trial", async () => {
    const free = await setUp({ planTier: "free" });
    const ended = await setUp({ planTier: "free", trialEndsAt: ago(1) });
    const trial = await setUp({ planTier: "free", trialEndsAt: ago(-10) });
    const pro = await setUp({ planTier: "pro" });
    const team = await setUp({ planTier: "team" });
    await purgeOldData(log);
    expect(await free()).toEqual([1]);
    expect(await ended()).toEqual([1]);
    expect(await trial()).toEqual([1, 2]);
    expect(await pro()).toEqual([1, 2]);
    expect(await team()).toEqual([1, 2, 45]);
  });

  it("deletes nothing when the plans can't be read", async () => {
    const team = await setUp({ planTier: "team" });
    vi.spyOn(db, "select").mockImplementationOnce(() => { throw new Error("no connection"); });
    await expect(purgeOldData(log)).rejects.toThrow("no connection");
    expect(await team()).toEqual([1, 2, 45, 100]);
  });

  it("keeps old alerts that are still open", async () => {
    const id = await addMonitoredDb((await createOrg("Acme", { planTier: "free" })).id, TARGET_DB_URL);
    const alert = { monitoredDbId: id, alertType: "idle_in_transaction", severity: "warning", firedAt: ago(5), rootCauseHint: "x" };
    await db.insert(alerts).values([{ ...alert, fingerprint: "open" }, { ...alert, fingerprint: "closed", resolvedAt: ago(4) }] as never);
    await purgeOldData(log);
    expect((await db.select().from(alerts).where(eq(alerts.monitoredDbId, id))).map((a) => a.fingerprint)).toEqual(["open"]);
  });
});

describe("team", () => {
  const members = async (user = "user_boss") => (await app.inject({ url: "/api/org/members", headers: as(user) })).json().members;
  const invite = (payload: object, user = "user_boss") =>
    app.inject({ method: "POST", url: "/api/org/members", headers: as(user), payload });

  async function setUp() {
    // Signing in without an invitation saves no address
    await app.inject({ url: "/api/org", headers: as("user_boss") });
    const { org } = (await app.inject({ url: "/api/org", headers: as("user_boss") })).json();
    await db.execute(`UPDATE organizations SET plan_tier = 'team' WHERE id = '${org.id}'`);
    clerkEmails.set("user_boss", [verified("boss@acme.com")]);
    return org.id as string;
  }

  it("shows real addresses, who is invited, and who you are", async () => {
    const orgId = await setUp();
    await createUser({ orgId, email: "ann@acme.com", clerkUserId: "user_ann", role: "admin" });
    expect((await invite({ email: " Jo@Example.com " })).statusCode).toBe(201);
    expect(await members()).toMatchObject([
      { email: "boss@acme.com", role: "owner", invited: false, you: true },
      { email: "ann@acme.com", role: "admin", invited: false, you: false },
      { email: "jo@example.com", role: "member", invited: true, you: false },
    ]);
  });

  it("still lists the team when Clerk can't be reached", async () => {
    await setUp();
    clerkState.down = true;
    expect(await members()).toMatchObject([{ email: null, role: "owner" }]);
  });

  it("tells you your own role", async () => {
    const orgId = await setUp();
    await createUser({ orgId, email: "ann@acme.com", clerkUserId: "user_ann", role: "member" });
    const roleOf = async (user: string) => (await app.inject({ url: "/api/org", headers: as(user) })).json().role;
    expect(await roleOf("user_boss")).toBe("owner");
    expect(await roleOf("user_ann")).toBe("member");
  });

  it("refuses a second owner and something that is no address", async () => {
    await setUp();
    expect((await invite({ email: "jo@example.com", role: "owner" })).statusCode).toBe(400);
    expect((await invite({ email: "jo" })).json().error).toBe("This is not an email address");
    expect(await members()).toHaveLength(1);
  });
});

describe("trying a connection", () => {
  const test = (connectionString?: string) =>
    app.inject({ method: "POST", url: "/api/databases/validate", headers: as("user_boss"), payload: { connectionString } });

  it("says what the server has and what the user may do", async () => {
    const { details } = (await test(TARGET_DB_URL)).json();
    expect(details).toMatchObject({
      maxConnections: 37,
      user: "e2e",
      access: { canSeeSessions: true, queryStats: true, queryStatsError: null, hypopg: false },
    });
    expect(details.version).toMatch(/^\d+(\.\d+)?$/);
  });

  it("tells a user without rights from one with the role we ask for", async () => {
    const admin = postgres(TARGET_DB_URL, { max: 1, onnotice: () => {} });
    const url = TARGET_DB_URL.replace("e2e:e2e@", "setup_test:pw@");
    try {
      await admin`CREATE ROLE setup_test LOGIN PASSWORD 'pw'`;
      expect((await test(url)).json().details.access).toMatchObject({ canSeeSessions: false });
      await admin`GRANT pg_monitor TO setup_test`;
      expect((await test(url)).json().details.access).toMatchObject({ canSeeSessions: true, queryStats: true });
    } finally {
      await admin`DROP ROLE setup_test`;
      await admin.end();
    }
  });

  it.each([
    ["", "Enter the address of the database"],
    ["mysql://x", "The address must start with postgresql://"],
    [TARGET_DB_URL.replace("e2e:e2e@", "e2e:wrong@"), /password authentication failed/],
    ["postgresql://a:b@[bad", /.+/],
  ])("explains why %s can't be used", async (address, message) => {
    const res = await test(address);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(message);
  });
});
