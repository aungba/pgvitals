import { and, desc, eq, gt, lte } from "drizzle-orm";
import { db, dbErrorStats } from "@pgvitals/db";
import { added } from "../lib/counters.js";

/* ===================================================================
   Event Counts — deadlocks, rollbacks, conflicts and temp files during
   a period, in equal steps
   =================================================================== */

const POINTS = 60;
/** These numbers are collected every 5 minutes. */
const MIN_STEP_MS = 5 * 60_000;

const NONE = { deadlocks: 0, rollbacks: 0, conflicts: 0, tempFiles: 0, tempBytes: 0 };
export type EventCounts = typeof NONE;

export interface EventHistory {
  /** `counts` is null where nothing was measured. */
  points: { at: string; counts: EventCounts | null }[];
  /** Null when there is nothing to compare. */
  totals: EventCounts | null;
  /** The newest check, also when it is older than the period. */
  checkedAt: string | null;
}

export async function eventCounts(monitoredDbId: string, from: Date, to: Date): Promise<EventHistory> {
  const e = dbErrorStats;
  const mine = eq(e.monitoredDbId, monitoredDbId);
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
  let totals: EventCounts | null = null;
  rows.forEach((row, i) => {
    const before = rows[i - 1];
    if (!before) return;
    const step = Math.min(count - 1, Math.floor(((row.at.getTime() - from.getTime()) / length) * count));
    const counts = (steps[step] ??= { ...NONE });
    totals ??= { ...NONE };
    for (const key of Object.keys(NONE) as (keyof EventCounts)[]) {
      const n = added(row[key], before[key]);
      counts[key] += n;
      totals[key] += n;
    }
  });

  return {
    points: steps.map((counts, i) => ({ at: new Date(from.getTime() + ((i + 1) / count) * length).toISOString(), counts })),
    totals,
    checkedAt: newest?.at.toISOString() ?? null,
  };
}
