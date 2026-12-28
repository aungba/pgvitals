import { asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, queryStats, querySuggestions, type organizations } from "@pgvitals/db";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { collectQueryStats } from "../src/collector/query-stats-collector.js";
import { analyzeQuerySuggestions } from "../src/collector/query-suggestions.js";
import { collectSchemaDiff } from "../src/collector/schema-diff-collector.js";
import { collectVacuumHealth } from "../src/collector/vacuum-health-collector.js";
import { globalClientPool } from "../src/lib/client-pool.js";
import { closeRedis } from "../src/lib/redis.js";
import queryRoutes from "../src/routes/queries.js";
import { addMonitoredDb, as, buildApp, createOrg, createUser, log, orgIds, removeCreatedOrgs } from "./helpers.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const target = postgres(TARGET_DB_URL, { max: 10, onnotice: () => {} });
let before: Set<string>;
let app: FastifyInstance;
let dbId: string;
let headers: Record<string, string>;

async function signUp(values: Partial<typeof organizations.$inferInsert> = {}) {
  const org = await createOrg("Windows", values);
  await createUser({ orgId: org.id, email: `${org.id}@example.com`, clerkUserId: `user_${org.id}`, role: "owner" });
  dbId = await addMonitoredDb(org.id, TARGET_DB_URL);
  headers = as(`user_${org.id}`);
}
beforeAll(async () => {
  before = await orgIds();
  app = await buildApp(queryRoutes);
});
beforeEach(() => signUp());
afterAll(async () => {
  await app.close();
  await removeCreatedOrgs(before);
  await target.end();
  await globalClientPool.closeAll();
  await closeRedis();
});

const get = (params: Record<string, string | Date>, path = "") => {
  const text = Object.entries(params).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]);
  return app.inject({ method: "GET", url: `/api/databases/${dbId}/queries${path}?${new URLSearchParams(text)}`, headers });
};
const rows = (text: string) =>
  db.select().from(queryStats).where(eq(queryStats.monitoredDbId, dbId)).orderBy(asc(queryStats.capturedAt))
    .then((all) => all.filter((r) => r.queryText.includes(text)));

