import type { FastifyInstance } from "fastify";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import { db, dbHealthSnapshots, monitoredDatabases, replicationSnapshots, snapshots } from "@pgvitals/db";
import { config } from "../config.js";
import { problemsAt } from "../lib/problems.js";
import { firstCheck, latestSnapshot, type SnapshotRow } from "../lib/snapshot-at.js";
import { authMiddleware } from "../middleware/auth.js";

const DAY_MS = 24 * 60 * 60_000;
const SLOTS = 48;
/** Shorter steps would be empty between two checks. */
const MIN_STEP_MS = 30_000;
const HISTORY_CACHE_MS = 60_000;
interface ConnectionHistory {
  history: (number | null)[];
  /** The first check, when it was less than a day ago. */
  since: Date | null;
}

/** The last day of connection use. It changes slowly and reads many rows, so keep it for a minute. */
const historyCache = new Map<string, { until: number; history: ConnectionHistory }>();

/** Connections in use as a percentage of the limit, which covers the whole server. */
export const usedPercent = (s: Pick<SnapshotRow, "serverConnectionCount" | "connectionCount" | "maxConnections">) =>
  s.maxConnections > 0 ? Math.round(((s.serverConnectionCount ?? s.connectionCount) / s.maxConnections) * 100) : 0;

/** True when collection has stopped, so the newest numbers are old. */
export const isStale = (timestamp: Date) =>
  Date.now() - timestamp.getTime() > Math.max(60_000, config.pollingIntervalMs * 3);

async function connectionHistory(monitoredDbId: string): Promise<ConnectionHistory> {
  const cached = historyCache.get(monitoredDbId);
  if (cached && cached.until > Date.now()) return cached.history;
  for (const [id, entry] of historyCache) if (entry.until <= Date.now()) historyCache.delete(id);

  const first = await firstCheck(monitoredDbId);
  const from = new Date(Math.max(Date.now() - DAY_MS, first ? first.getTime() - 1 : 0));
  // A young database gets as many points, so its line isn't only a few steps
  const length = Date.now() - from.getTime();
  const slots = Math.max(1, Math.min(SLOTS, Math.floor(length / MIN_STEP_MS)));
  const slot = sql<number>`LEAST(${slots - 1}, FLOOR(EXTRACT(EPOCH FROM ${snapshots.timestamp} - ${from.toISOString()}::timestamptz) / ${length / 1000 / slots}))::int`;
  const rows = await db
    .select({
      slot: slot.as("slot"),
      percent: sql<number>`MAX(COALESCE(${snapshots.serverConnectionCount}, ${snapshots.connectionCount}) * 100.0 / NULLIF(${snapshots.maxConnections}, 0))::float8`,
    })
    .from(snapshots)
    .where(and(eq(snapshots.monitoredDbId, monitoredDbId), gt(snapshots.timestamp, from)))
    .groupBy(sql`1`);
  const values: (number | null)[] = Array(slots).fill(null);
  for (const r of rows) values[r.slot] = r.percent;
  const history = { history: values, since: first && first > new Date(Date.now() - DAY_MS) ? first : null };
  historyCache.set(monitoredDbId, { until: Date.now() + HISTORY_CACHE_MS, history });
  return history;
}

async function summarize(row: { id: string; name: string; environment: string }) {
  const [snapshot, [health], [lag], history] = await Promise.all([
    latestSnapshot(row.id),
    db.select({ cacheHitRatio: dbHealthSnapshots.cacheHitRatio, dbSizeBytes: dbHealthSnapshots.dbSizeBytes })
      .from(dbHealthSnapshots)
      .where(eq(dbHealthSnapshots.monitoredDbId, row.id))
      .orderBy(desc(dbHealthSnapshots.capturedAt)).limit(1),
    // The worst replica of the newest check. Older than 15 minutes means the replicas are gone.
    db.select({ seconds: sql<number | null>`MAX(${replicationSnapshots.timeLagSeconds})::float8` })
      .from(replicationSnapshots)
      .where(and(
        eq(replicationSnapshots.monitoredDbId, row.id),
        gt(replicationSnapshots.capturedAt, new Date(Date.now() - 15 * 60_000))
      ))
      .groupBy(replicationSnapshots.capturedAt)
      .orderBy(desc(replicationSnapshots.capturedAt)).limit(1),
    connectionHistory(row.id),
  ]);
  return {
    ...row,
    updatedAt: snapshot?.timestamp ?? null,
    stale: snapshot !== null && isStale(snapshot.timestamp),
    connections: snapshot && {
      used: snapshot.serverConnectionCount ?? snapshot.connectionCount,
      max: snapshot.maxConnections,
      percent: usedPercent(snapshot),
    },
    ...history,
    cacheHitRatio: health?.cacheHitRatio ?? null,
    dbSizeBytes: health?.dbSizeBytes ?? null,
    replicaLagSeconds: lag?.seconds ?? null,
    // Old hints say nothing about now. Open alerts still do.
    problems: await problemsAt(row.id, snapshot && !isStale(snapshot.timestamp) ? snapshot : null),
  };
}

export default async function summaryRoutes(app: FastifyInstance): Promise<void> {
  /** GET /api/databases/summary — Every database of the organization with its state and problems. */
  app.get("/api/databases/summary", { preHandler: [authMiddleware] }, async (request, reply) => {
    try {
      const rows = await db
        .select({ id: monitoredDatabases.id, name: monitoredDatabases.name, environment: monitoredDatabases.environment })
        .from(monitoredDatabases)
        .where(eq(monitoredDatabases.orgId, request.auth.orgId));
      return reply.send({ databases: await Promise.all(rows.map(summarize)) });
    } catch (err) {
      request.log.error({ err }, "Failed to summarize databases");
      return reply.status(500).send({ error: "Failed to load the databases" });
    }
  });
}
