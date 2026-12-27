/* ===================================================================
   Query Counters — pg_stat_statements only has running totals, so what
   happened in a period is the difference between two readings
   =================================================================== */

export interface Counters {
  calls: number;
  timeMs: number;
  rows: number;
  blksHit: number;
  blksRead: number;
  tempBlksWritten: number;
}

export interface Reading {
  /** When the reading started, in ms since 1970. */
  at: number;
  /** By "userid:queryid". */
  counters: Record<string, Counters>;
}

/**
 * What each statement did between two readings. Null when that can't be known: there is no
 * earlier reading, it is too old to describe one period, or it is newer than this one.
 */
export function diffReadings(
  previous: Reading | null,
  current: Reading,
  maxGapMs: number
): Map<string, Counters> | null {
  if (!previous) return null;
  const gapMs = current.at - previous.at;
  if (gapMs <= 0 || gapMs > maxGapMs) return null;

  const period = new Map<string, Counters>();
  for (const [key, now] of Object.entries(current.counters)) {
    const before = previous.counters[key];
    // Lower or missing: the statistics were reset or this entry was replaced, so it counts from zero
    if (!before || now.calls < before.calls || now.timeMs < before.timeMs) {
      period.set(key, now);
      continue;
    }
    period.set(key, {
      calls: now.calls - before.calls,
      timeMs: now.timeMs - before.timeMs,
      rows: Math.max(0, now.rows - before.rows),
      blksHit: Math.max(0, now.blksHit - before.blksHit),
      blksRead: Math.max(0, now.blksRead - before.blksRead),
      tempBlksWritten: Math.max(0, now.tempBlksWritten - before.tempBlksWritten),
    });
  }
  return period;
}

/** The statements that used the most time in a period. */
export function busiest(period: Map<string, Counters>, limit: number): string[] {
  return [...period]
    .filter(([, c]) => c.calls > 0)
    .sort(([, a], [, b]) => b.timeMs - a.timeMs)
    .slice(0, limit)
    .map(([key]) => key);
}