describe("collection", () => {
  beforeEach(async () => {
    await target`SELECT pg_stat_statements_reset()`;
  });
  const run = async (times: number) => {
    for (let i = 0; i < times; i++) await target`SELECT 1 AS counted_query`;
  };

  it("counts exactly what ran between two checks", async () => {
    await run(7);
    await collectQueryStats(dbId, log);
    await run(3);
    await collectQueryStats(dbId, log);
    await collectQueryStats(dbId, log);

    const [first, second, third] = await rows("counted_query");
    expect(first).toMatchObject({ calls: 7, periodStartedAt: null, periodCalls: null });
    expect(second).toMatchObject({ calls: 10, periodCalls: 3, periodRows: 3, periodStartedAt: first.capturedAt });
    expect(second.periodTimeMs).toBeGreaterThan(0);
    expect(second.periodTimeMs).toBeLessThan(second.totalTimeMs);
    expect(third).toMatchObject({ calls: 10, periodCalls: 0, periodTimeMs: 0 });
  });

  it("continues after the collector restarts", async () => {
    await run(2);
    await collectQueryStats(dbId, log);
    await closeRedis();
    await run(4);
    await collectQueryStats(dbId, log);
    expect((await rows("counted_query")).at(-1)?.periodCalls).toBe(4);
  });

  it("counts from zero after the statistics are reset", async () => {
    await run(9);
    await collectQueryStats(dbId, log);
    await target`SELECT pg_stat_statements_reset()`;
    await run(2);
    await collectQueryStats(dbId, log);
    expect((await rows("counted_query")).at(-1)).toMatchObject({ calls: 2, periodCalls: 2 });
  });

  it("adds up the same query run by two database users", async () => {
    await target`DROP ROLE IF EXISTS second_user`;
    await target`CREATE ROLE second_user`;
    try {
      const both = async () => {
        await run(1);
        await target.begin(async (tx) => {
          await tx`SET LOCAL ROLE second_user`;
          await tx`SELECT 1 AS counted_query`;
        });
      };
      await both();
      await collectQueryStats(dbId, log);
      const from = new Date();
      await both();
      await collectQueryStats(dbId, log);
      const { queries } = (await get({ from })).json();
      expect(queries.filter((q: any) => q.queryText.includes("counted_query"))).toMatchObject([{ calls: 2 }]);
    } finally {
      await target`DROP ROLE second_user`;
    }
  });

  it("counts a query once when it also runs inside a function", async () => {
    const client = postgres(TARGET_DB_URL, { max: 1, onnotice: () => {} });
    try {
      await client`SET pg_stat_statements.track = 'all'`;
      await client`CREATE FUNCTION pg_temp.inner_query() RETURNS int LANGUAGE plpgsql AS $$ DECLARE r int; BEGIN SELECT count(*) FROM pg_class INTO r; RETURN r; END $$`;
      const both = async () => {
        await client`SELECT count(*) FROM pg_class`;
        await client`SELECT pg_temp.inner_query()`;
      };
      await both();
      await collectQueryStats(dbId, log);
      const from = new Date();
      await both();
      await collectQueryStats(dbId, log);
      expect((await rows("count(*) FROM pg_class")).length).toBe(4); // two rows per check
      const { queries } = (await get({ from })).json();
      expect(queries.filter((q: any) => q.queryText.includes("count(*) FROM pg_class"))).toMatchObject([{ calls: 2 }]);
    } finally {
      await client.end();
    }
  });

  it("finds a newly slow query that isn't in the all-time top 100", async () => {
    const maybeSlow = (seconds: number) =>
      Promise.all(Array.from({ length: 6 }, () => target`SELECT pg_sleep(${seconds}), 1 AS newly_slow`));
    await maybeSlow(0);
    await collectQueryStats(dbId, log);
    // Different numbers of columns make different statements
    await Promise.all(
      Array.from({ length: 105 }, (_, i) => target.unsafe(`SELECT pg_sleep(0.08)${", 1".repeat(i)}`))
    );
    await collectQueryStats(dbId, log);
    expect(await rows("newly_slow")).toHaveLength(1);

    const from = (await rows("pg_sleep")).at(-1)!.capturedAt;
    await maybeSlow(0.008);
    await collectQueryStats(dbId, log);
    const body = (await get({ from, sort: "change" })).json();
    expect(body.queries[0].queryText).toContain("newly_slow");
    expect(body.queries[0]).toMatchObject({ calls: 6, change: { status: "slower", comparedWith: "history" } });
    expect(body.queries[0].change.previousMeanTimeMs).toBeLessThan(2);
    expect(body.queries[0].meanTimeMs).toBeGreaterThan(7);
  });
});

/** One 5-minute check per entry, in minutes ago: query id → [calls, average time]. All-time averages never move. */
async function saveChecks(checks: Record<number, Record<number, [number, number]>>) {
  const now = Date.now();
  await db.insert(queryStats).values(
    Object.entries(checks).flatMap(([minutesAgo, queries]) =>
      Object.entries(queries).map(([queryid, [calls, mean]]) => {
        const capturedAt = new Date(now - Number(minutesAgo) * MINUTE);
        return {
          monitoredDbId: dbId, capturedAt, queryid: Number(queryid), queryText: `SELECT q${queryid}`,
          calls: 3e9, totalTimeMs: 3e10, meanTimeMs: 10, maxTimeMs: 99, minTimeMs: 1, rowsReturned: 1,
          periodStartedAt: new Date(capturedAt.getTime() - 5 * MINUTE),
          periodCalls: calls, periodTimeMs: calls * mean, periodRows: calls * 2, periodBlksHit: 1, periodBlksRead: 0,
          periodTempBlksWritten: 0,
        };
      })
    )
  );
}
const ago = (ms: number) => new Date(Date.now() - ms);

