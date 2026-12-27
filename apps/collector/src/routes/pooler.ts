import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, eq, gt, sql } from "drizzle-orm";
import { db, monitoredDatabases, poolerSnapshots } from "@pgvitals/db";
import { poolerAddressError, readPools, savePools } from "../collector/pooler-collector.js";
import { config } from "../config.js";
import { forgetCheck, lastCheck } from "../lib/check-status.js";
import { verifyDbOwnership } from "../lib/db-ownership.js";
import { describeError } from "../lib/describe-error.js";
import { encrypt } from "../lib/encryption.js";
import { hideErrors } from "../lib/route-errors.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";

/* ===================================================================
   Pooler Routes — PgBouncer's pools, and the address to read them from.
   The address has a password, so it is never sent back.
   =================================================================== */

const DAY_MS = 24 * 60 * 60_000;
/** Length of the encrypted column, less what encryption adds. */
const MAX_ADDRESS = 1000;

type Request = FastifyRequest<{ Params: { id: string }; Body: { address?: unknown } | undefined }>;

export default async function poolerRoutes(app: FastifyInstance): Promise<void> {
  hideErrors(app, "Failed to load or change the PgBouncer setup");
  const owned = async (request: Request, reply: FastifyReply) => {
    if (!(await verifyDbOwnership(request.params.id, request.auth.orgId))) {
      return reply.status(404).send({ error: "Database not found" });
    }
  };
  const read = { preHandler: [authMiddleware, owned] as never };
  const edit = { preHandler: [authMiddleware, owned, requireRole("owner", "admin")] as never };

  /** Tries the address in the request. Answers the request itself and returns null when it can't be used. */
  async function tryAddress(request: Request, reply: FastifyReply) {
    const address = request.body?.address;
    const problem = poolerAddressError(address) ?? ((address as string).length > MAX_ADDRESS ? "The address is too long" : null);
    if (problem) {
      reply.status(400).send({ error: problem });
      return null;
    }
    const trimmed = (address as string).trim();
    try {
      return { address: trimmed, pools: await readPools(trimmed) };
    } catch (err) {
      reply.status(400).send({ error: `PgBouncer can't be read: ${describeError(err)}` });
      return null;
    }
  }

  /** GET — whether PgBouncer is set up, how the last check went, and the pools it found. */
  app.get("/api/databases/:id/pooler", read, async (request: Request, reply) => {
    const { id } = request.params;
    const [row] = await db
      .select({ address: monitoredDatabases.pgbouncerConnectionStringEncrypted })
      .from(monitoredDatabases)
      .where(eq(monitoredDatabases.id, id));
    const { at, error } = await lastCheck(id, "pooler");
    const p = poolerSnapshots;
    const pools = at
      ? await db
          .select({
            poolName: p.poolName, userName: p.userName, clActive: p.clActive, clWaiting: p.clWaiting,
            svActive: p.svActive, svIdle: p.svIdle, maxWaitMs: p.maxWaitMs,
          })
          .from(p)
          .where(and(eq(p.monitoredDbId, id), eq(p.capturedAt, new Date(at))))
          .orderBy(p.poolName, p.userName)
      : [];
    return reply.send({
      configured: !!row?.address,
      access: request.auth.role === "member" ? "view" : "edit",
      checkedAt: at,
      error,
      pools,
    });
  });

  /** GET — the last 24 hours, all pools together. Each point is the worst check of its 5 minutes. */
  app.get("/api/databases/:id/pooler/history", read, async (request: Request, reply) => {
    const p = poolerSnapshots;
    const perCheck = db
      .select({
        at: p.capturedAt,
        waiting: sql<number>`SUM(${p.clWaiting})`.as("waiting"),
        active: sql<number>`SUM(${p.clActive})`.as("active"),
        wait: sql<number>`MAX(${p.maxWaitMs})`.as("wait"),
      })
      .from(p)
      .where(and(eq(p.monitoredDbId, request.params.id), gt(p.capturedAt, new Date(Date.now() - DAY_MS))))
      .groupBy(p.capturedAt)
      .as("checks");
    const history = await db
      .select({
        at: sql<string>`date_bin('5 minutes', ${perCheck.at}, 'epoch')`.as("slot"),
        clWaiting: sql<number>`MAX(${perCheck.waiting})::int`,
        clActive: sql<number>`MAX(${perCheck.active})::int`,
        maxWaitMs: sql<number | null>`MAX(${perCheck.wait})::float8`,
      })
      .from(perCheck)
      .groupBy(sql`slot`)
      .orderBy(sql`slot`);
    return reply.send({ history: history.map((h) => ({ ...h, at: new Date(h.at).toISOString() })) });
  });

  /** POST — tries an address without saving it. */
  app.post("/api/databases/:id/pooler/test", edit, async (request: Request, reply) => {
    const tried = await tryAddress(request, reply);
    return tried ? reply.send({ success: true, pools: tried.pools.length }) : reply;
  });

  /** PUT — saves an address, once it has been shown to work. */
  app.put("/api/databases/:id/pooler", edit, async (request: Request, reply) => {
    const { id } = request.params;
    const tried = await tryAddress(request, reply);
    if (!tried) return reply;
    await db
      .update(monitoredDatabases)
      .set({ pgbouncerConnectionStringEncrypted: encrypt(tried.address, config.encryptionKey) })
      .where(eq(monitoredDatabases.id, id));
    await savePools(id, tried.pools);
    return reply.send({ success: true, pools: tried.pools.length });
  });

  /** DELETE — forgets the address and everything read from it. */
  app.delete("/api/databases/:id/pooler", edit, async (request: Request, reply) => {
    const { id } = request.params;
    await db.update(monitoredDatabases).set({ pgbouncerConnectionStringEncrypted: null }).where(eq(monitoredDatabases.id, id));
    await db.delete(poolerSnapshots).where(eq(poolerSnapshots.monitoredDbId, id));
    await forgetCheck(id, "pooler");
    return reply.send({ success: true });
  });
}
