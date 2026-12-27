import type { FastifyInstance } from "fastify";
import {
  db,
  snapshots,
  sessionsSnapshot,
  rootCauseHints,
  monitoredDatabases,
  dbHealthSnapshots,
  metricRollups,
} from "@pgvitals/db";
import { eq, desc, and, gte, lte, sql } from "drizzle-orm";
import { trends } from "../collector/trends.js";
import { parsePeriod, type PeriodQuerystring } from "../lib/period.js";
import { problemsAt } from "../lib/problems.js";
import { latestSnapshot, snapshotAt } from "../lib/snapshot-at.js";
import { authMiddleware } from "../middleware/auth.js";
import { getLimits } from "../middleware/plan-limits.js";
import { isStale, usedPercent } from "./summary.js";
import { sessionBroadcaster } from "../lib/session-broadcaster.js";

/**
 * Verifies that the given database belongs to the given organization and returns basic DB info.
 */
async function verifyDbOwnership(
  dbId: string,
  orgId: string
): Promise<{ id: string; name: string } | null> {
  const [mdb] = await db
    .select({ id: monitoredDatabases.id, name: monitoredDatabases.name })
    .from(monitoredDatabases)
    .where(and(eq(monitoredDatabases.id, dbId), eq(monitoredDatabases.orgId, orgId)))
    .limit(1);
  return mdb ?? null;
}

/** Connections to the whole server. Older snapshots only have this database's. */
const serverCount = sql<number>`COALESCE(${snapshots.serverConnectionCount}, ${snapshots.connectionCount})`;

