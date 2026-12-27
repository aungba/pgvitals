import { db, queryStats } from "@pgvitals/db";
import { type AnyColumn, and, desc, eq, gt, inArray, isNotNull, lte, sql } from "drizzle-orm";
import type { Counters } from "./query-counters.js";

/* ===================================================================
   Query Windows — what queries did in a period, and what changed
   compared with another period
   =================================================================== */

const MINUTE_MS = 60_000;
/** Average time must rise by this factor for a query to count as slower. */
const SLOWER_RATIO = 1.3;
const MORE_CALLS_RATIO = 2;
/** Fewer calls than this say too little about an average. */
const MIN_CALLS = 5;

export interface QueryWindow {
  from: Date;
  to: Date;
  /** Minutes with data. Less than the window's length when checks are missing. */
  coveredMinutes: number;
  queries: Map<number, Counters>;
}

export type ChangeStatus = "slower" | "more_calls" | "new";

export interface QueryChange {
  status: ChangeStatus | null;
  previousMeanTimeMs: number | null;
  previousCallsPerMin: number | null;
  /** Percent change of the average time. */
  meanTimePct: number | null;
  /** Milliseconds of database time per minute, added since the comparison period. */
  extraMsPerMin: number;
  /** "history": not saved in the comparison period, so compared with all calls before this period. */
  comparedWith: "period" | "history" | null;
}

export interface WindowQuery extends Counters {
  queryid: number;
  queryText: string;
  meanTimeMs: number;
  pctOfTotalTime: number;
  /** Null when the comparison period has no data. */
  change: QueryChange | null;
}

export type WindowSort = "total_time" | "calls" | "mean_time" | "rows" | "temp_blks" | "change";

const inWindow = (monitoredDbId: string, from: Date, to: Date) =>
  and(
    eq(queryStats.monitoredDbId, monitoredDbId),
    gt(queryStats.capturedAt, from),
    lte(queryStats.capturedAt, to),
    isNotNull(queryStats.periodStartedAt)
  );

const total = (column: AnyColumn) => sql<number>`COALESCE(SUM(${column}), 0)::float8`;

/** Adds up the checks of a window, with one entry per query whichever database user ran it. */
export async function queryWindow(monitoredDbId: string, from: Date, to: Date): Promise<QueryWindow> {
  const where = inWindow(monitoredDbId, from, to);
  const checks = db
    .select({
      minutes: sql<number>`EXTRACT(EPOCH FROM ${queryStats.capturedAt} - MIN(${queryStats.periodStartedAt}))::float8 / 60`.as("minutes"),
    })
    .from(queryStats)
    .where(where)
    .groupBy(queryStats.capturedAt)
    .as("checks");

  const [[coverage], rows] = await Promise.all([
    db.select({ minutes: sql<number>`COALESCE(SUM(${checks.minutes}), 0)::float8` }).from(checks),
    db
      .select({
        queryid: queryStats.queryid,
        calls: total(queryStats.periodCalls),
        timeMs: total(queryStats.periodTimeMs),
        rows: total(queryStats.periodRows),
        blksHit: total(queryStats.periodBlksHit),
        blksRead: total(queryStats.periodBlksRead),
        tempBlksWritten: total(queryStats.periodTempBlksWritten),
      })
      .from(queryStats)
      .where(where)
      .groupBy(queryStats.queryid)
      .having(gt(sql`SUM(${queryStats.periodCalls})`, 0)),
  ]);

  return {
    from,
    to,
    coveredMinutes: Math.min(coverage.minutes, (to.getTime() - from.getTime()) / MINUTE_MS),
    queries: new Map(rows.map(({ queryid, ...counters }) => [queryid, counters])),
  };
}

/**
 * What changed for one query.
 * @param history all calls before the window, for a query the comparison period doesn't have
 */
