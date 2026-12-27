import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alertRules, alerts, db, monitoredDatabases, type organizations } from "@pgvitals/db";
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
/** How a channel that was saved by the app is stored. */
const on = (channels: object) => Object.fromEntries(Object.entries(channels).map(([name, c]) => [name, { enabled: true, ...c }]));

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
    for (const [who, access] of [[await signUp({}, "member"), "view"], [await signUp({ planTier: "free" }), "plan"]] as const) {
      dbId = await addMonitoredDb(who.orgId, TARGET_DB_URL);
      expect((await send("GET", `/${dbId}/alert-rules`, undefined, who.headers)).json().access).toBe(access);
      expect((await turnOn(who.headers)).statusCode).toBe(403);
      expect((await send("PUT", `/${dbId}/alert-channels`, { channels: SLACK }, who.headers)).statusCode).toBe(403);
      expect(await rulesOf()).toEqual([]);
    }
  });

  it("the page can read the defaults", async () => {
    const { defaults, access } = (await send("GET", `/${dbId}/alert-rules`)).json();
    expect(access).toBe("edit");
    const recommended = defaults.filter((d: any) => d.recommended).map((d: any) => [d.alertType, d.thresholdValue]);
    expect(Object.fromEntries(recommended)).toEqual(RECOMMENDED);
    expect(defaults.filter((d: any) => !d.recommended).map((d: any) => d.alertType).sort()).toEqual([
      "connection_spike", "cpu_pressure", "pool_exhaustion", "replication_slot_stalled",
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
    for (const r of rules) expect(r.channels).toEqual(on({ ...SLACK, ...PAGERDUTY }));
    expect((await rulesOf(other))[0].channels).toEqual({});

    expect((await setChannels({})).statusCode).toBe(200);
    for (const r of await rulesOf()) expect(r.channels).toEqual({});
  });

  it("saving a rule keeps them", async () => {
    await send("POST", `/${dbId}/alert-rules/recommended`);
    await setChannels(PAGERDUTY);
    await send("POST", `/${dbId}/alert-rules`, { alertType: "connection_hog", thresholdValue: 60 });
    const hog = (await rulesOf()).find((r) => r.alertType === "connection_hog")!;
    expect(hog).toMatchObject({ thresholdValue: 60, channels: on(PAGERDUTY) });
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
    expect(await read()).toMatchObject({
      channels: { slack: { enabled: true, saved: ["webhookUrl"] }, pagerduty: { enabled: true, saved: ["routingKey"] } },
      channelsDiffer: true,
    });
    await setChannels(SLACK);
    const after = await read();
    expect(after.channels).toEqual({ slack: { enabled: true, saved: ["webhookUrl"] } });
    expect(after.channelsDiffer).toBe(false);
  });

  it("must be known ones, and need a rule to belong to", async () => {
    expect((await setChannels(SLACK)).statusCode).toBe(409);
    await send("POST", `/${dbId}/alert-rules/recommended`);
    for (const bad of [null, "slack", [], { fax: {} }, { slack: "x" }, { slack: {} }, { slack: { webhookUrl: "ftp://x" } }]) {
      expect((await setChannels(bad)).statusCode).toBe(400);
    }
  });

  const EMAIL = {
    smtpHost: "smtp.test", smtpPort: 587, smtpUser: "me@smtp.test", smtpPass: "pass-secret", useTls: true,
    fromAddress: "alerts@smtp.test", toAddresses: ["ops@smtp.test"],
  };
  const ALL = {
    slack: { webhookUrl: "https://hooks.slack.test/url-secret" },
    teams: { webhookUrl: "https://teams.test/url-secret" },
    pagerduty: { routingKey: "key-secret" },
    webhook: { url: "https://hook.test/url-secret", secret: "sign-secret" },
    email: EMAIL,
  };

  it("never send their secrets to the browser", async () => {
    await send("POST", `/${dbId}/alert-rules/recommended`);
    const answers = [
      await setChannels(ALL),
      await send("GET", `/${dbId}/alert-rules`),
      await send("POST", `/${dbId}/alert-rules/recommended`),
      await send("POST", `/${dbId}/alert-rules`, { alertType: "connection_hog", thresholdValue: 60 }),
      await send("POST", `/${dbId}/alert-rules`, { alertType: "connection_spike", thresholdValue: 60 }),
      await send("PUT", `/${dbId}/alert-rules/${(await rulesOf())[0].id}`, { enabled: false }),
    ];
    for (const a of answers) {
      expect(a.statusCode).toBeLessThan(300);
      expect(a.body).not.toContain("-secret");
    }
    expect((await read()).channels.email).toEqual({
      ...EMAIL, smtpPass: undefined, enabled: true, saved: ["smtpPass"],
    });
  });

  it("keep a saved secret that isn't sent again, also while they are off", async () => {
    await send("POST", `/${dbId}/alert-rules/recommended`);
    await setChannels(ALL);
    const { smtpPass: _hidden, ...email } = EMAIL;
    const res = await setChannels({
      slack: {}, teams: { webhookUrl: "https://teams.test/new" }, webhook: { url: "", secret: null }, email: { ...email, enabled: false },
    });
    expect(res.statusCode).toBe(200);
    expect((await rulesOf())[0].channels).toEqual({
      slack: { enabled: true, ...ALL.slack },
      teams: { enabled: true, webhookUrl: "https://teams.test/new" },
      webhook: { enabled: true, url: ALL.webhook.url },
      email: { ...EMAIL, enabled: false },
    });
  });

  it("don't send a saved password to another mail server", async () => {
    await send("POST", `/${dbId}/alert-rules/recommended`);
    await setChannels({ email: EMAIL });
    const { smtpPass: _hidden, ...email } = EMAIL;
    for (const change of [{ smtpHost: "evil.test" }, { smtpUser: "other@smtp.test" }]) {
      const moved = { ...email, ...change };
      expect((await setChannels({ email: moved })).json().error).toMatch(/password again/);
      expect((await send("POST", `/${dbId}/alert-rules/test`, { channel: "email", config: moved })).json().error).toMatch(/password again/);
    }
    expect((await setChannels({ email: { ...email, toAddresses: ["not an address"] } })).statusCode).toBe(400);
  });
});

