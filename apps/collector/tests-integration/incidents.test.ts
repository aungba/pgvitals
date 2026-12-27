import { and, desc, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { alertRules, alerts, db, incidentNotes, incidents, schemaSnapshots, snapshots } from "@pgvitals/db";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { evaluateAlerts, evaluateHintsForDb } from "../src/alerting/engine.js";
import { collectSnapshot } from "../src/collector/connection-collector.js";
import { collectPlanSnapshots } from "../src/collector/plan-regression-collector.js";
import { collectQueryStats } from "../src/collector/query-stats-collector.js";
import { collectReplicationSlots } from "../src/collector/replication-slot-collector.js";
import { purgeOldData } from "../src/collector/retention.js";
import { evaluateRules, type GeneratedHint } from "../src/collector/rules-engine.js";
import { collectSchemaDiff } from "../src/collector/schema-diff-collector.js";
import { collectVacuumHealth } from "../src/collector/vacuum-health-collector.js";
import { trackProblems } from "../src/incidents/track.js";
import { globalClientPool } from "../src/lib/client-pool.js";
import { problemsAt } from "../src/lib/problems.js";
import { closeRedis } from "../src/lib/redis.js";
import incidentRoutes from "../src/routes/incidents.js";
import { clerkEmails, verified } from "./clerk-fake.js";
import { addMonitoredDb, as, buildApp, createOrg, createUser, log, orgIds, removeCreatedOrgs } from "./helpers.js";

/* Real PostgreSQL, real checks and real outages. Only the clock runs faster */

const MINUTE = 60_000;
const target = postgres(TARGET_DB_URL, { max: 1, onnotice: () => {}, connection: { application_name: "admin" } });
let before: Set<string>;
let app: FastifyInstance;
let dbId: string;
let orgId: string;
let sent: Record<string, any>[];

const emailOf = (role: string) => `${role}-${orgId}@example.com`;

async function signUp(planTier: "free" | "pro" | "team" = "team") {
  orgId = (await createOrg("Incidents", { planTier })).id;
  for (const role of ["owner", "admin", "member"] as const) {
    await createUser({ orgId, email: emailOf(role), clerkUserId: `user_${role}_${orgId}`, role });
    clerkEmails.set(`user_${role}_${orgId}`, [verified(emailOf(role))]);
  }
  dbId = await addMonitoredDb(orgId, TARGET_DB_URL);
}
const send = (method: "GET" | "POST" | "DELETE", path = "", role = "owner", payload?: object) =>
  app.inject({ method, url: `/api/databases/${dbId}/incidents${path}`, headers: as(`user_${role}_${orgId}`), payload });
const list = async (status = "") =>
  (await send("GET", `?${new URLSearchParams({ from: new Date(Date.now() - 120 * MINUTE).toISOString(), ...(status && { status }) })}`)).json().incidents;
const detail = async (id: string) => (await send("GET", `/${id}`)).json();
const alertOn = (alertType: string, thresholdValue: number) =>
  db.insert(alertRules).values({ monitoredDbId: dbId, alertType: alertType as never, thresholdValue, channels: { webhook: { url: "https://hook.example.com" } } });
const pass = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE);
const check = async () => {
  const result = await collectSnapshot(dbId, log);
  await evaluateAlerts(result, await evaluateRules(result, log), log);
};
const hint = (ruleType: string, metadata = {}, severity: GeneratedHint["severity"] = "warning"): GeneratedHint => ({ ruleType, severity, title: ruleType, description: ruleType, metadata });

