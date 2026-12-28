import { and, asc, desc, eq, gt, lte } from "drizzle-orm";
import { db, dbErrorStats } from "@pgvitals/db";
import { added } from "../lib/counters.js";

/* ===================================================================
   Event Counts — deadlocks, rollbacks, conflicts and temp files during
   a period, in equal steps
   =================================================================== */

const POINTS = 60;
/** These numbers are collected every 5 minutes. */
const MIN_STEP_MS = 5 * 60_000;
/** One missing check is no pause. */
const PAUSE_MS = 11 * 60_000;

const NONE = { deadlocks: 0, rollbacks: 0, conflicts: 0, tempFiles: 0, tempBytes: 0 };
export type EventCounts = typeof NONE;
const KEYS = Object.keys(NONE) as (keyof EventCounts)[];

export interface EventHistory {
  /** `counts` is null where nothing was measured. `averaged` when no check ran then: the next one tells how many there were, but not when. */
  points: { at: string; counts: EventCounts | null; averaged: boolean }[];
  /** Null when there is nothing to compare. */
  totals: EventCounts | null;
  /** The newest check, also when it is older than the period. */
  checkedAt: string | null;
  /** The first check, when it is in the period. The points start there. */
  since: string | null;
}

export async function eventCounts(monitoredDbId: string, start: Date, to: Date): Promise<EventHistory> {
  const e = dbErrorStats;
  const mine = eq(e.monitoredDbId, monitoredDbId);
  const [first] = await db.select({ at: e.capturedAt }).from(e).where(mine).orderBy(asc(e.capturedAt)).limit(1);
  const since = first && first.at > start && first.at < to ? first.at : null;
  // Just before it, so that it is part of the rows
  const from = since ? new Date(since.getTime() - 1) : start;
  const [rows, [newest]] = await Promise.all([
    db
      .select({
        at: e.capturedAt, deadlocks: e.deadlocksCount, rollbacks: e.rollbacksCount,
        conflicts: e.conflictsCount, tempFiles: e.tempFilesCount, tempBytes: e.tempFilesBytes,
      })
      .from(e)
      .where(and(mine, gt(e.capturedAt, from), lte(e.capturedAt, to)))
      .orderBy(e.capturedAt),
    db.select({ at: e.capturedAt }).from(e).where(mine).orderBy(desc(e.capturedAt)).limit(1),
  ]);

  const length = to.getTime() - from.getTime();
  const count = Math.max(1, Math.min(POINTS, Math.floor(length / MIN_STEP_MS)));
  const steps: (EventCounts | null)[] = Array.from({ length: count }, () => null);
  const averaged = new Set<number>();
  let totals: EventCounts | null = null;
  rows.forEach((row, i) => {
    const before = rows[i - 1];
    if (!before) return;
    const gap = row.at.getTime() - before.at.getTime();
    // After a pause, everything since would look like a sudden rise. So it is spread over the checks that are missing.
    const parts = Math.max(1, Math.round(gap / MIN_STEP_MS));
    const news = KEYS.map((key) => added(row[key], before[key]));
    totals ??= { ...NONE };
    KEYS.forEach((key, k) => (totals![key] += news[k]));
    for (let part = 0; part < parts; part++) {
      // The middle of a part: checks are as far apart as steps, so at the edge one step would get two and the next none
      const middle = before.at.getTime() + ((part + 0.5) / parts) * gap;
      const step = Math.min(count - 1, Math.floor(((middle - from.getTime()) / length) * count));
      const counts = (steps[step] ??= { ...NONE });
      // Whole numbers that add up to the total
      KEYS.forEach((key, k) => (counts[key] += Math.round((news[k] * (part + 1)) / parts) - Math.round((news[k] * part) / parts)));
      if (gap > Math.max(PAUSE_MS, length / count)) averaged.add(step);
    }
  });

  return {
    points: steps.map((counts, i) => ({ at: new Date(from.getTime() + ((i + 1) / count) * length).toISOString(), counts, averaged: averaged.has(i) })),
    totals,
    checkedAt: newest?.at.toISOString() ?? null,
    since: since?.toISOString() ?? null,
  };
}
