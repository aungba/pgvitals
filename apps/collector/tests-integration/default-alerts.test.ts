import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alertRules, db, monitoredDatabases, type organizations } from "@pgvitals/db";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import alertRoutes from "../src/routes/alerts.js";
import databaseRoutes from "../src/routes/databases.js";
import { addMonitoredDb, as, buildApp, createOrg, createUser, orgIds, removeCreatedOrgs } from "./helpers.js";

const RECOMMENDED = {
  idle_in_transaction: 300, connection_hog: 70, blocking_chain: 30, connection_exhaustion: 80, monitoring_failure: 3,
  plan_regression: 1, replication_lag: 30, wal_retention_risk: 250, lock_queue_storm: 5,
};
const PAGERDUTY = { pagerduty: { routingKey: "key-1" } };
const SLACK = { slack: { webhookUrl: "https://hooks.slack.test/1" } };

let before: Set<string>;
let app: FastifyInstance;
let orgId: string;
let dbId: string;
let headers: Record<string, string>;

async function signUp(values: Partial<typeof organizations.$inferInsert> = {}, role: "owner" | "member" = "owner") {
  const org = await createOrg("Defaults", values);
  await createUser({ orgId: org.id, email: `${org.id}@example.com`, clerkUserId: `user_${org.id}`, role });
  return { orgId: org.id, headers: as(`user_${org.id}`) };
}
const send = (method: "GET" | "POST" | "PUT", path: string, payload?: object, as = headers) =>
  app.inject({ method, url: `/api/databases${path}`, headers: as, ...(method === "GET" ? {} : { payload: payload ?? {} }) });
const rulesOf = (id = dbId) => db.select().from(alertRules).where(eq(alertRules.monitoredDbId, id));
const thresholds = async (id = dbId) =>
  Object.fromEntries((await rulesOf(id)).filter((r) => r.enabled).map((r) => [r.alertType, r.thresholdValue]));

beforeAll(async () => {
  before = await orgIds();
  app = await buildApp(alertRoutes, databaseRoutes);
});
beforeEach(async () => {
  ({ orgId, headers } = await signUp());
  dbId = await addMonitoredDb(orgId, TARGET_DB_URL);
});
afterAll(async () => {
  await app.close();
  await removeCreatedOrgs(before);
});

describe("adding a database", () => {
  const add = (as: Record<string, string>) => send("POST", "", { name: "new", connectionString: TARGET_DB_URL }, as);

  it.each([
    ["a paid plan", { planTier: "pro" as const }, RECOMMENDED],
    ["a trial", { planTier: "free" as const, trialEndsAt: new Date(Date.now() + 86_400_000) }, RECOMMENDED],
    ["the Free plan, which has no alerts", { planTier: "free" as const }, {}],
  ])("turns on the recommended alerts on %s", async (_name, plan, expected) => {
    const res = await add((await signUp(plan)).headers);
    expect(res.statusCode).toBe(201);
    expect(await thresholds(res.json().database.id)).toEqual(expected);
  });

  it("leaves no database behind when its alerts can't be created", async () => {
    const { orgId, headers } = await signUp();
    await db.execute(sql`CREATE FUNCTION fail_rule() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE 'no'; END $$`);
    await db.execute(sql`CREATE TRIGGER fail_rule BEFORE INSERT ON alert_rules FOR EACH ROW EXECUTE FUNCTION fail_rule()`);
    try {
      expect((await add(headers)).statusCode).toBe(500);
    } finally {
      await db.execute(sql`DROP FUNCTION fail_rule CASCADE`);
    }
    expect(await db.select().from(monitoredDatabases).where(eq(monitoredDatabases.orgId, orgId))).toEqual([]);
  });
});

