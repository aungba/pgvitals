import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { db, snapshots } from "@pgvitals/db";

/** A snapshot further from the chosen moment than this says nothing about it. */
const MAX_DISTANCE_MS = 15 * 60_000;
/** Sessions and hints are written just after their snapshot. */
const SETTLE_MS = 2_000;

export type SnapshotRow = typeof snapshots.$inferSelect;

/** The snapshot nearest to a moment, or null when nothing was collected around it. */
export async function snapshotAt(monitoredDbId: string, at: Date): Promise<SnapshotRow | null> {
  const mine = eq(snapshots.monitoredDbId, monitoredDbId);
  const [[before], [after]] = await Promise.all([
    db.select().from(snapshots)
      .where(and(mine, lte(snapshots.timestamp, at), gte(snapshots.timestamp, new Date(at.getTime() - MAX_DISTANCE_MS))))
      .orderBy(desc(snapshots.timestamp)).limit(1),
    db.select().from(snapshots)
      .where(and(mine, gte(snapshots.timestamp, at), lte(snapshots.timestamp, new Date(at.getTime() + MAX_DISTANCE_MS))))
      .orderBy(asc(snapshots.timestamp)).limit(1),
  ]);
  const distance = (s?: SnapshotRow) => (s ? Math.abs(s.timestamp.getTime() - at.getTime()) : Infinity);
  return (distance(after) < distance(before) ? after : before) ?? null;
}

/** The oldest check that is kept, or null before the first one. */
export async function firstCheck(monitoredDbId: string): Promise<Date | null> {
  const [first] = await db.select({ at: snapshots.timestamp }).from(snapshots)
    .where(eq(snapshots.monitoredDbId, monitoredDbId)).orderBy(asc(snapshots.timestamp)).limit(1);
  return first?.at ?? null;
}

/** The newest snapshot that is complete. */
export async function latestSnapshot(monitoredDbId: string): Promise<SnapshotRow | null> {
  const newest = await db.select().from(snapshots)
    .where(eq(snapshots.monitoredDbId, monitoredDbId))
    .orderBy(desc(snapshots.timestamp)).limit(2);
  const settled = newest.find((s) => s.timestamp.getTime() <= Date.now() - SETTLE_MS);
  return settled ?? newest[0] ?? null;
}