export function describeChange(
  current: Counters,
  currentMinutes: number,
  previous: Counters | undefined,
  previousMinutes: number,
  history?: { calls: number; timeMs: number }
): QueryChange {
  const callsPerMin = current.calls / currentMinutes;
  const previousCallsPerMin = previous ? previous.calls / previousMinutes : null;
  const extraMsPerMin = current.timeMs / currentMinutes - (previous ? previous.timeMs / previousMinutes : 0);

  const base = previous ?? (history && history.calls > 0 ? history : undefined);
  if (!base) {
    return { status: "new", previousMeanTimeMs: null, previousCallsPerMin, meanTimePct: null, extraMsPerMin, comparedWith: null };
  }

  const previousMeanTimeMs = base.timeMs / base.calls;
  const ratio = previousMeanTimeMs > 0 ? current.timeMs / current.calls / previousMeanTimeMs : null;
  let status: ChangeStatus | null = null;
  if (ratio !== null && ratio >= SLOWER_RATIO && current.calls >= MIN_CALLS && base.calls >= MIN_CALLS) {
    status = "slower";
  } else if (
    previousCallsPerMin !== null &&
    current.calls >= MIN_CALLS &&
    callsPerMin >= previousCallsPerMin * MORE_CALLS_RATIO
  ) {
    status = "more_calls";
  }
  return {
    status,
    previousMeanTimeMs,
    previousCallsPerMin,
    meanTimePct: ratio === null ? null : Math.round((ratio - 1) * 1000) / 10,
    extraMsPerMin,
    comparedWith: previous ? "period" : "history",
  };
}

/** The top queries of a window, each with its text and what changed since `comparison`. */
export async function compareWindows(
  monitoredDbId: string,
  current: QueryWindow,
  comparison: QueryWindow,
  { sort = "total_time", limit = 50, offset = 0 }: { sort?: WindowSort; limit?: number; offset?: number } = {}
): Promise<WindowQuery[]> {
  const comparable = comparison.coveredMinutes > 0;
  const totalTimeMs = [...current.queries.values()].reduce((sum, q) => sum + q.timeMs, 0);
  const extra = (id: number, q: Counters) =>
    comparable
      ? describeChange(q, current.coveredMinutes, comparison.queries.get(id), comparison.coveredMinutes).extraMsPerMin
      : q.timeMs;
  const rank: Record<WindowSort, (id: number, q: Counters) => number> = {
    total_time: (_, q) => q.timeMs,
    calls: (_, q) => q.calls,
    mean_time: (_, q) => q.timeMs / q.calls,
    rows: (_, q) => q.rows,
    temp_blks: (_, q) => q.tempBlksWritten,
    change: extra,
  };

  const top = [...current.queries]
    .map(([id, q]) => ({ id, q, rank: (rank[sort] ?? rank.total_time)(id, q) }))
    .sort((a, b) => b.rank - a.rank)
    .slice(offset, offset + limit);
  if (top.length === 0) return [];

  const ids = top.map((t) => t.id);
  const unseen = comparable ? ids.filter((id) => !comparison.queries.has(id)) : [];
  const [texts, histories] = await Promise.all([
    queryTexts(monitoredDbId, ids, current),
    unseen.length ? callsBefore(monitoredDbId, unseen, current) : new Map<number, { calls: number; timeMs: number }>(),
  ]);

  return top.map(({ id, q }) => ({
    ...q,
    queryid: id,
    queryText: texts.get(id) ?? "",
    meanTimeMs: q.timeMs / q.calls,
    pctOfTotalTime: totalTimeMs > 0 ? Math.round((q.timeMs / totalTimeMs) * 10_000) / 100 : 0,
    change: comparable
      ? describeChange(q, current.coveredMinutes, comparison.queries.get(id), comparison.coveredMinutes, histories.get(id))
      : null,
  }));
}