describe("comparing periods", () => {
  it("shows what changed, and sorts by it", async () => {
    await saveChecks({
      65: { 1: [100, 10], 2: [100, 50], 3: [10, 10] },
      5: { 1: [100, 40], 2: [100, 50], 3: [60, 10] },
    });
    const body = (await get({ from: ago(HOUR), sort: "change" })).json();
    expect(body.queries.map((q: any) => [q.queryid, q.change.status])).toEqual([[1, "slower"], [3, "more_calls"], [2, null]]);
    expect(body.queries[0]).toMatchObject({
      queryText: "SELECT q1", calls: 100, meanTimeMs: 40, rowsPerCall: 2, maxTimeMs: null,
      meanTimeTrend: 300, change: { previousMeanTimeMs: 10, previousCallsPerMin: 20, extraMsPerMin: 600, comparedWith: "period" },
    });
    expect(body.window).toMatchObject({ coveredMinutes: 5, totalCalls: 260, totalTimeMs: 9600 });
    expect(body.comparison.coveredMinutes).toBe(5);

    const byTime = (await get({ from: ago(HOUR) })).json();
    expect(byTime.queries.map((q: any) => q.queryid)).toEqual([2, 1, 3]);
  });

  it("compares with the time before, yesterday or last week", async () => {
    await saveChecks({
      5: { 1: [10, 100] },
      65: { 1: [10, 1] },
      [5 + 24 * 60]: { 1: [10, 2] },
      [5 + 7 * 24 * 60]: { 1: [10, 3] },
    });
    for (const [compare, mean] of [["previous", 1], ["day", 2], ["week", 3]] as const) {
      const { queries } = (await get({ from: ago(HOUR), compare })).json();
      expect(queries[0].change.previousMeanTimeMs, compare).toBe(mean);
    }
  });

  it("makes no claims when the comparison period has no data", async () => {
    await saveChecks({ 5: { 1: [10, 100] } });
    const body = (await get({ from: ago(HOUR), sort: "change" })).json();
    expect(body.comparison.coveredMinutes).toBe(0);
    expect(body.queries).toMatchObject([{ queryid: 1, change: null, meanTimeTrend: null }]);
  });

  it("refuses periods that make no sense", async () => {
    const codes = await Promise.all(
      [
        { from: "nonsense" },
        { from: ago(HOUR), to: "nonsense" },
        { from: ago(HOUR), to: ago(2 * HOUR) },
        { from: ago(-HOUR) },
        { from: ago(HOUR), compare: "decade" },
        { from: ago(2 * DAY), compare: "day" },
        { from: ago(90 * DAY + HOUR), to: ago(90 * DAY + MINUTE) },
      ].map(async (params) => [(await get(params)).statusCode, (await get(params, "/1")).statusCode])
    );
    expect(codes.map(([list]) => list)).toEqual(Array(7).fill(400));
  });

  it("goes back no further than the plan's history", async () => {
    await signUp({ planTier: "pro" });
    const body = (await get({ from: ago(60 * DAY) })).json();
    expect((Date.now() - Date.parse(body.window.from)) / DAY).toBeCloseTo(30, 1);
  });

  it("without a period, still answers with the running totals", async () => {
    await saveChecks({ 5: { 1: [10, 100] } });
    const body = (await get({})).json();
    expect(body.queries).toMatchObject([{ queryid: 1, calls: 3e9, meanTimeMs: 10, maxTimeMs: 99 }]);
    expect(body.latestCapturedAt).toBeTruthy();
  });

  it("returns one query over time", async () => {
    await saveChecks({ 15: { 1: [10, 1] }, 10: { 1: [0, 0] }, 5: { 1: [10, 9] } });
    const series = async (from: Date) => (await get({ from }, "/1")).json().timeSeries;
    expect((await series(ago(HOUR))).map((p: any) => [p.calls, p.meanTimeMs])).toEqual([[10, 1], [0, null], [10, 9]]);
    expect((await series(ago(HOUR)))[0].capturedAt).toMatch(/Z$/);

    const grouped = await series(ago(3 * DAY));
    expect(grouped.length).toBeLessThanOrEqual(2);
    expect(grouped.reduce((sum: number, p: any) => sum + p.calls, 0)).toBe(20);
    expect(grouped.every((p: any) => Date.parse(p.capturedAt) % (30 * MINUTE) === 0)).toBe(true);
  });
});