describe("testing a channel", () => {
  const received: Array<{ url: string; body: string; signature: string | undefined }> = [];
  let status = 200;
  let url: string;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push({ url: req.url!, body, signature: req.headers["x-pgvitals-signature"] as string });
      res.writeHead(status).end();
    });
  });
  const test = (channel: string, config?: object, as = headers) => send("POST", `/${dbId}/alert-rules/test`, { channel, config }, as);

  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  beforeEach(() => {
    received.length = 0;
    status = 200;
  });
  afterAll(() => void server.close());

  it("uses new settings, or the saved ones", async () => {
    for (const channel of ["slack", "teams"]) {
      expect((await test(channel, { webhookUrl: `${url}/${channel}` })).json()).toEqual({ success: true });
    }
    await send("POST", `/${dbId}/alert-rules/recommended`);
    await send("PUT", `/${dbId}/alert-channels`, { channels: { webhook: { url: `${url}/saved`, secret: "s" } } });
    expect((await test("webhook")).json()).toEqual({ success: true });
    expect(received.map((r) => r.url)).toEqual(["/slack", "/teams", "/saved"]);
    expect(received[2].signature).toMatch(/^sha256=/);
    for (const r of received) expect(r.body).toContain("test-db");
  });

  it("says why it failed", async () => {
    status = 404;
    for (const channel of ["slack", "teams"]) {
      const res = await test(channel, { webhookUrl: url });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toContain("404");
    }
    expect((await test("webhook", { url: "http://127.0.0.1:1" })).json().error).toMatch(/Couldn't reach/);
    expect((await test("slack")).json().error).toBe("Enter the Slack webhook URL");
    expect((await test("fax", {})).statusCode).toBe(400);
  });

  it("is refused for members", async () => {
    const member = await signUp({}, "member");
    dbId = await addMonitoredDb(member.orgId, TARGET_DB_URL);
    expect((await test("slack", { webhookUrl: url }, member.headers)).statusCode).toBe(403);
    expect(received).toEqual([]);
  });
});

describe("the alert list", () => {
  it("comes in pages, and gives one alert by its id", async () => {
    const at = new Date();
    await db.insert(alerts).values(
      Array.from({ length: 5 }, (_, i) => ({
        monitoredDbId: dbId, alertType: "connection_spike" as const, severity: "warning" as const, fingerprint: `f${i}`,
        firedAt: at, resolvedAt: i < 4 ? at : null,
      }))
    );
    const page = async (query: string) => (await send("GET", `/${dbId}/alerts?${query}`)).json();
    const [first, second] = [await page("status=resolved&limit=3"), await page("status=resolved&limit=3&offset=3")];
    expect([first.total, first.alerts.length, second.alerts.length]).toEqual([4, 3, 1]);
    expect(new Set([...first.alerts, ...second.alerts].map((a: any) => a.id)).size).toBe(4);

    const { alerts: [open] } = await page("status=active");
    expect((await send("GET", `/${dbId}/alerts/${open.id}`)).json().alert.id).toBe(open.id);
    expect((await send("GET", `/${dbId}/alerts/nonsense`)).statusCode).toBe(404);
    const other = await addMonitoredDb(orgId, TARGET_DB_URL);
    expect((await send("GET", `/${other}/alerts/${open.id}`)).statusCode).toBe(404);
  });
});

it("a cooldown must be a whole number of minutes", async () => {
  await send("POST", `/${dbId}/alert-rules/recommended`);
  const [rule] = await rulesOf();
  for (const cooldownMinutes of [0, 1.5, "x", 20_000]) {
    expect((await send("POST", `/${dbId}/alert-rules`, { alertType: "connection_hog", thresholdValue: 60, cooldownMinutes })).statusCode).toBe(400);
    expect((await send("PUT", `/${dbId}/alert-rules/${rule.id}`, { cooldownMinutes })).statusCode).toBe(400);
  }
});
