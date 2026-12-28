import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, dbErrorStats, dbHealthSnapshots, logInsights, queryStats, schemaEvents } from "@pgvitals/db";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { readCheckpoints } from "../src/collector/checkpoints.js";
import { collectLogInsights } from "../src/collector/log-insights-collector.js";
import { collectQueryStats } from "../src/collector/query-stats-collector.js";
import { collectSchemaDiff } from "../src/collector/schema-diff-collector.js";
import { safeQuery } from "../src/lib/safe-query.js";
import logInsightRoutes from "../src/routes/log-insights.js";
import schemaEventRoutes from "../src/routes/schema-events.js";
import { addMonitoredDb, as, buildApp, createOrg, createUser, log, orgIds, removeCreatedOrgs } from "./helpers.js";

/* What the Events and Schema pages show, and that our own queries stay out of the customer's list */

const target = postgres(TARGET_DB_URL, { max: 1, onnotice: () => {} });
const MINUTE = 60_000;
let before: Set<string>;
let app: FastifyInstance;
let dbId: string;
let headers: Record<string, string>;

async function signUp(planTier: "free" | "pro" = "pro") {
  const org = await createOrg("Events", { planTier });
  await createUser({ orgId: org.id, email: `${org.id}@example.com`, clerkUserId: `user_${org.id}`, role: "owner" });
  headers = as(`user_${org.id}`);
  dbId = await addMonitoredDb(org.id, TARGET_DB_URL);
}
const get = async (path: string, query: Record<string, string> = {}) =>
  app.inject({ method: "GET", url: `/api/databases/${dbId}/${path}?${new URLSearchParams(query)}`, headers });
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE);

beforeAll(async () => {
  before = await orgIds();
  app = await buildApp(logInsightRoutes, schemaEventRoutes);
});
beforeEach(() => signUp());
afterAll(async () => {
  await app.close();
  await target.end();
  await removeCreatedOrgs(before);
});

describe("counts in a period", () => {
  const save = (minutes: number, values: Partial<typeof dbErrorStats.$inferInsert>) =>
    db.insert(dbErrorStats).values({ monitoredDbId: dbId, capturedAt: ago(minutes), ...values });

  it("add up what was new, also after PostgreSQL reset its counters", async () => {
    await save(200, { deadlocksCount: 5000 });
    await save(50, { deadlocksCount: 10, rollbacksCount: 100, tempFilesBytes: 1000 });
    await save(40, { deadlocksCount: 12, rollbacksCount: 130, tempFilesBytes: 1500 });
    await save(10, { deadlocksCount: 1, rollbacksCount: 4, tempFilesBytes: 0 });
    const res = (await get("error-stats", { from: ago(60).toISOString() })).json();
    expect(res.totals).toEqual({ deadlocks: 3, rollbacks: 34, conflicts: 0, tempFiles: 0, tempBytes: 500 });
    expect(res.points).toHaveLength(12);
    // A check is missing between the first two, so theirs are shared by two points
    expect(res.points.filter((p: any) => p.counts?.deadlocks).map((p: any) => p.counts.deadlocks)).toEqual([1, 1, 1]);
  });

  it("after a pause are spread over it, instead of looking like a sudden rise", async () => {
    await save(58, { rollbacksCount: 0 });
    await save(53, { rollbacksCount: 100 });
    await save(23, { rollbacksCount: 701, deadlocksCount: 1 });
    await save(18, { rollbacksCount: 800, deadlocksCount: 1 });
    const { points, totals } = (await get("error-stats", { from: ago(60).toISOString() })).json();
    const measured = points.filter((p: any) => p.counts);
    expect(measured.map((p: any) => p.averaged)).toEqual([false, true, true, true, true, true, true, false]);
    for (const p of measured) expect(p.counts.rollbacks).toBeCloseTo(100, -1);
    expect(measured.reduce((sum: number, p: any) => sum + p.counts.rollbacks, 0)).toBe(800);
    expect(measured.reduce((sum: number, p: any) => sum + p.counts.deadlocks, 0)).toBe(1);
    expect(totals).toMatchObject({ rollbacks: 800, deadlocks: 1 });
  });

  it("start at the first check of a young database", async () => {
    for (let i = 0; i < 7; i++) await save(30 - i * 5, { rollbacksCount: 10 * i });
    const res = (await get("error-stats", { from: ago(24 * 60).toISOString() })).json();
    expect(Date.parse(res.since)).toBeCloseTo(ago(30).getTime(), -4);
    expect(res.points).toHaveLength(6);
    expect(res.points.map((p: any) => p.counts?.rollbacks)).not.toContain(undefined);
    expect(res.totals.rollbacks).toBe(60);
    expect((await get("error-stats", { from: ago(20).toISOString() })).json().since).toBeNull();
  });

  it("are unknown without two checks, and end where the period ends", async () => {
    await save(50, { deadlocksCount: 1 });
    await save(5, { deadlocksCount: 9 });
    const res = (await get("error-stats", { from: ago(60).toISOString(), to: ago(20).toISOString() })).json();
    expect(res.totals).toBeNull();
    expect(Date.parse(res.checkedAt)).toBeGreaterThan(Date.now() - 6 * MINUTE);
  });

  it("don't go back further than the plan", async () => {
    await signUp("free");
    await db.insert(logInsights).values([1, 30].map((hours) => ({
      monitoredDbId: dbId, capturedAt: ago(hours * 60), severity: "error" as const, errorType: "deadlock", errorMessage: "x",
    })));
    const res = (await get("log-insights", { from: ago(48 * 60).toISOString() })).json();
    expect(res.insights).toHaveLength(1);
    expect(res.complete).toBe(true);
    expect((await get("log-insights")).statusCode).toBe(400);
  });
});

