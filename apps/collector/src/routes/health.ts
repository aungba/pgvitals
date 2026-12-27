import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { autovacuumStarvationEvents, db, dbHealthSnapshots, monitoredDatabases, tableBloatStats, tableSizeHistory } from "@pgvitals/db";
import { readAutovacuum, USER_TABLES } from "../collector/autovacuum.js";
import { XID_LIMIT } from "../collector/vacuum-health-collector.js";
import { config } from "../config.js";
import { added } from "../lib/counters.js";
import { verifyDbOwnership } from "../lib/db-ownership.js";
import { decrypt } from "../lib/encryption.js";
import { safeQuery } from "../lib/safe-query.js";
import { hideErrors } from "../lib/route-errors.js";
import { authMiddleware } from "../middleware/auth.js";
import { requireFeature } from "../middleware/plan-limits.js";

/* ===================================================================
   Health Routes — vacuum, storage, and the numbers of the whole database
   =================================================================== */

const DAY_MS = 24 * 60 * 60_000;

type Request = FastifyRequest<{ Params: { id: string } }>;
type HealthRow = typeof dbHealthSnapshots.$inferSelect;

const percent = (part: number, whole: number) => Math.round((part / whole) * 10000) / 100;

function serializeHealth({ monitoredDbId: _, metrics, ...row }: HealthRow) {
  const { archive_failing, archive_enabled } = metrics as { archive_failing?: boolean; archive_enabled?: boolean };
  return {
    ...row,
    // Rows from before the update measured this against autovacuum_freeze_max_age
    xidPercentUsed: row.xidAge === null ? null : percent(row.xidAge, XID_LIMIT),
    /** Null when unknown. */
    archiveEnabled: archive_enabled ?? null,
    archiveFailing: archive_failing ?? null,
  };
}

const COUNTERS = {
  commits: "xactCommit", rollbacks: "xactRollback", deadlocks: "deadlocksCount", conflicts: "conflictsCount",
  tempFileBytes: "tempFileBytes", checkpointsRequested: "checkpointsRequested", checkpointsTimed: "checkpointsTimed",
  checkpointWriteMs: "checkpointWriteTime", checkpointSyncMs: "checkpointSyncTime",
  archivedWal: "archivedWalCount", failedWal: "failedWalCount",
} as const satisfies Record<string, keyof HealthRow>;

/** What was added to each counter between the first and the last row. Null when there is nothing to compare. */
export function dayTotals(rows: HealthRow[]): Record<keyof typeof COUNTERS, number | null> {
  const total = (column: (typeof COUNTERS)[keyof typeof COUNTERS]) => {
    const values = rows.flatMap((r) => (r[column] === null ? [] : [r[column]]));
    return values.length < 2 ? null : values.slice(1).reduce((sum, value, i) => sum + added(value, values[i]), 0);
  };
  return Object.fromEntries(Object.entries(COUNTERS).map(([name, column]) => [name, total(column)])) as never;
}

