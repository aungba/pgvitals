import type { FastifyInstance } from "fastify";
import { db, schemaEvents, schemaSnapshots } from "@pgvitals/db";
import { and, count, desc, eq, gte, lte } from "drizzle-orm";
import { verifyDbOwnership } from "../lib/db-ownership.js";
import type { PeriodQuerystring } from "../lib/period.js";
import { authMiddleware } from "../middleware/auth.js";

/* ===================================================================
   Schema Events Routes — spec §2.13
   =================================================================== */

export default async function schemaEventRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /api/databases/:id/schema-events — Schema changes, newest first.
   * Query: from and to (when they were found, ISO dates), limit (default 100, at most 1000).
   * `total` counts all of the period, `checkedAt` is the last comparison.
   */
  app.get<{ Params: { id: string }; Querystring: PeriodQuerystring & { limit?: string } }>(
    "/api/databases/:id/schema-events",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      const { id } = request.params;
      const limit = Math.min(Math.max(parseInt(request.query.limit ?? "100", 10) || 100, 1), 1000);
      const [from, to] = [request.query.from, request.query.to].map((d) => (d ? new Date(d) : undefined));
      if ([from, to].some((d) => d && Number.isNaN(d.getTime()))) {
        return reply.status(400).send({ error: "from and to must be dates" });
      }

      try {
        if (!(await verifyDbOwnership(id, request.auth.orgId))) {
          return reply.status(404).send({ error: "Database not found" });
        }

        const e = schemaEvents;
        const matching = and(eq(e.monitoredDbId, id), from && gte(e.detectedAt, from), to && lte(e.detectedAt, to));
        const [events, [{ total }], [newest]] = await Promise.all([
          db
            .select({ id: e.id, eventType: e.eventType, objectName: e.objectName, detectedAt: e.detectedAt, details: e.details })
            .from(e).where(matching).orderBy(desc(e.detectedAt), e.objectName).limit(limit),
          db.select({ total: count() }).from(e).where(matching),
          db.select({ at: schemaSnapshots.capturedAt }).from(schemaSnapshots)
            .where(eq(schemaSnapshots.monitoredDbId, id)).orderBy(desc(schemaSnapshots.capturedAt)).limit(1),
        ]);
        return reply.send({ events, total, checkedAt: newest?.at ?? null });
      } catch (err) {
        request.log.error({ err }, "Failed to list schema events");
        return reply.status(500).send({ error: "Failed to list schema events" });
      }
    }
  );
}