describe("a check", () => {
  const events = () => db.select().from(logInsights).where(eq(logInsights.monitoredDbId, dbId));
  const checks = () => db.select().from(dbErrorStats).where(eq(dbErrorStats.monitoredDbId, dbId)).orderBy(dbErrorStats.capturedAt);

  it("saves one row, with the checkpoint counter", async () => {
    await collectLogInsights(dbId, log);
    const rows = await checks();
    expect(rows).toHaveLength(1);
    expect(rows[0].checkpointWarnings).toBe((await readCheckpoints(TARGET_DB_URL)).requested);
  });

  describe("rollbacks", () => {
    const rolled = async () => (await events()).filter((e) => e.errorType === "high_rollback_rate");
    /** As if so many were added since the check before. */
    async function since(commits: number, rollbacks: number) {
      const [now] = await target`SELECT xact_commit::int AS c, xact_rollback::int AS r FROM pg_stat_database WHERE datname = current_database()`;
      await db.insert(dbErrorStats).values({ monitoredDbId: dbId, capturedAt: ago(5), commitsCount: now.c - commits, rollbacksCount: now.r - rollbacks });
      await collectLogInsights(dbId, log);
    }
    const usually = (percent: number) =>
      db.insert(dbHealthSnapshots).values(Array.from({ length: 14 }, (_, i) => ({
        monitoredDbId: dbId, capturedAt: ago(80 - i * 5), xactCommit: 1e6 + i * (100 - percent) * 100, xactRollback: 1e6 + i * percent * 100,
      })));
    // Enough history for the counters above not to become negative
    beforeAll(() => target.unsafe("DO $$ BEGIN FOR i IN 1..3000 LOOP COMMIT; END LOOP; FOR i IN 1..1000 LOOP ROLLBACK; END LOOP; END $$").then(() => target`SELECT pg_stat_force_next_flush()`));

    it("that stay the same are a warning, with their share", async () => {
      await usually(15);
      await since(2000, 400);
      const [event] = await rolled();
      expect(event.severity).toBe("warning");
      expect(event.share).toBeGreaterThan(12);
      expect(event.share).toBeLessThan(18);
      const { insights } = (await get("log-insights", { from: ago(60).toISOString() })).json();
      expect(insights.find((i: any) => i.errorType === "high_rollback_rate").share).toBe(event.share);
    });

    it("that suddenly rise are an error", async () => {
      await usually(2);
      await since(2000, 400);
      expect(await rolled()).toMatchObject([{ severity: "error" }]);
    });

    it("that are few among many are no event, and neither is a first check after the update", async () => {
      await since(2000, 60);
      expect(await rolled()).toEqual([]);
      await db.update(dbErrorStats).set({ commitsCount: null, rollbacksCount: 0 }).where(eq(dbErrorStats.monitoredDbId, dbId));
      await collectLogInsights(dbId, log);
      expect(await rolled()).toEqual([]);
    });
  });

  it("reports only the checkpoints since the one before", async () => {
    // As superuser, each of these counts as requested
    await target`CHECKPOINT`;
    await collectLogInsights(dbId, log);
    for (let i = 0; i < 7; i++) await target`CHECKPOINT`;
    await expect.poll(async () => (await readCheckpoints(TARGET_DB_URL)).requested - (await checks())[0].checkpointWarnings).toBeGreaterThanOrEqual(7);
    await collectLogInsights(dbId, log);
    const [event] = (await events()).filter((e) => e.errorType === "checkpoint_pressure");
    expect(event.errorCount).toBeGreaterThanOrEqual(7);
    expect(event.errorCount).toBeLessThan(20);
  });
});

