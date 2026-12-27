import { and, eq, gt, lte, sql } from "drizzle-orm";
import { db, dbHealthSnapshots, replicationSnapshots } from "@pgvitals/db";

/* ===================================================================
   Trends — how a database's key numbers moved during a period
   =================================================================== */

const POINTS = 60;
/** These numbers are collected every 5 minutes. */
const MIN_STEP_MS = 5 * 60_000;

export interface TrendPoint {
  at: string;
  cacheHitRatio: number | null;
  commitsPerSecond: number | null;
  dbSizeBytes: number | null;
  replicaLagSeconds: number | null;
}

export interface Trends {
  points: TrendPoint[];
  /** What happened in the whole period. Null when there is nothing to compare. */
  totals: { deadlocks: number | null; tempFileBytes: number | null; sizeChangeBytes: number | null };
}

/** PostgreSQL counts since the last reset, so a lower value means it started again from zero. */
const added = (now: number, before: number) => (now >= before ? now - before : now);

export async function trends(monitoredDbId: string, from: Date, to: Date): Promise<Trends> {
  const h = dbHealthSnapshots;
  const r = replicationSnapshots;
  const [health, lag] = await Promise.all([
    db
      .select({
        at: h.capturedAt, cacheHitRatio: h.cacheHitRatio, size: h.dbSizeBytes,
        commits: h.xactCommit, deadlocks: h.deadlocksCount, temp: h.tempFileBytes,
      })
      .from(h)
      .where(and(eq(h.monitoredDbId, monitoredDbId), gt(h.capturedAt, from), lte(h.capturedAt, to)))
      .orderBy(h.capturedAt),
    db
      .select({ at: r.capturedAt, seconds: sql<number | null>`MAX(${r.timeLagSeconds})::float8` })
      .from(r)
      .where(and(eq(r.monitoredDbId, monitoredDbId), gt(r.capturedAt, from), lte(r.capturedAt, to)))
      .groupBy(r.capturedAt)
      .orderBy(r.capturedAt),
  ]);

  const length = to.getTime() - from.getTime();
  const count = Math.max(1, Math.min(POINTS, Math.floor(length / MIN_STEP_MS)));
  const slot = (at: Date) => Math.min(count - 1, Math.floor(((at.getTime() - from.getTime()) / length) * count));
  const slots = Array.from({ length: count }, () => ({
    hits: [] as number[], commits: 0, seconds: 0, size: null as number | null, lag: null as number | null,
  }));

  let deadlocks: number | null = null;
  let tempFileBytes: number | null = null;
  health.forEach((row, i) => {
    const s = slots[slot(row.at)];
    if (row.cacheHitRatio !== null) s.hits.push(row.cacheHitRatio);
    if (row.size !== null) s.size = row.size;
    const before = health[i - 1];
    if (!before) return;
    if (row.commits !== null && before.commits !== null) {
      s.commits += added(row.commits, before.commits);
      s.seconds += (row.at.getTime() - before.at.getTime()) / 1000;
    }
    if (row.deadlocks !== null && before.deadlocks !== null) {
      deadlocks = (deadlocks ?? 0) + added(row.deadlocks, before.deadlocks);
    }
    if (row.temp !== null && before.temp !== null) {
      tempFileBytes = (tempFileBytes ?? 0) + added(row.temp, before.temp);
    }
  });
  for (const row of lag) {
    if (row.seconds === null) continue;
    const s = slots[slot(row.at)];
    s.lag = Math.max(s.lag ?? 0, row.seconds);
  }

  const sizes = health.flatMap((row) => (row.size === null ? [] : [row.size]));
  return {
    points: slots.map((s, i) => ({
      at: new Date(from.getTime() + ((i + 1) / count) * length).toISOString(),
      cacheHitRatio: s.hits.length ? s.hits.reduce((a, b) => a + b, 0) / s.hits.length : null,
      commitsPerSecond: s.seconds > 0 ? s.commits / s.seconds : null,
      dbSizeBytes: s.size,
      replicaLagSeconds: s.lag,
    })),
    totals: {
      deadlocks,
      tempFileBytes,
      sizeChangeBytes: sizes.length > 1 ? sizes.at(-1)! - sizes[0] : null,
    },
  };
}