describe("turning on the recommended alerts", () => {
  const turnOn = (as = headers) => send("POST", `/${dbId}/alert-rules/recommended`, {}, as);

  it("adds what is missing and leaves existing rules alone", async () => {
    await db.insert(alertRules).values([
      { monitoredDbId: dbId, alertType: "connection_hog", thresholdValue: 55, channels: PAGERDUTY },
      { monitoredDbId: dbId, alertType: "blocking_chain", thresholdValue: 30, enabled: false },
    ]);
    expect((await turnOn()).statusCode).toBe(200);
    const { blocking_chain: _off, ...on } = RECOMMENDED;
    expect(await thresholds()).toEqual({ ...on, connection_hog: 55 });
    const rules = await rulesOf();
    expect(rules).toHaveLength(9);
    // New rules notify the channels this database already uses
    expect(rules.find((r) => r.alertType === "monitoring_failure")!.channels).toEqual(PAGERDUTY);
  });

  it("creates no duplicates when two requests arrive together", async () => {
    // Hold the database row until all three wait for it, so that they really overlap.
    // Counted outside the transaction, where pg_stat_activity would not refresh
    let responses!: ReturnType<typeof turnOn>[];
    await db.transaction(async (tx) => {
      await tx.select().from(monitoredDatabases).where(eq(monitoredDatabases.id, dbId)).for("update");
      responses = [turnOn(), turnOn(), turnOn()].map((r) => Promise.resolve(r));
      await expect
        .poll(async () => {
          const [row] = await db.execute(
            sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
          );
          return row.n;
        }, { timeout: 5000 })
        .toBe(3);
    });
    expect((await Promise.all(responses)).map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(await rulesOf()).toHaveLength(9);
  });

  it("is refused for members and on the Free plan", async () => {
    for (const who of [await signUp({}, "member"), await signUp({ planTier: "free" })]) {
      dbId = await addMonitoredDb(who.orgId, TARGET_DB_URL);
      expect((await turnOn(who.headers)).statusCode).toBe(403);
      expect((await send("PUT", `/${dbId}/alert-channels`, { channels: SLACK }, who.headers)).statusCode).toBe(403);
      expect(await rulesOf()).toEqual([]);
    }
  });

  it("the page can read the defaults", async () => {
    const { defaults } = (await send("GET", `/${dbId}/alert-rules`)).json();
    const recommended = defaults.filter((d: any) => d.recommended).map((d: any) => [d.alertType, d.thresholdValue]);
    expect(Object.fromEntries(recommended)).toEqual(RECOMMENDED);
    expect(defaults.filter((d: any) => !d.recommended).map((d: any) => d.alertType).sort()).toEqual([
      "connection_spike", "cpu_pressure", "replication_slot_stalled",
    ]);
  });
});

describe("channels", () => {
  const setChannels = (channels: unknown) => send("PUT", `/${dbId}/alert-channels`, { channels: channels as object });
  const read = async () => (await send("GET", `/${dbId}/alert-rules`)).json();

  it("apply to every rule of the database, and to later ones", async () => {
    const other = await addMonitoredDb(orgId, TARGET_DB_URL);
    await db.insert(alertRules).values({ monitoredDbId: other, alertType: "connection_hog", thresholdValue: 70 });
    await send("POST", `/${dbId}/alert-rules/recommended`);
    expect((await setChannels({ ...SLACK, ...PAGERDUTY })).statusCode).toBe(200);
    await send("POST", `/${dbId}/alert-rules`, { alertType: "connection_spike", thresholdValue: 50 });

    const rules = await rulesOf();
    expect(rules).toHaveLength(10);
    for (const r of rules) expect(r.channels).toEqual({ ...SLACK, ...PAGERDUTY });
    expect((await rulesOf(other))[0].channels).toEqual({});

    expect((await setChannels({})).statusCode).toBe(200);
    for (const r of await rulesOf()) expect(r.channels).toEqual({});
  });

  it("saving a rule keeps them", async () => {
    await send("POST", `/${dbId}/alert-rules/recommended`);
    await setChannels(PAGERDUTY);
    await send("POST", `/${dbId}/alert-rules`, { alertType: "connection_hog", thresholdValue: 60 });
    const hog = (await rulesOf()).find((r) => r.alertType === "connection_hog")!;
    expect(hog).toMatchObject({ thresholdValue: 60, channels: PAGERDUTY });
  });

  it("are reported together when older rules have different ones", async () => {
    await db.insert(alertRules).values([
      { monitoredDbId: dbId, alertType: "connection_hog", thresholdValue: 70, channels: SLACK },
      {
        monitoredDbId: dbId, alertType: "connection_exhaustion", thresholdValue: 80, updatedAt: new Date(0),
        channels: { slack: { webhookUrl: "https://hooks.slack.test/old" } },
      },
      { monitoredDbId: dbId, alertType: "blocking_chain", thresholdValue: 30, channels: PAGERDUTY },
    ]);
    expect(await read()).toMatchObject({ channels: { ...SLACK, ...PAGERDUTY }, channelsDiffer: true });
    await setChannels(SLACK);
    expect(await read()).toMatchObject({ channels: SLACK, channelsDiffer: false });
  });

  it("must be known ones, and need a rule to belong to", async () => {
    expect((await setChannels(SLACK)).statusCode).toBe(409);
    await send("POST", `/${dbId}/alert-rules/recommended`);
    for (const bad of [null, "slack", [], { fax: {} }]) expect((await setChannels(bad)).statusCode).toBe(400);
  });
});