it("schema changes include new types and index definitions, with what they were before", async () => {
  await target.unsafe(`
    DROP SCHEMA IF EXISTS diff_test CASCADE;
    CREATE SCHEMA diff_test;
    CREATE TABLE diff_test.t (id int, name text, gone int, same text);
    CREATE INDEX t_name ON diff_test.t (name);
    CREATE INDEX t_same ON diff_test.t (same)`);
  try {
    await collectSchemaDiff(dbId, log);
    await target.unsafe(`
      ALTER TABLE diff_test.t ALTER id TYPE bigint, ALTER name SET NOT NULL, DROP gone, ADD added date;
      DROP INDEX diff_test.t_name;
      CREATE INDEX t_name ON diff_test.t (lower(name))`);
    await collectSchemaDiff(dbId, log);
  } finally {
    await target`DROP SCHEMA diff_test CASCADE`;
  }
  const { events, total, checkedAt } = (await get("schema-events", { from: ago(1).toISOString() })).json();
  expect(Object.fromEntries(events.map((e: any) => [`${e.eventType} ${e.objectName}`, (({ since, ...d }) => d)(e.details)]))).toEqual({
    "alter_column diff_test.t.id": { columnName: "id", from: "integer", to: "bigint" },
    "alter_column diff_test.t.name": { columnName: "name", from: "text", to: "text NOT NULL" },
    "drop_column diff_test.t.gone": { columnName: "gone", dataType: "integer" },
    "add_column diff_test.t.added": { columnName: "added", dataType: "date", nullable: true },
    "alter_index diff_test.t_name": {
      tableName: "t",
      from: "CREATE INDEX t_name ON diff_test.t USING btree (name)",
      to: "CREATE INDEX t_name ON diff_test.t USING btree (lower(name))",
    },
  });
  // Between the last check that saw the old state and the one that found it
  expect(events.every((e: any) => Date.parse(e.details.since) < Date.parse(e.detectedAt))).toBe(true);
  expect(total).toBe(5);
  expect(checkedAt).not.toBeNull();
  expect((await get("schema-events", { to: ago(1).toISOString() })).json()).toMatchObject({ events: [], total: 0 });
  expect((await get("schema-events", { from: "x" })).statusCode).toBe(400);
  expect((await get("schema-events", { limit: "2" })).json().events).toHaveLength(2);
  await db.delete(schemaEvents).where(eq(schemaEvents.monitoredDbId, dbId));
});

it("our own queries aren't in the customer's list", async () => {
  await target`SELECT pg_stat_statements_reset()`;
  await target.unsafe("SELECT 'theirs' AS e2e_theirs");
  await safeQuery(TARGET_DB_URL, "SELECT 'ours' AS e2e_ours");
  await safeQuery(TARGET_DB_URL, "/* why */ -- and\n WITH a AS (SELECT 1) SELECT 2 AS e2e_ours_too FROM a");
  await collectQueryStats(dbId, log);
  await collectQueryStats(dbId, log);
  const stored = (await db.select().from(queryStats).where(eq(queryStats.monitoredDbId, dbId))).map((q) => q.queryText).join("\n");
  expect(stored).toContain("e2e_theirs");
  expect(stored).not.toContain("e2e_ours");
  expect(stored).not.toContain("begin read only");
});
