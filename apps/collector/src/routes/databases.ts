import type { FastifyInstance } from "fastify";
import { db, monitoredDatabases, organizations } from "@pgvitals/db";
import { eq, and } from "drizzle-orm";
import { encrypt } from "../lib/encryption.js";
import { config } from "../config.js";
import { scheduleDatabase, unscheduleDatabase } from "../collector/scheduler.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { checkDatabaseLimit, getLimits } from "../middleware/plan-limits.js";
import { inspectDatabase } from "../lib/inspect-database.js";
import { describeError } from "../lib/describe-error.js";
import { createRecommendedRules } from "../alerting/default-rules.js";

interface RegisterDatabaseBody {
  name: string;
  connectionString: string;
  environment?: "production" | "staging" | "development";
}

export default async function databaseRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /api/databases — List all monitored databases.
   */
  app.get("/api/databases", { preHandler: [authMiddleware] }, async (request, reply) => {
    try {
      const orgId = request.auth.orgId;

      const databases = await db
        .select({
          id: monitoredDatabases.id,
          name: monitoredDatabases.name,
          environment: monitoredDatabases.environment,
          isActive: monitoredDatabases.isActive,
          createdAt: monitoredDatabases.createdAt,
        })
        .from(monitoredDatabases)
        .where(eq(monitoredDatabases.orgId, orgId));

      return reply.send({ databases });
    } catch (err) {
      request.log.error({ err }, "Failed to list databases");
      return reply.status(500).send({ error: "Failed to list databases" });
    }
  });

  /**
   * POST /api/databases — Register a new monitored database.
   */
  app.post<{ Body: RegisterDatabaseBody }>(
    "/api/databases",
    { preHandler: [authMiddleware, checkDatabaseLimit, requireRole('owner', 'admin')] },
    async (request, reply) => {
      try {
        const { environment } = request.body;
        const name = request.body.name?.trim();
        const connectionString = request.body.connectionString?.trim();

        if (!name || !connectionString) {
          return reply.status(400).send({
            error: "name and connectionString are required",
          });
        }

        const orgId = request.auth.orgId;

        // Encrypt the connection string
        const encryptedConnectionString = encrypt(connectionString, config.encryptionKey);

        const { alertingEnabled } = getLimits(request.auth.planTier, request.auth.isTrialActive);

        const newDb = await db.transaction(async (tx) => {
          const [created] = await tx
            .insert(monitoredDatabases)
            .values({
              orgId,
              name,
              connectionStringEncrypted: encryptedConnectionString,
              environment: environment ?? "production",
            })
            .returning({
              id: monitoredDatabases.id,
              name: monitoredDatabases.name,
              environment: monitoredDatabases.environment,
              isActive: monitoredDatabases.isActive,
              createdAt: monitoredDatabases.createdAt,
            });
          if (alertingEnabled) await createRecommendedRules(tx, created.id);
          return created;
        });

        // Add to the collection schedule
        await scheduleDatabase(newDb.id, newDb.name, request.log);

        return reply.status(201).send({ database: newDb });
      } catch (err) {
        request.log.error({ err }, "Failed to register database");
        return reply.status(500).send({ error: "Failed to register database" });
      }
    }
  );

  /**
   * GET /api/databases/:id — Get a single database's details.
   */
  app.get<{ Params: { id: string } }>(
    "/api/databases/:id",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { id } = request.params;

        const [database] = await db
          .select({
            id: monitoredDatabases.id,
            name: monitoredDatabases.name,
            environment: monitoredDatabases.environment,
            isActive: monitoredDatabases.isActive,
            cpuCores: monitoredDatabases.cpuCores,
            createdAt: monitoredDatabases.createdAt,
          })
          .from(monitoredDatabases)
          .where(and(eq(monitoredDatabases.id, id), eq(monitoredDatabases.orgId, request.auth.orgId)))
          .limit(1);

        if (!database) {
          return reply.status(404).send({ error: "Database not found" });
        }

        return reply.send({ database });
      } catch (err) {
        request.log.error({ err }, "Failed to get database");
        return reply.status(500).send({ error: "Failed to get database" });
      }
    }
  );

  /**
   * PATCH /api/databases/:id — Set the server's CPU cores, or null to turn off the CPU pressure check.
   */
  app.patch<{ Params: { id: string }; Body: { cpuCores: number | null } }>(
    "/api/databases/:id",
    { preHandler: [authMiddleware, requireRole('owner', 'admin')] },
    async (request, reply) => {
      const cpuCores = request.body?.cpuCores;
      if (cpuCores !== null && !(Number.isInteger(cpuCores) && cpuCores >= 1 && cpuCores <= 1024)) {
        return reply.status(400).send({ error: "CPU cores must be a whole number from 1 to 1024" });
      }
      try {
        const [updated] = await db
          .update(monitoredDatabases)
          .set({ cpuCores })
          .where(
            and(
              eq(monitoredDatabases.id, request.params.id),
              eq(monitoredDatabases.orgId, request.auth.orgId)
            )
          )
          .returning({ id: monitoredDatabases.id, cpuCores: monitoredDatabases.cpuCores });
        if (!updated) return reply.status(404).send({ error: "Database not found" });
        return reply.send({ database: updated });
      } catch (err) {
        request.log.error({ err }, "Failed to update database");
        return reply.status(500).send({ error: "Failed to update database" });
      }
    }
  );

  /**
   * DELETE /api/databases/:id — Remove a monitored database and all its data.
   */
  app.delete<{ Params: { id: string } }>(
    "/api/databases/:id",
    { preHandler: [authMiddleware, requireRole('owner')] },
    async (request, reply) => {
      try {
        const { id } = request.params;

        // Verify it exists and belongs to this org
        const [existing] = await db
          .select({ id: monitoredDatabases.id, name: monitoredDatabases.name })
          .from(monitoredDatabases)
          .where(and(eq(monitoredDatabases.id, id), eq(monitoredDatabases.orgId, request.auth.orgId)))
          .limit(1);

        if (!existing) {
          return reply.status(404).send({ error: "Database not found" });
        }

        // Remove from BullMQ schedule
        await unscheduleDatabase(id, request.log);

        // Delete from DB (cascades to snapshots, sessions_snapshot, root_cause_hints)
        await db
          .delete(monitoredDatabases)
          .where(eq(monitoredDatabases.id, id));

        request.log.info({ id, name: existing.name }, "Database deleted");

        return reply.send({ success: true, deleted: existing });
      } catch (err) {
        request.log.error({ err }, "Failed to delete database");
        return reply.status(500).send({ error: "Failed to delete database" });
      }
    }
  );

  /**
   * POST /api/databases/validate — Tries a connection before it is saved.
   * Returns the version, the connection limit, and what the user may see and do.
   */
  app.post<{ Body: { connectionString?: string } | undefined }>(
    "/api/databases/validate",
    { preHandler: [authMiddleware, requireRole('owner', 'admin')] },
    async (request, reply) => {
      const connectionString = request.body?.connectionString?.trim();
      if (!connectionString) return reply.status(400).send({ error: "Enter the address of the database" });
      if (!/^postgres(ql)?:\/\//.test(connectionString)) {
        return reply.status(400).send({ error: "The address must start with postgresql://" });
      }
      try {
        return reply.send({ details: await inspectDatabase(connectionString, request.log) });
      } catch (err) {
        return reply.status(400).send({ error: describeError(err) });
      }
    }
  );
}