beforeAll(async () => {
  before = await orgIds();
  app = await buildApp(incidentRoutes);
});
beforeEach(async () => {
  await signUp();
  sent = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => { sent.push(JSON.parse(init.body as string)); return new Response("ok"); });
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
afterAll(async () => {
  await app.close();
  await removeCreatedOrgs(before);
  await target.end();
  await globalClientPool.closeAll();
  await closeRedis();
});

describe("real outages", () => {
  it("stuck transactions that block others and use up the connections are one incident, with its cause", async () => {
    await target.unsafe("DROP TABLE IF EXISTS incident_orders; CREATE TABLE incident_orders (id int PRIMARY KEY, n int); INSERT INTO incident_orders SELECT i, 0 FROM generate_series(1, 50) i");
    await alertOn("idle_in_transaction", 5);
    await alertOn("connection_exhaustion", 50);
    await alertOn("blocking_chain", 3);
    const clients: postgres.Sql[] = [];
    const connect = (name: string) => {
      const c = postgres(TARGET_DB_URL, { max: 1, onnotice: () => {}, connection: { application_name: name } });
      clients.push(c);
      return c;
    };
    try {
      const shop = Array.from({ length: 4 }, () => connect("storefront"));
      await Promise.all(shop.map((c) => c`SELECT 1`));
      vi.setSystemTime(Date.now() - 65 * MINUTE);
      for (let i = 0; i < 60; i++) { await check(); pass(1); }
      expect(await list()).toEqual([]);

      // A new version of the worker forgets to commit
      const workers = Array.from({ length: 16 }, () => connect("orders-worker"));
      for (const [i, w] of workers.entries()) {
        await w.unsafe("BEGIN");
        await w.unsafe(`UPDATE incident_orders SET n = n + 1 WHERE id = ${i + 1}`);
      }
      const waiting = shop.map((c) => c.unsafe("UPDATE incident_orders SET n = 5 WHERE id = 1").execute().catch(() => null));
      await new Promise((r) => setTimeout(r, 6_500));
      for (let i = 0; i < 5; i++) { await check(); pass(1); }

      const [incident, ...others] = await list();
      expect(others).toEqual([]);
      expect(incident).toMatchObject({ kind: "sessions", endedAt: null, title: expect.stringMatching(/running out|wait for a lock/) });
      expect(incident.problems.sort()).toEqual(expect.arrayContaining(["blocking_chain_long", "connection_exhaustion", "idle_in_transaction_long"]));
      expect(incident.cause).toMatchObject({ title: "orders-worker leaves transactions open", strength: "strong" });
      // 16 stuck transactions, waiting sessions and connections: one message, with the cause
      expect(sent.filter((s) => s.incident.reason === "new")).toHaveLength(1);
      expect(sent[0].incident).toMatchObject({ id: incident.id, likely_cause: { title: "orders-worker leaves transactions open" } });
      expect((await db.select().from(alerts).where(eq(alerts.monitoredDbId, dbId))).every((a) => a.incidentId === incident.id)).toBe(true);

      // Each problem on Now leads to it, also one without an alert
      const [latest] = await db.select().from(snapshots).where(eq(snapshots.monitoredDbId, dbId)).orderBy(desc(snapshots.timestamp)).limit(1);
      const problems = await problemsAt(dbId, latest);
      expect(problems.some((p) => p.since === null)).toBe(true);
      expect([...new Set(problems.map((p) => p.incidentId))]).toEqual([incident.id]);
      expect(await problemsAt(dbId, latest, latest.timestamp)).toEqual(problems);

      const { analysis } = await detail(incident.id);
      expect(analysis.steps[0]).toMatchObject({ role: "first" });
      expect(analysis.steps.map((s: any) => s.text)).toEqual(expect.arrayContaining(["orders-worker leaves transactions open", "Sessions wait for a lock"]));
      const verdicts = Object.fromEntries(analysis.causes.map((c: any) => [c.id, c.verdict]));
      expect(verdicts).toMatchObject({ "open_transactions orders-worker": "likely", other_databases: "ruled_out" });
      expect(analysis.lanes.find((l: any) => l.key === "open orders-worker")).toMatchObject({ before: 0, changedAt: expect.any(Number) });

      // The SQL from the page ends exactly these sessions, and the others go on
      const { sql } = analysis.cause.now;
      const ended = await target.unsafe(sql.replace("interval '1 minute'", "interval '1 second'"));
      expect(ended).toHaveLength(16);
      await Promise.all(waiting);
      await check();
      expect((await list())[0].endedAt).toBeNull();
      pass(6);
      await check();
      const [over] = await list();
      expect(over).toMatchObject({ id: incident.id, cause: { title: "orders-worker leaves transactions open" } });
      expect(over.endedAt).not.toBeNull();
      const after = await detail(incident.id);
      expect(after.analysis.cause.now).toBeUndefined();
      expect(after.incident.activity.at(-1).kind).toBe("ended");
      expect(await list("open")).toEqual([]);
    } finally {
      await Promise.all(clients.map((c) => c.end({ timeout: 0 }).catch(() => {})));
      await target.unsafe("DROP TABLE IF EXISTS incident_orders");
    }
  }, 90_000);

  it("a dropped index is the cause of a worse plan, and comes back with the SQL of the page", async () => {
    await target.unsafe(`
      DROP TABLE IF EXISTS incident_items; CREATE TABLE incident_items (id int PRIMARY KEY, code int, pad text);
      INSERT INTO incident_items SELECT i, i, repeat('x', 200) FROM generate_series(1, 60000) i;
      CREATE INDEX incident_items_code ON incident_items (code); ANALYZE incident_items; SELECT pg_stat_statements_reset()`);
    const five = async () => {
      for (let i = 0; i < 60; i++) await target.unsafe("SELECT pad FROM incident_items WHERE code = $1", [i]);
      await collectQueryStats(dbId, log);
      await collectVacuumHealth(dbId, log);
      await collectSchemaDiff(dbId, log);
      const plans = await collectPlanSnapshots(dbId, log);
      await evaluateHintsForDb(dbId, plans!.hints, log, { source: "plans", keepOpen: plans!.unchecked });
    };
    try {
      vi.setSystemTime(Date.now() - 45 * MINUTE);
      for (let i = 0; i < 7; i++) { await five(); pass(5); }
      const [stored] = await db.select({ n: db.$count(schemaSnapshots, eq(schemaSnapshots.monitoredDbId, dbId)) }).from(schemaSnapshots).limit(1);
      expect(stored.n).toBe(1);
      expect(await list()).toEqual([]);

      await target.unsafe("DROP INDEX incident_items_code");
      await five();
      pass(5);
      await five();
      const found = await list();
      expect(found).toMatchObject([{ kind: "plan", title: "A query got a worse plan", cause: { title: "Its index was dropped", strength: "strong" } }]);
      const { analysis } = await detail(found[0].id);
      expect(analysis.steps.map((s: any) => s.text)).toContain("incident_items_code was dropped");

      await target.unsafe(analysis.cause.now.sql);
      pass(5);
      await five();
      expect(await list("open")).toEqual([]);

      // Plans and queries are part of what Free doesn't have
      await db.execute(`UPDATE organizations SET plan_tier = 'free' WHERE id = '${orgId}'`);
      expect(await list()).toEqual([]);
      expect((await send("GET", `/${found[0].id}`)).statusCode).toBe(404);
    } finally {
      await target.unsafe("DROP TABLE IF EXISTS incident_items");
    }
  }, 90_000);

  it("a slot without a reader is found without an alert", async () => {
    await target.unsafe("SELECT pg_create_physical_replication_slot('incident_slot', true)");
    const slots = async () => evaluateHintsForDb(dbId, (await collectReplicationSlots(dbId, log))!, log, { source: "slots" });
    // The server can have slots of its own
    const mine = async () => (await list()).find((i: any) => i.title.endsWith("incident_slot"));
    try {
      await slots();
      expect(await mine()).toBeUndefined();
      pass(5);
      await slots();
      const incident = await mine();
      expect(incident).toMatchObject({ kind: "slot", title: "Nothing reads from incident_slot", cause: { title: "The reader of incident_slot is not connected" } });
      expect(sent).toEqual([]);
      const { analysis } = await detail(incident.id);
      await target.unsafe(analysis.cause.now.sql);
      pass(5);
      await slots();
      expect((await mine()).endedAt).not.toBeNull();
    } finally {
      await target.unsafe("SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots WHERE slot_name = 'incident_slot'");
    }
  });
});

describe("what is one incident", () => {
  const connections = (...hints: GeneratedHint[]) => trackProblems(dbId, hints, new Set(), { source: "connections" });
  const stuck = hint("idle_in_transaction_long", { pid: 1 });

  it("a problem seen once isn't one, and leaves nothing behind", async () => {
    await connections(stuck);
    expect(await list()).toEqual([]);
    await connections();
    expect(await db.select().from(incidents).where(eq(incidents.monitoredDbId, dbId))).toEqual([]);
  });

  it("starts when it was first seen, and ends when it was last seen", async () => {
    const start = Date.now();
    await connections(stuck);
    pass(1);
    await connections(stuck);
    pass(2);
    await connections();
    pass(5);
    await connections();
    expect((await list()).map((i: any) => [Date.parse(i.startedAt) - start, Date.parse(i.endedAt) - start])).toEqual([[0, MINUTE]]);
  });

  it("goes on when a problem is back within 5 minutes, or when a check fails", async () => {
    await connections(stuck);
    await connections(stuck);
    pass(4);
    await connections();
    await connections(stuck);
    pass(30);
    // Failed: nothing is known about the sessions
    await trackProblems(dbId, [], new Set());
    expect(await list()).toMatchObject([{ endedAt: null }]);
  });

  it("only its own check says that a problem is gone", async () => {
    await connections(stuck);
    await connections(stuck);
    pass(10);
    await trackProblems(dbId, [], new Set(), { source: "slots" });
    expect(await list("open")).toHaveLength(1);
  });

  it("unrelated problems stay apart, related ones don't", async () => {
    const all = [stuck, hint("connection_exhaustion"), hint("plan_regression", { queryid: 1 }), hint("plan_regression", { queryid: 2 }), hint("replication_lag", { replica_name: "r1" })];
    await trackProblems(dbId, all, new Set());
    await trackProblems(dbId, all, new Set());
    expect((await list()).map((i: any) => i.kind).sort()).toEqual(["plan", "plan", "replica", "sessions"]);
  });

  it("two checks at the same time make one", async () => {
    await Promise.all(Array.from({ length: 6 }, (_, i) => trackProblems(dbId, [i % 2 ? stuck : hint("pool_exhaustion", { pool_name: "p" })], new Set(["idle_in_transaction_long", "pool_exhaustion"]))));
    expect(await list()).toMatchObject([{ problems: expect.arrayContaining(["idle_in_transaction_long", "pool_exhaustion"]) }]);
  });

  it("can't be reached says why, and ends with the next check that works", async () => {
    const failed = hint("monitoring_failure", { last_error: "connect ECONNREFUSED 10.0.0.1:5432" }, "critical");
    await evaluateHintsForDb(dbId, [failed], log);
    await evaluateHintsForDb(dbId, [failed], log);
    expect(await list()).toMatchObject([{ kind: "unreachable", cause: { title: "PostgreSQL doesn't run, or listens on another port" } }]);
    pass(6);
    await check();
    expect((await list())[0].endedAt).not.toBeNull();
  });
});

describe("the team", () => {
  const open = async () => {
    await trackProblems(dbId, [hint("connection_exhaustion")], new Set(["connection_exhaustion"]));
    return (await list())[0].id as string;
  };

  it("acknowledges, and undoes it", async () => {
    const id = await open();
    expect((await send("POST", `/${id}/acknowledge`, "member")).json().incident).toMatchObject({ acknowledgedBy: emailOf("member") });
    await send("POST", `/${id}/acknowledge`, "admin");
    expect((await list())[0].acknowledgedBy).toBe(emailOf("member"));
    expect((await send("DELETE", `/${id}/acknowledge`)).json().incident.acknowledgedAt).toBeNull();
    expect((await detail(id)).incident.activity.map((a: any) => [a.kind, a.text])).toEqual([
      ["opened", undefined], ["acknowledged", emailOf("member")], ["unacknowledged", emailOf("owner")],
    ]);
    await db.update(incidents).set({ endedAt: new Date() }).where(eq(incidents.id, id));
    expect((await send("POST", `/${id}/acknowledge`)).statusCode).toBe(409);
  });

  it("writes notes. Members delete their own, owners and admins all", async () => {
    const id = await open();
    const write = async (role: string, body: unknown) => send("POST", `/${id}/notes`, role, { body });
    expect((await write("member", "  ")).statusCode).toBe(400);
    expect((await write("member", 5)).statusCode).toBe(400);
    expect((await write("member", "x".repeat(4001))).statusCode).toBe(400);
    const mine = (await write("member", " Rolled back 2.41 ")).json().note;
    expect(mine).toMatchObject({ author: emailOf("member"), body: "Rolled back 2.41", canDelete: true });
    const boss = (await write("owner", "Thanks")).json().note;
    const seen = (await send("GET", `/${id}`, "member")).json().notes;
    expect(seen.map((n: any) => [n.body, n.canDelete])).toEqual([["Rolled back 2.41", true], ["Thanks", false]]);
    expect((await send("DELETE", `/${id}/notes/${boss.id}`, "member")).statusCode).toBe(403);
    expect((await send("DELETE", `/${id}/notes/${mine.id}`, "admin")).statusCode).toBe(200);
    expect((await send("DELETE", `/${id}/notes/${mine.id}`, "admin")).statusCode).toBe(404);
  });

  it("never sees or changes incidents of others, not even through its own database", async () => {
    const id = await open();
    const note = (await send("POST", `/${id}/notes`, "owner", { body: "secret" })).json().note.id;
    await signUp();
    for (const [method, path] of [["GET", ""], ["POST", "/acknowledge"], ["DELETE", "/acknowledge"], ["POST", "/notes"], ["DELETE", `/notes/${note}`]] as const) {
      expect((await send(method, `/${id}${path}`, "owner", method === "POST" ? { body: "x" } : undefined)).statusCode, `${method} ${path}`).toBe(404);
    }
    const own = await open();
    expect((await send("DELETE", `/${own}/notes/${note}`)).statusCode).toBe(404);
    expect((await send("GET", "/nonsense")).statusCode).toBe(404);
    expect(await db.select().from(incidentNotes).where(eq(incidentNotes.incidentId, id))).toHaveLength(1);
  });
});

it("retention keeps open incidents and the newest copy of the schema", async () => {
  await signUp("free");
  const ago = (days: number) => new Date(Date.now() - days * 24 * 60 * MINUTE);
  const row = { monitoredDbId: dbId, severity: "warning" as const, title: "x", startedAt: ago(5), lastSeenAt: ago(4), openedAt: ago(5) };
  const [ended] = await db.insert(incidents).values([{ ...row, groupKey: "slot:a", endedAt: ago(4) }, { ...row, groupKey: "slot:b" }]).returning();
  await db.insert(incidentNotes).values({ incidentId: ended.id, authorName: "x", body: "x" });
  await db.insert(schemaSnapshots).values([9, 5].map((d) => ({ monitoredDbId: dbId, capturedAt: ago(d), tablesJson: [d], indexesJson: [] })));
  await purgeOldData(log);
  expect(await db.select({ g: incidents.groupKey }).from(incidents).where(eq(incidents.monitoredDbId, dbId))).toEqual([{ g: "slot:b" }]);
  expect(await db.select().from(incidentNotes).where(eq(incidentNotes.incidentId, ended.id))).toEqual([]);
  expect((await db.select().from(schemaSnapshots).where(eq(schemaSnapshots.monitoredDbId, dbId))).map((s) => s.tablesJson)).toEqual([[5]]);
  expect(await db.$count(incidents, and(eq(incidents.monitoredDbId, dbId), isNull(incidents.endedAt)))).toBe(1);
});
