import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, asc, eq } from "drizzle-orm";
import { db, indexRecommendations, monitoredDatabases } from "@pgvitals/db";
import { isHypoPGAvailable, simulateIndex } from "../collector/hypopg-simulator.js";
import { analyzeIndexes } from "../collector/index-advisor.js";
import { config } from "../config.js";
import { lastCheck } from "../lib/check-status.js";
import { verifyDbOwnership } from "../lib/db-ownership.js";
import { decrypt } from "../lib/encryption.js";
import { hideErrors } from "../lib/route-errors.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { requireFeature } from "../middleware/plan-limits.js";

/* ===================================================================
   Index Advisor Routes
   =================================================================== */

type Request = FastifyRequest<{ Params: { id: string; recId: string }; Body: { indexDdl?: unknown; testQuery?: unknown } | undefined }>;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export default async function indexRoutes(app: FastifyInstance): Promise<void> {
  hideErrors(app, "Failed to load or change the index advice");
  const owned = async (request: Request, reply: FastifyReply) => {
    if (!(await verifyDbOwnership(request.params.id, request.auth.orgId))) {
      return reply.status(404).send({ error: "Database not found" });
    }
  };
  const paid = requireFeature("indexAdvisorEnabled");
  const read = { preHandler: [authMiddleware, owned, paid] as never };
  const edit = { preHandler: [authMiddleware, owned, requireRole("owner", "admin"), paid] as never };

  /** GET — all advice, also dismissed, and how the last check went. */
  app.get("/api/databases/:id/index-recommendations", read, async (request: Request, reply) => {
    const { id } = request.params;
    const r = indexRecommendations;
    const [rows, { at, error }] = await Promise.all([
      db.select().from(r).where(eq(r.monitoredDbId, id)).orderBy(asc(r.tableName), asc(r.indexName)),
      lastCheck(id, "indexes"),
    ]);
    return reply.send({
      checkedAt: at,
      error,
      access: request.auth.role === "member" ? "view" : "edit",
      recommendations: rows.map(({ metadata, detectedAt, dismissedAt, ...row }) => ({
        ...row,
        metadata,
        detectedAt: detectedAt.toISOString(),
        dismissedAt: dismissedAt?.toISOString() ?? null,
      })),
    });
  });

  const setDismissed = (dismissed: boolean) => async (request: Request, reply: FastifyReply) => {
    const { id, recId } = request.params;
    const [updated] = UUID.test(recId)
      ? await db
          .update(indexRecommendations)
          .set({ dismissed, dismissedAt: dismissed ? new Date() : null })
          .where(and(eq(indexRecommendations.id, recId), eq(indexRecommendations.monitoredDbId, id)))
          .returning({ id: indexRecommendations.id })
      : [];
    return updated ? reply.send({ success: true }) : reply.status(404).send({ error: "Recommendation not found" });
  };
  app.post("/api/databases/:id/index-recommendations/:recId/dismiss", edit, setDismissed(true));
  app.post("/api/databases/:id/index-recommendations/:recId/restore", edit, setDismissed(false));

  /** POST — checks the indexes now. */
  app.post("/api/databases/:id/index-recommendations/analyze", read, async (request: Request, reply) => {
    const result = await analyzeIndexes(request.params.id, request.log);
    return "error" in result ? reply.status(502).send({ error: `The database can't be read: ${result.error}` }) : reply.send(result);
  });

  /** POST — compares the plan of a query with and without an index that HypoPG pretends to have. */
  app.post("/api/databases/:id/indexes/simulate", read, async (request: Request, reply) => {
    const { indexDdl, testQuery } = request.body ?? {};
    if (typeof indexDdl !== "string" || typeof testQuery !== "string" || !indexDdl.trim() || !testQuery.trim()) {
      return reply.status(400).send({ error: "indexDdl and testQuery are required" });
    }
    const [row] = await db
      .select({ encrypted: monitoredDatabases.connectionStringEncrypted })
      .from(monitoredDatabases)
      .where(eq(monitoredDatabases.id, request.params.id));
    const connectionString = decrypt(row.encrypted, config.encryptionKey);
    if (!(await isHypoPGAvailable(connectionString))) {
      return reply.status(400).send({ error: "HypoPG extension is not installed on this database. Run: CREATE EXTENSION hypopg;" });
    }
    try {
      const result = await simulateIndex(connectionString, indexDdl, testQuery, request.log);
      if (result) return reply.send(result);
    } catch (err) {
      return reply.status(400).send({ error: `Simulation failed: ${err instanceof Error ? err.message : String(err)}` });
    }
    return reply.status(400).send({ error: "Simulation failed. Check the index and the query." });
  });
}
