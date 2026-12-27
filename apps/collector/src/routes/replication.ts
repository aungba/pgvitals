import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db, replicationSlotSnapshots, replicationSnapshots } from "@pgvitals/db";
import { lastCheck } from "../lib/check-status.js";
import { verifyDbOwnership } from "../lib/db-ownership.js";
import { hideErrors } from "../lib/route-errors.js";
import { authMiddleware } from "../middleware/auth.js";

/* ===================================================================
   Replication Routes — replicas and slots found by the last check.
   Ones that are gone since then aren't listed.
   =================================================================== */

const HOUR_MS = 60 * 60_000;
const MAX_HOURS = 168;
const POINTS = 144;

type Request = FastifyRequest<{ Params: { id: string }; Querystring: { hours?: string; replica?: string } }>;

export default async function replicationRoutes(app: FastifyInstance): Promise<void> {
  hideErrors(app, "Failed to load replication");
  const owned = async (request: Request, reply: FastifyReply) => {
    if (!(await verifyDbOwnership(request.params.id, request.auth.orgId))) {
      return reply.status(404).send({ error: "Database not found" });
    }
  };
  const read = { preHandler: [authMiddleware, owned] as never };

  /** GET — `capturedAt` is when the check last worked, `error` why the latest one didn't. */
  app.get("/api/databases/:id/replication", read, async (request: Request, reply) => {
    const { id } = request.params;
    const r = replicationSnapshots;
    const { at, error } = await lastCheck(id, "replication");
    const rows = at
      ? await db.select().from(r).where(and(eq(r.monitoredDbId, id), eq(r.capturedAt, new Date(at)))).orderBy(desc(r.byteLag))
      : [];
    return reply.send({ replicas: rows.map(({ monitoredDbId: _, ...row }) => row), capturedAt: at, error });
  });

  /** GET — how far each replica was behind. Each point is the worst of its part of the period. */
  app.get("/api/databases/:id/replication/history", read, async (request: Request, reply) => {
    const r = replicationSnapshots;
    const hours = Math.min(Math.max(parseInt(request.query.hours ?? "24", 10) || 24, 1), MAX_HOURS);
    const step = `${Math.max(300, Math.round((hours * 3600) / POINTS))} seconds`;
    const history = await db
      .select({
        at: sql<string>`date_bin(${step}::interval, ${r.capturedAt}, 'epoch')`.as("slot"),
        replicaName: r.replicaName,
        byteLag: sql<number>`MAX(${r.byteLag})::float8`,
        timeLagSeconds: sql<number | null>`MAX(${r.timeLagSeconds})::float8`,
      })
      .from(r)
      .where(
        and(
          eq(r.monitoredDbId, request.params.id),
          gte(r.capturedAt, new Date(Date.now() - hours * HOUR_MS)),
          request.query.replica ? eq(r.replicaName, request.query.replica) : undefined
        )
      )
      .groupBy(sql`slot`, r.replicaName)
      .orderBy(sql`slot`);
    return reply.send({ history: history.map(({ at, ...h }) => ({ capturedAt: new Date(at).toISOString(), ...h })) });
  });

  /** GET — replication slots and the WAL they hold. */
  app.get("/api/databases/:id/replication/slots", read, async (request: Request, reply) => {
    const { id } = request.params;
    const s = replicationSlotSnapshots;
    const { at, error } = await lastCheck(id, "slots");
    const rows = at
      ? await db.select().from(s).where(and(eq(s.monitoredDbId, id), eq(s.capturedAt, new Date(at)))).orderBy(desc(s.retainedBytes))
      : [];
    return reply.send({ slots: rows.map(({ monitoredDbId: _, inactiveDurationSeconds: __, ...row }) => row), capturedAt: at, error });
  });
}