describe("suggestions", () => {
  /** Six checks, because less than 30 minutes say too little. */
  const halfHour = (queries: Record<number, [number, number]>, before = 0) =>
    Object.fromEntries([5, 10, 15, 20, 25, 30].map((m) => [before + m, queries]));
  const stored = () => db.select().from(querySuggestions).where(eq(querySuggestions.monitoredDbId, dbId));
  const listed = async () => (await app.inject({ method: "GET", url: `/api/databases/${dbId}/query-suggestions`, headers })).json().suggestions;

  it("a regression compares with last week, not with all-time averages", async () => {
    await saveChecks({ ...halfHour({ 1: [100, 10], 2: [100, 10] }, 7 * 24 * 60), ...halfHour({ 1: [100, 25], 2: [100, 11] }) });
    await analyzeQuerySuggestions(dbId, log);
    const found = await stored();
    expect(found).toMatchObject([{ queryid: 1, suggestionType: "regression", severity: "warning", title: "Slower than a week ago: 10 ms → 25 ms" }]);
    expect(found[0].description).toContain("150% longer");
  });

  it("says nothing after a few minutes, and removes what is no longer true", async () => {
    await db.insert(querySuggestions).values({ monitoredDbId: dbId, queryid: 1, suggestionType: "n_plus_one", title: "Old", description: "", severity: "critical" });
    await saveChecks({ 5: { 1: [30_000, 1] } });
    await analyzeQuerySuggestions(dbId, log);
    expect(await stored()).toEqual([]);
  });

  it("keeps its id, and stays dismissed", async () => {
    await saveChecks(halfHour({ 1: [30_000, 1], 2: [30_000, 0.5] }));
    await db.update(queryStats).set({ periodRows: 1 }).where(eq(queryStats.monitoredDbId, dbId));
    await analyzeQuerySuggestions(dbId, log);
    const first = await listed();
    expect(first.map((s: any) => [s.queryid, s.suggestionType])).toEqual([[1, "n_plus_one"], [2, "n_plus_one"]]);
    await analyzeQuerySuggestions(dbId, log);
    expect((await listed()).map((s: any) => s.id)).toEqual(first.map((s: any) => s.id));

    const res = await app.inject({ method: "POST", url: `/api/databases/${dbId}/query-suggestions/${first[0].id}/dismiss`, headers });
    expect(res.statusCode).toBe(200);
    await analyzeQuerySuggestions(dbId, log);
    expect((await listed()).map((s: any) => s.queryid)).toEqual([2]);
    expect(await stored()).toHaveLength(2);
  });

  it("suggests an index from the table as PostgreSQL describes it, and none once it exists", async () => {
    await target.unsafe(`DROP TABLE IF EXISTS suggest_me; CREATE TABLE suggest_me (id int PRIMARY KEY, "Site" int, kind int, note text);
      INSERT INTO suggest_me SELECT i, i % 500, i % 7, 'x' FROM generate_series(1, 20000) i; CREATE INDEX suggest_site ON suggest_me ("Site")`);
    // On its own, so PostgreSQL publishes the number of rows at once
    await target`ANALYZE suggest_me`;
    try {
      const check = async () => {
        await collectSchemaDiff(dbId, log);
        await collectVacuumHealth(dbId, log);
        await analyzeQuerySuggestions(dbId, log);
      };
      await saveChecks(halfHour({ 1: [100, 10] }));
      await db.update(queryStats)
        .set({ queryText: 'SELECT note FROM suggest_me WHERE "Site" = $1 AND kind = $2', periodRows: 100, periodBlksHit: 50_000 })
        .where(eq(queryStats.monitoredDbId, dbId));
      await check();
      const [s] = await stored();
      expect(s).toMatchObject({ suggestionType: "missing_index", title: "Reads 3.9 MB of suggest_me to find one row" });
      const ddl = (s.metadata as { recommendedIndexDdl: string }).recommendedIndexDdl;
      expect(ddl).toBe('CREATE INDEX CONCURRENTLY ON public.suggest_me ("Site", kind);');
      await target.unsafe(ddl);
      await check();
      expect(await stored()).toEqual([]);
    } finally {
      await target`DROP TABLE suggest_me`;
    }
  });
});