export default async function monitoringRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /api/databases/:id/overview — Connections, health and problems.
   * Now, or at the moment `at` (ISO date). `snapshot` is null when nothing was collected then.
   */
  app.get<{ Params: { id: string }; Querystring: { at?: string } }>(
    "/api/databases/:id/overview",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { id } = request.params;
        const at = request.query.at === undefined ? undefined : new Date(request.query.at);
        if (at && Number.isNaN(at.getTime())) return reply.status(400).send({ error: "at must be a date" });

        const mdb = await verifyDbOwnership(id, request.auth.orgId);
        if (!mdb) {
          return reply.status(404).send({ error: "Database not found" });
        }

        const h = dbHealthSnapshots;
        const [snapshot, [health]] = await Promise.all([
          at ? snapshotAt(id, at) : latestSnapshot(id),
          db
            .select({
              cacheHitRatio: h.cacheHitRatio,
              dbSizeBytes: h.dbSizeBytes,
              tempFileBytes: h.tempFileBytes,
              numBackends: h.numBackends,
              xactCommit: h.xactCommit,
              xactRollback: h.xactRollback,
              deadlocksCount: h.deadlocksCount,
              capturedAt: h.capturedAt,
            })
            .from(h)
            .where(
              and(
                eq(h.monitoredDbId, id),
                // Collected every 5 minutes; much older ones don't describe this moment
                at && and(lte(h.capturedAt, at), gte(h.capturedAt, new Date(at.getTime() - 60 * 60_000)))
              )
            )
            .orderBy(desc(h.capturedAt))
            .limit(1),
        ]);

        const stale = !at && snapshot !== null && isStale(snapshot.timestamp);
        return reply.send({
          database: mdb,
          snapshot: snapshot && {
            id: snapshot.id,
            timestamp: snapshot.timestamp,
            connectionCount: snapshot.connectionCount,
            activeCount: snapshot.activeCount,
            idleCount: snapshot.idleCount,
            idleInTxnCount: snapshot.idleInTxnCount,
            idleInTxnAbortedCount: snapshot.idleInTxnAbortedCount,
            maxConnections: snapshot.maxConnections,
          },
          // max_connections covers the whole server. Older snapshots only have this database's count.
          utilization: snapshot && {
            percent: usedPercent(snapshot),
            connectionCount: snapshot.serverConnectionCount ?? snapshot.connectionCount,
            maxConnections: snapshot.maxConnections,
          },
          stale,
          health: health ?? null,
          problems: await problemsAt(id, stale ? null : snapshot, at),
        });
      } catch (err) {
        request.log.error({ err }, "Failed to get overview");
        return reply.status(500).send({ error: "Failed to get overview" });
      }
    }
  );

  /**
   * GET /api/databases/:id/trends — Cache hit, commits, size and replica lag over a period.
   * Query params: from (ISO), to (ISO, default now).
   */
  app.get<{ Params: { id: string }; Querystring: PeriodQuerystring }>(
    "/api/databases/:id/trends",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { id } = request.params;
        if (!await verifyDbOwnership(id, request.auth.orgId)) {
          return reply.status(404).send({ error: "Database not found" });
        }
        const { planTier, isTrialActive } = request.auth;
        const period = parsePeriod(request.query, getLimits(planTier, isTrialActive).retentionDays);
        if ("error" in period) return reply.status(400).send(period);
        return reply.send(await trends(id, period.from, period.to));
      } catch (err) {
        request.log.error({ err }, "Failed to get trends");
        return reply.status(500).send({ error: "Failed to get trends" });
      }
    }
  );

  /**
   * GET /api/databases/:id/sessions — Sessions with blocking info: the latest, those of one
   * snapshot (`snapshotId`), or those nearest to a moment (`timestamp`). `snapshotId` is null
   * in the answer when nothing was collected then.
   */
  app.get<{
    Params: { id: string };
    Querystring: { timestamp?: string; snapshotId?: string };
  }>(
    "/api/databases/:id/sessions",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { id } = request.params;
        const { timestamp, snapshotId } = request.query;
        const at = timestamp === undefined ? undefined : new Date(timestamp);
        if (at && Number.isNaN(at.getTime())) return reply.status(400).send({ error: "timestamp must be a date" });

        if (!await verifyDbOwnership(id, request.auth.orgId)) {
          return reply.status(404).send({ error: "Database not found" });
        }

        let snapshot: { id: string; timestamp: Date } | null = null;
        if (snapshotId) {
          const [found] = await db
            .select({ id: snapshots.id, timestamp: snapshots.timestamp })
            .from(snapshots)
            .where(and(eq(snapshots.monitoredDbId, id), eq(snapshots.id, snapshotId)))
            .limit(1);
          snapshot = found ?? null;
        }
        if (!snapshot && at) snapshot = await snapshotAt(id, at);
        if (!snapshot && !snapshotId && !at) snapshot = await latestSnapshot(id);
        if (!snapshot) {
          return reply.send({ snapshotId: null, snapshotTimestamp: null, sessions: [] });
        }

        const sessions = await db
          .select()
          .from(sessionsSnapshot)
          .where(
            and(
              eq(sessionsSnapshot.monitoredDbId, id),
              eq(sessionsSnapshot.snapshotId, snapshot.id),
              // Both are written with the same time. It lets the index find them.
              gte(sessionsSnapshot.timestamp, new Date(snapshot.timestamp.getTime() - 1000)),
              lte(sessionsSnapshot.timestamp, new Date(snapshot.timestamp.getTime() + 1000))
            )
          )
          .orderBy(desc(sessionsSnapshot.stateDurationSeconds));

        return reply.send({
          snapshotId: snapshot.id,
          snapshotTimestamp: snapshot.timestamp,
          sessions: sessions.map((s) => ({
            pid: s.pid,
            usename: s.usename,
            applicationName: s.applicationName,
            clientAddr: s.clientAddr,
            state: s.state,
            stateDurationSeconds: s.stateDurationSeconds,
            queryText: s.queryText,
            queryStart: s.queryStart,
            waitEventType: s.waitEventType,
            waitEvent: s.waitEvent,
            blockingPid: s.blockingPid,
          })),
        });
      } catch (err) {
        request.log.error({ err }, "Failed to get sessions");
        return reply.status(500).send({ error: "Failed to get sessions" });
      }
    }
  );

  /**
   * GET /api/databases/:id/snapshots — Time-series snapshots.
   * serverConnectionCount covers every database on the server; peakConnectionCount is its highest
   * value in each step.
   * Query params: from (ISO), to (ISO), limit (default 200), timeframe ('15m' | '1h' | '6h' | '24h' | '7d' | 'all').
   */
  app.get<{
    Params: { id: string };
    Querystring: { from?: string; to?: string; limit?: string; timeframe?: string };
  }>(
    "/api/databases/:id/snapshots",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { id } = request.params;
        const { from, to, limit: limitStr, timeframe } = request.query;

        // Verify database belongs to this org
        if (!await verifyDbOwnership(id, request.auth.orgId)) {
          return reply.status(404).send({ error: "Database not found" });
        }

        const now = new Date();
        let startDate: Date | undefined;
        let endDate: Date | undefined = to ? new Date(to) : now;

        if (from) {
          startDate = new Date(from);
        } else if (timeframe) {
          switch (timeframe.toLowerCase()) {
            case "15m":
              startDate = new Date(now.getTime() - 15 * 60 * 1000);
              break;
            case "1h":
              startDate = new Date(now.getTime() - 60 * 60 * 1000);
              break;
            case "6h":
              startDate = new Date(now.getTime() - 6 * 60 * 60 * 1000);
              break;
            case "24h":
              startDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
              break;
            case "7d":
              startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
              break;
            case "all":
              startDate = undefined;
              break;
          }
        }

        // "The last hour" is a few seconds longer by the time it gets here. It must not get the
        // bigger steps of a longer range.
        const TOLERANCE_MS = 60 * 1000;
        const durationMs = startDate ? endDate.getTime() - startDate.getTime() - TOLERANCE_MS : Infinity;
        const isMultiHour = durationMs > 60 * 60 * 1000 || timeframe === "all";

        // For longer time ranges (> 1 hour or 'all'), bucket snapshots to prevent browser lag and cover the full range
        if (isMultiHour) {
          let intervalStr = "1 minute"; // 6h -> ~360 buckets
          if (durationMs > 45 * 24 * 60 * 60 * 1000 || timeframe === "all") {
            intervalStr = "6 hours"; // 90d -> ~360 buckets
          } else if (durationMs > 7 * 24 * 60 * 60 * 1000) {
            intervalStr = "2 hours"; // 30d -> ~360 buckets
          } else if (durationMs > 24 * 60 * 60 * 1000) {
            intervalStr = "30 minutes"; // 7d -> ~336 buckets
          } else if (durationMs > 6 * 60 * 60 * 1000) {
            intervalStr = "5 minutes"; // 24h -> ~288 buckets
          }

          try {
            // Raw SQL skips Drizzle's column mapping, so dates must be passed as strings
            const bucketQuery = sql`
              SELECT
                min(${snapshots.id}::text) AS id,
                date_bin(${sql.raw(`INTERVAL '${intervalStr}'`)}, ${snapshots.timestamp}, TIMESTAMPTZ '2000-01-01 00:00:00Z') AS timestamp,
                ROUND(AVG(${snapshots.connectionCount}))::int AS "connectionCount",
                ROUND(AVG(${snapshots.activeCount}))::int AS "activeCount",
                ROUND(AVG(${snapshots.idleCount}))::int AS "idleCount",
                ROUND(AVG(${snapshots.idleInTxnCount}))::int AS "idleInTxnCount",
                ROUND(AVG(${snapshots.idleInTxnAbortedCount}))::int AS "idleInTxnAbortedCount",
                MAX(${snapshots.maxConnections})::int AS "maxConnections",
                ROUND(AVG(${serverCount}))::int AS "serverConnectionCount",
                MAX(${serverCount})::int AS "peakConnectionCount"
              FROM ${snapshots}
              WHERE ${snapshots.monitoredDbId} = ${id}
                ${startDate ? sql`AND ${snapshots.timestamp} >= ${startDate.toISOString()}::timestamptz` : sql``}
                ${endDate ? sql`AND ${snapshots.timestamp} <= ${endDate.toISOString()}::timestamptz` : sql``}
              GROUP BY date_bin(${sql.raw(`INTERVAL '${intervalStr}'`)}, ${snapshots.timestamp}, TIMESTAMPTZ '2000-01-01 00:00:00Z')
              ORDER BY timestamp DESC
              LIMIT 600
            `;

            const bucketRows = await db.execute<{
              id: string;
              timestamp: string | Date;
              connectionCount: number;
              activeCount: number;
              idleCount: number;
              idleInTxnCount: number;
              idleInTxnAbortedCount: number;
              maxConnections: number;
              serverConnectionCount: number;
              peakConnectionCount: number;
            }>(bucketQuery);

            const bucketList = (bucketRows as unknown as Array<{
              id: string;
              timestamp: string | Date;
              connectionCount: number;
              activeCount: number;
              idleCount: number;
              idleInTxnCount: number;
              idleInTxnAbortedCount: number;
              maxConnections: number;
              serverConnectionCount: number;
              peakConnectionCount: number;
            }>) ?? [];

            if (bucketList.length > 0) {
              const formatted = bucketList.map((r) => ({
                id: String(r.id),
                timestamp: new Date(r.timestamp).toISOString(),
                connectionCount: Number(r.connectionCount ?? 0),
                activeCount: Number(r.activeCount ?? 0),
                idleCount: Number(r.idleCount ?? 0),
                idleInTxnCount: Number(r.idleInTxnCount ?? 0),
                idleInTxnAbortedCount: Number(r.idleInTxnAbortedCount ?? 0),
                maxConnections: Number(r.maxConnections ?? 100),
                serverConnectionCount: Number(r.serverConnectionCount ?? 0),
                peakConnectionCount: Number(r.peakConnectionCount ?? 0),
              }));
              return reply.send({ snapshots: formatted });
            }
          } catch (bucketErr) {
            request.log.warn({ bucketErr }, "Date bin aggregation failed, falling back to raw snapshot query");
          }
        }

        // Standard raw snapshot query (used for <= 1 hour or as fallback)
        const limit = Math.min(parseInt(limitStr ?? (timeframe ? "500" : "200"), 10), 1000);
        const conditions = [eq(snapshots.monitoredDbId, id)];

        if (startDate) {
          conditions.push(gte(snapshots.timestamp, startDate));
        }
        if (endDate) {
          conditions.push(lte(snapshots.timestamp, endDate));
        }

        const rawResult = await db
          .select({
            id: snapshots.id,
            timestamp: snapshots.timestamp,
            connectionCount: snapshots.connectionCount,
            activeCount: snapshots.activeCount,
            idleCount: snapshots.idleCount,
            idleInTxnCount: snapshots.idleInTxnCount,
            idleInTxnAbortedCount: snapshots.idleInTxnAbortedCount,
            maxConnections: snapshots.maxConnections,
            serverConnectionCount: serverCount,
            peakConnectionCount: serverCount,
          })
          .from(snapshots)
          .where(and(...conditions))
          .orderBy(desc(snapshots.timestamp))
          .limit(limit);

        // If fallback query returned more than 400 snapshots, downsample evenly
        if (rawResult.length > 400) {
          const step = Math.ceil(rawResult.length / 300);
          const sampled = rawResult.filter((_, idx) => idx % step === 0);
          return reply.send({ snapshots: sampled });
        }

        return reply.send({ snapshots: rawResult });
      } catch (err) {
        request.log.error({ err }, "Failed to get snapshots");
        return reply.status(500).send({ error: "Failed to get snapshots" });
      }
    }
  );

  /**
   * GET /api/databases/:id/hints — Active or historical root-cause hints.
   */
  app.get<{
    Params: { id: string };
    Querystring: {
      hours?: string;
      severity?: string;
      ruleType?: string;
      limit?: string;
      offset?: string;
    };
  }>(
    "/api/databases/:id/hints",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { id } = request.params;
        const { hours, severity, ruleType, limit, offset } = request.query;

        // Verify database belongs to this org
        if (!await verifyDbOwnership(id, request.auth.orgId)) {
          return reply.status(404).send({ error: "Database not found" });
        }

        const conditions = [eq(rootCauseHints.monitoredDbId, id)];

        const parsedHours = hours !== undefined ? parseFloat(hours) : 24;
        if (parsedHours > 0) {
          const fromTime = new Date(Date.now() - parsedHours * 60 * 60 * 1000);
          conditions.push(gte(rootCauseHints.detectedAt, fromTime));
        }

        if (severity && severity !== "all") {
          conditions.push(eq(rootCauseHints.severity, severity));
        }

        if (ruleType && ruleType !== "all") {
          conditions.push(eq(rootCauseHints.ruleType, ruleType));
        }

        const parsedLimit = limit ? Math.min(Math.max(1, parseInt(limit, 10)), 500) : 200;
        const parsedOffset = offset ? Math.max(0, parseInt(offset, 10)) : 0;

        const hints = await db
          .select()
          .from(rootCauseHints)
          .where(and(...conditions))
          .orderBy(desc(rootCauseHints.detectedAt))
          .limit(parsedLimit)
          .offset(parsedOffset);

        return reply.send({
          hints: hints.map((h) => ({
            id: h.id,
            ruleType: h.ruleType,
            severity: h.severity,
            title: h.title,
            description: h.description,
            metadata: h.metadata,
            detectedAt: h.detectedAt,
          })),
        });
      } catch (err) {
        request.log.error({ err }, "Failed to get hints");
        return reply.status(500).send({ error: "Failed to get hints" });
      }
    }
  );

  /**
   * GET /api/databases/:id/live-sessions — Server-Sent Events stream for real-time sessions.
   */
  app.get<{ Params: { id: string } }>(
    "/api/databases/:id/live-sessions",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      const { id } = request.params;

      const mdb = await verifyDbOwnership(id, request.auth.orgId);
      if (!mdb) {
        return reply.status(404).send({ error: "Database not found" });
      }

      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });

      // 1. Send immediate state from in-memory cache or single cold query
      const cached = sessionBroadcaster.getLatest(id);
      if (cached) {
        reply.raw.write(`data: ${JSON.stringify(cached)}\n\n`);
      } else {
        try {
          const [latestSnapshot] = await db
            .select({ id: snapshots.id, timestamp: snapshots.timestamp })
            .from(snapshots)
            .where(eq(snapshots.monitoredDbId, id))
            .orderBy(desc(snapshots.timestamp))
            .limit(1);

          if (latestSnapshot) {
            const sessions = await db
              .select()
              .from(sessionsSnapshot)
              .where(
                and(
                  eq(sessionsSnapshot.monitoredDbId, id),
                  eq(sessionsSnapshot.snapshotId, latestSnapshot.id)
                )
              );

            const initialData = {
              snapshotId: latestSnapshot.id,
              timestamp: latestSnapshot.timestamp,
              sessions,
            };
            sessionBroadcaster.publish(id, initialData);
            reply.raw.write(`data: ${JSON.stringify(initialData)}\n\n`);
          } else {
            reply.raw.write(`data: ${JSON.stringify({ sessions: [] })}\n\n`);
          }
        } catch (err) {
          request.log.error({ err }, "Error fetching initial SSE session snapshot");
        }
      }

      // 2. Subscribe to push events (0 database queries per interval across all N clients)
      const unsubscribe = sessionBroadcaster.subscribe(id, (payload) => {
        try {
          reply.raw.write(`data: ${JSON.stringify(payload)}\n\n`);
        } catch {
          // ignore write errors if client disconnected abruptly
        }
      });

      request.raw.on("close", () => {
        unsubscribe();
      });
    }
  );

  /**
   * GET /api/databases/:id/rollups — Get continuous pre-aggregated metrics.
   */
  app.get<{
    Params: { id: string };
    Querystring: { resolution?: string; hours?: string };
  }>(
    "/api/databases/:id/rollups",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { id } = request.params;
        const { resolution = "5m", hours = "24" } = request.query;

        if (!await verifyDbOwnership(id, request.auth.orgId)) {
          return reply.status(404).send({ error: "Database not found" });
        }

        const parsedHours = Math.max(1, parseFloat(hours));
        const fromTime = new Date(Date.now() - parsedHours * 60 * 60 * 1000);

        const rollups = await db
          .select()
          .from(metricRollups)
          .where(
            and(
              eq(metricRollups.monitoredDbId, id),
              eq(metricRollups.resolution, resolution),
              gte(metricRollups.bucket, fromTime)
            )
          )
          .orderBy(desc(metricRollups.bucket))
          .limit(500);

        return reply.send({ rollups });
      } catch (err) {
        request.log.error({ err }, "Failed to get metric rollups");
        return reply.status(500).send({ error: "Failed to get rollups" });
      }
    }
  );
}
