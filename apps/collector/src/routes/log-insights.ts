import type { FastifyInstance } from "fastify";
import { db, logInsights } from "@pgvitals/db";
import { and, desc, eq, gt, lte } from "drizzle-orm";
import { eventCounts } from "../collector/event-counts.js";
import { verifyDbOwnership } from "../lib/db-ownership.js";
import { parsePeriod, type PeriodQuerystring } from "../lib/period.js";
import { authMiddleware } from "../middleware/auth.js";
import { getLimits } from "../middleware/plan-limits.js";

/* ===================================================================
   Log Insights Routes — deadlocks, rollbacks and other events, counted
   by PostgreSQL. Its log files aren't read.
   =================================================================== */

const MAX_EVENTS = 1000;

export default async function logInsightRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /api/databases/:id/log-insights — What was noticed in a period, newest first.
   * Query: from (ISO), to (ISO, default now). `complete` is false when there was more.
   */
  app.get<{ Params: { id: string }; Querystring: PeriodQuerystring }>(
    "/api/databases/:id/log-insights",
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

        const l = logInsights;
        const insights = await db
          .select({
            id: l.id, capturedAt: l.capturedAt, severity: l.severity, errorType: l.errorType, errorMessage: l.errorMessage,
            errorCount: l.errorCount, share: l.share, sampleQuery: l.sampleQuery, databaseName: l.databaseName, userName: l.userName,
          })
          .from(l)
          .where(and(eq(l.monitoredDbId, id), gt(l.capturedAt, period.from), lte(l.capturedAt, period.to)))
          .orderBy(desc(l.capturedAt))
          .limit(MAX_EVENTS + 1);
        return reply.send({ insights: insights.slice(0, MAX_EVENTS), complete: insights.length <= MAX_EVENTS });
      } catch (err) {
        request.log.error({ err }, "Failed to get log insights");
        return reply.status(500).send({ error: "Failed to get log insights" });
      }
    }
  );

  /**
   * GET /api/databases/:id/error-stats — Deadlocks, rollbacks, conflicts and temp files in a period.
   * Query: from (ISO), to (ISO, default now).
   */
  app.get<{ Params: { id: string }; Querystring: PeriodQuerystring }>(
    "/api/databases/:id/error-stats",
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
        return reply.send(await eventCounts(id, period.from, period.to));
      } catch (err) {
        request.log.error({ err }, "Failed to get error stats");
        return reply.status(500).send({ error: "Failed to get error stats" });
      }
    }
  );
}