export default async function healthRoutes(app: FastifyInstance): Promise<void> {
  hideErrors(app, "Failed to load the health numbers");
  const owned = async (request: Request, reply: FastifyReply) => {
    if (!(await verifyDbOwnership(request.params.id, request.auth.orgId))) {
      return reply.status(404).send({ error: "Database not found" });
    }
  };
  // Whose database it is comes first, so the plan answer says nothing about others' databases
  const read = { preHandler: [authMiddleware, owned, requireFeature("vacuumAdvisorEnabled")] as never };

  const connectionTo = async (id: string) => {
    const [row] = await db
      .select({ encrypted: monitoredDatabases.connectionStringEncrypted })
      .from(monitoredDatabases)
      .where(eq(monitoredDatabases.id, id));
    return decrypt(row.encrypted, config.encryptionKey);
  };

  /** GET — the tables found by the last check: dead rows, vacuum times, bloat, caches. */
  app.get("/api/databases/:id/vacuum-stats", read, async (request: Request, reply) => {
    const { id } = request.params;
    const t = tableBloatStats;
    const [latest] = await db.select({ at: t.capturedAt }).from(t).where(eq(t.monitoredDbId, id)).orderBy(desc(t.capturedAt)).limit(1);
    if (!latest) return reply.send({ tables: [], capturedAt: null });
    const rows = await db.select().from(t).where(and(eq(t.monitoredDbId, id), eq(t.capturedAt, latest.at))).orderBy(desc(t.nDeadTup));
    return reply.send({ tables: rows.map(({ monitoredDbId: _, ...row }) => row), capturedAt: latest.at });
  });

  /** GET — the latest numbers, the last 24 hours, and what was counted in them. */
  app.get("/api/databases/:id/health", read, async (request: Request, reply) => {
    const { id } = request.params;
    const h = dbHealthSnapshots;
    const [[latest], history] = await Promise.all([
      db.select().from(h).where(eq(h.monitoredDbId, id)).orderBy(desc(h.capturedAt)).limit(1),
      db.select().from(h)
        .where(and(eq(h.monitoredDbId, id), gte(h.capturedAt, new Date(Date.now() - DAY_MS))))
        .orderBy(h.capturedAt),
    ]);
    return reply.send({
      current: latest ? serializeHealth(latest) : null,
      history: history.map(serializeHealth),
      day: dayTotals(history),
    });
  });

  /** GET — table sizes and growth, with one size per table per day for the last 30 days. */
  app.get("/api/databases/:id/disk-growth", read, async (request: Request, reply) => {
    const { id } = request.params;
    const t = tableSizeHistory;
    const [latest] = await db.select({ at: t.capturedAt }).from(t).where(eq(t.monitoredDbId, id)).orderBy(desc(t.capturedAt)).limit(1);
    if (!latest) return reply.send({ tables: [], history: [], capturedAt: null });

    const [tables, history] = await Promise.all([
      db
        .select({
          tableName: t.tableName, schemaName: t.schemaName, tableSizeBytes: t.tableSizeBytes, indexSizeBytes: t.indexSizeBytes,
          totalSizeBytes: t.totalSizeBytes, growthRateBytesPerDay: t.growthRateBytesPerDay,
        })
        .from(t)
        .where(and(eq(t.monitoredDbId, id), eq(t.capturedAt, latest.at)))
        .orderBy(desc(t.totalSizeBytes)),
      // Raw SQL skips Drizzle's column mapping, so dates must be passed as strings
      db.execute(sql`
        SELECT * FROM (
          SELECT DISTINCT ON (schema_name, table_name, date_trunc('day', captured_at))
            schema_name, table_name, total_size_bytes, captured_at
          FROM table_size_history
          WHERE monitored_db_id = ${id} AND captured_at >= ${new Date(Date.now() - 30 * DAY_MS).toISOString()}::timestamptz
          ORDER BY schema_name, table_name, date_trunc('day', captured_at), captured_at DESC
        ) days ORDER BY captured_at
      `) as unknown as Promise<Array<{ schema_name: string; table_name: string; total_size_bytes: string; captured_at: string | Date }>>,
    ]);
    return reply.send({
      tables,
      history: history.map((r) => ({
        schemaName: r.schema_name,
        tableName: r.table_name,
        totalSizeBytes: Number(r.total_size_bytes),
        capturedAt: new Date(r.captured_at).toISOString(),
      })),
      capturedAt: latest.at,
    });
  });

  /** GET — asks the database now: the 50 tables with the oldest transaction IDs. */
  app.get("/api/databases/:id/xid-per-table", read, async (request: Request, reply) => {
    try {
      const rows = await safeQuery<Array<{ schemaName: string; tableName: string; xidAge: number; tableSize: number; lastVacuum: string | null; freezeMaxAge: number }>>(
        await connectionTo(request.params.id),
        `SELECT * FROM (
          SELECT n.nspname AS schemaname, c.relname, n.nspname AS "schemaName", c.relname AS "tableName",
            age(c.relfrozenxid)::float8 AS "xidAge",
            pg_total_relation_size(c.oid)::float8 AS "tableSize",
            GREATEST(s.last_vacuum, s.last_autovacuum)::text AS "lastVacuum",
            current_setting('autovacuum_freeze_max_age')::float8 AS "freezeMaxAge"
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
          WHERE c.relkind IN ('r', 'm') AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
        ) t
        WHERE ${USER_TABLES}
        ORDER BY "xidAge" DESC
        LIMIT 50`,
        { timeoutMs: 10_000 }
      );
      return reply.send({
        freezeMaxAge: rows[0]?.freezeMaxAge ?? null,
        tables: rows.map((r) => ({
          schemaName: r.schemaName,
          tableName: r.tableName,
          xidAge: r.xidAge,
          xidPercent: percent(r.xidAge, XID_LIMIT),
          tableSize: r.tableSize,
          lastVacuum: r.lastVacuum && new Date(r.lastVacuum).toISOString(),
        })),
      });
    } catch (err) {
      request.log.error({ err }, "Failed to get per-table XID ages");
      return reply.status(502).send({ error: "The database couldn't be asked for its transaction ID ages" });
    }
  });

  /** GET — asks the database now: autovacuum's workers, and the tables that wait for it. */
  app.get("/api/databases/:id/autovacuum/starvation", read, async (request: Request, reply) => {
    const { id } = request.params;
    try {
      const autovacuum = await readAutovacuum(await connectionTo(id));
      const e = autovacuumStarvationEvents;
      const recentEvents = await db.select().from(e).where(eq(e.monitoredDbId, id)).orderBy(desc(e.capturedAt)).limit(20);
      return reply.send({ ...autovacuum, recentEvents: recentEvents.map(({ monitoredDbId: _, ...row }) => row) });
    } catch (err) {
      request.log.error({ err }, "Failed to read autovacuum");
      return reply.status(502).send({ error: "The database couldn't be asked about autovacuum" });
    }
  });
}