async function queryTexts(monitoredDbId: string, ids: number[], { from, to }: QueryWindow) {
  const rows = await db
    .selectDistinctOn([queryStats.queryid], { queryid: queryStats.queryid, text: queryStats.queryText })
    .from(queryStats)
    .where(and(inWindow(monitoredDbId, from, to), inArray(queryStats.queryid, ids)))
    .orderBy(queryStats.queryid, desc(queryStats.capturedAt));
  return new Map(rows.map((r) => [r.queryid, r.text]));
}

/** All-time totals just before each query's first check in the window. */
async function callsBefore(monitoredDbId: string, ids: number[], { from, to }: QueryWindow) {
  const rows = await db
    .selectDistinctOn([queryStats.queryid], {
      queryid: queryStats.queryid,
      calls: sql<number>`(SUM(${queryStats.calls}) - SUM(${queryStats.periodCalls}))::float8`,
      timeMs: sql<number>`(SUM(${queryStats.totalTimeMs}) - SUM(${queryStats.periodTimeMs}))::float8`,
    })
    .from(queryStats)
    .where(and(inWindow(monitoredDbId, from, to), inArray(queryStats.queryid, ids)))
    .groupBy(queryStats.queryid, queryStats.capturedAt)
    .orderBy(queryStats.queryid, queryStats.capturedAt);
  return new Map(rows.map((r) => [r.queryid, { calls: r.calls, timeMs: r.timeMs }]));
}

/** One query over time. Points are single checks for a short window, and grouped for a long one. */
export async function querySeries(monitoredDbId: string, queryid: number, from: Date, to: Date) {
  const hours = (to.getTime() - from.getTime()) / (60 * MINUTE_MS);
  const bucket = hours <= 24 ? null : hours <= 7 * 24 ? "30 minutes" : "2 hours";
  const time = bucket
    ? sql<string>`date_bin(${sql.raw(`INTERVAL '${bucket}'`)}, ${queryStats.capturedAt}, TIMESTAMPTZ '2000-01-01 00:00:00Z')`
    : sql<string>`${queryStats.capturedAt}`;

  const rows = await db
    .select({ time: time.as("time"), calls: total(queryStats.periodCalls), totalTimeMs: total(queryStats.periodTimeMs) })
    .from(queryStats)
    .where(and(inWindow(monitoredDbId, from, to), eq(queryStats.queryid, queryid)))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  return rows.map((r) => ({
    capturedAt: new Date(r.time).toISOString(),
    calls: r.calls,
    totalTimeMs: r.totalTimeMs,
    meanTimeMs: r.calls > 0 ? r.totalTimeMs / r.calls : null,
  }));
}

const TREND_POINTS = 24;
/** Queries are checked every 5 minutes, so smaller steps would be empty. */
const MIN_TREND_STEP_MS = 5 * MINUTE_MS;

/** The average time of several queries over a window, oldest first. Null where a query didn't run. */
export async function meanTimeTrends(monitoredDbId: string, ids: number[], { from, to }: QueryWindow) {
  const trends = new Map<number, (number | null)[]>();
  if (ids.length === 0) return trends;
  const length = to.getTime() - from.getTime();
  const count = Math.max(1, Math.min(TREND_POINTS, Math.floor(length / MIN_TREND_STEP_MS)));
  const slot = sql<number>`LEAST(${count - 1}, FLOOR(EXTRACT(EPOCH FROM ${queryStats.capturedAt} - ${from.toISOString()}::timestamptz) * ${(count * 1000) / length}::float8))::int`;

  const rows = await db
    .select({ queryid: queryStats.queryid, slot: slot.as("slot"), calls: total(queryStats.periodCalls), timeMs: total(queryStats.periodTimeMs) })
    .from(queryStats)
    .where(and(inWindow(monitoredDbId, from, to), inArray(queryStats.queryid, ids)))
    .groupBy(sql`1`, sql`2`);
  for (const r of rows) {
    if (r.calls === 0) continue;
    if (!trends.has(r.queryid)) trends.set(r.queryid, Array(count).fill(null));
    trends.get(r.queryid)![r.slot] = r.timeMs / r.calls;
  }
  return trends;
}
