import type { FastifyBaseLogger } from "fastify";
import {
  db,
  tableBloatStats,
  dbHealthSnapshots,
  tableSizeHistory,
  autovacuumStarvationEvents,
  monitoredDatabases,
} from "@pgvitals/db";
import { eq, desc, sql } from "drizzle-orm";
import type postgres from "postgres";
import { decrypt } from "../lib/encryption.js";
import { safeQuery } from "../lib/safe-query.js";
import { config } from "../config.js";
import { readAutovacuum, USER_TABLES } from "./autovacuum.js";
import { readCheckpoints } from "./checkpoints.js";

/* ===================================================================
   Vacuum & Health Collector — tables, sizes, and the numbers of the
   whole database. Runs every 5 minutes.
   =================================================================== */

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** PostgreSQL stops accepting writes shortly before a transaction ID gets this old. */
export const XID_LIMIT = 2 ** 31;

interface TableRow {
  schema: string;
  name: string;
  live: number;
  dead: number;
  tableSize: number;
  indexSize: number;
  totalSize: number;
  lastVacuum: string | null;
  lastAutovacuum: string | null;
  lastAnalyze: string | null;
  lastAutoanalyze: string | null;
  vacuumCount: number;
  autovacuumCount: number;
  seqScan: number;
  idxScan: number;
  updates: number;
  hotUpdates: number;
  changedSinceAnalyze: number;
  cacheHit: number | null;
  idxCacheHit: number | null;
  /** Average size of a row's data. Null before the table's first ANALYZE. */
  rowWidth: number | null;
  bySize: number;
}

/** The 100 tables with the most dead rows and the 100 largest. */
const TABLES_QUERY = `
WITH sized AS (
  SELECT s.*, pg_relation_size(relid) AS table_size, pg_indexes_size(relid) AS index_size, pg_total_relation_size(relid) AS total_size
  FROM pg_stat_user_tables s
  WHERE ${USER_TABLES}
), ranked AS (
  SELECT sized.*,
    row_number() OVER (ORDER BY n_dead_tup DESC, relid) AS by_dead,
    row_number() OVER (ORDER BY total_size DESC, relid) AS by_size
  FROM sized
  WHERE total_size IS NOT NULL
)
SELECT
  t.schemaname AS schema, t.relname AS name,
  t.n_live_tup::float8 AS live, t.n_dead_tup::float8 AS dead,
  t.table_size::float8 AS "tableSize", t.index_size::float8 AS "indexSize", t.total_size::float8 AS "totalSize",
  t.last_vacuum::text AS "lastVacuum", t.last_autovacuum::text AS "lastAutovacuum",
  t.last_analyze::text AS "lastAnalyze", t.last_autoanalyze::text AS "lastAutoanalyze",
  t.vacuum_count::float8 AS "vacuumCount", t.autovacuum_count::float8 AS "autovacuumCount",
  t.seq_scan::float8 AS "seqScan", COALESCE(t.idx_scan, 0)::float8 AS "idxScan",
  t.n_tup_upd::float8 AS updates, t.n_tup_hot_upd::float8 AS "hotUpdates",
  t.n_mod_since_analyze::float8 AS "changedSinceAnalyze",
  round(io.heap_blks_hit * 100.0 / NULLIF(io.heap_blks_hit + io.heap_blks_read, 0), 2)::float8 AS "cacheHit",
  round(io.idx_blks_hit * 100.0 / NULLIF(io.idx_blks_hit + io.idx_blks_read, 0), 2)::float8 AS "idxCacheHit",
  (SELECT sum(avg_width) FROM pg_stats w WHERE w.schemaname = t.schemaname AND w.tablename = t.relname AND NOT w.inherited)::float8 AS "rowWidth",
  t.by_size::int AS "bySize"
FROM ranked t
LEFT JOIN pg_statio_user_tables io ON io.relid = t.relid
WHERE t.by_dead <= 100 OR t.by_size <= 100`;

/**
 * How much of the table's file its live rows don't need. An estimate from the average row
 * size: each row also has a 4-byte pointer and a 24-byte header, and is aligned to 8 bytes.
 */
export function estimateBloat({ tableSize, live, rowWidth }: Pick<TableRow, "tableSize" | "live" | "rowWidth">) {
  if (rowWidth === null || live <= 0 || tableSize <= 0) return { bytes: null, percent: null };
  const needed = live * (4 + Math.ceil((24 + rowWidth) / 8) * 8);
  const bytes = Math.max(0, Math.round(tableSize - needed));
  return { bytes, percent: Math.round((bytes / tableSize) * 10000) / 100 };
}

const percentOf = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 10000) / 100 : null);
const date = (text: string | null) => (text ? new Date(text) : null);

function saveTables(monitoredDbId: string, now: Date, tables: TableRow[]) {
  return db.insert(tableBloatStats).values(
    tables.map((t) => {
      const bloat = estimateBloat(t);
      return {
        monitoredDbId, capturedAt: now, tableName: t.name, schemaName: t.schema,
        nLiveTup: t.live, nDeadTup: t.dead, deadTupRatio: percentOf(t.dead, t.live + t.dead) ?? 0,
        tableSizeBytes: t.tableSize, totalSizeBytes: t.totalSize,
        lastVacuum: date(t.lastVacuum), lastAutovacuum: date(t.lastAutovacuum),
        lastAnalyze: date(t.lastAnalyze), lastAutoanalyze: date(t.lastAutoanalyze),
        vacuumCount: t.vacuumCount, autovacuumCount: t.autovacuumCount,
        seqScan: t.seqScan, idxScan: t.idxScan,
        cacheHitRatio: t.cacheHit, idxCacheHitRatio: t.idxCacheHit,
        estimatedBloatBytes: bloat.bytes, estimatedBloatPct: bloat.percent,
        nHotUpd: t.hotUpdates, nUpd: t.updates, nModSinceAnalyze: t.changedSinceAnalyze, hotUpdateRatio: percentOf(t.hotUpdates, t.updates),
      };
    })
  );
}

/** At most once an hour. Growth is measured against the oldest size of the last 7 days. */
async function saveSizes(monitoredDbId: string, now: Date, tables: TableRow[]) {
  const [latest] = await db
    .select({ at: tableSizeHistory.capturedAt })
    .from(tableSizeHistory)
    .where(eq(tableSizeHistory.monitoredDbId, monitoredDbId))
    .orderBy(desc(tableSizeHistory.capturedAt))
    .limit(1);
  if (latest && now.getTime() - latest.at.getTime() < HOUR_MS) return;

  // Raw SQL skips Drizzle's column mapping, so dates must be passed as strings
  const oldest = (await db.execute(sql`
    SELECT DISTINCT ON (schema_name, table_name) schema_name, table_name, total_size_bytes, captured_at
    FROM table_size_history
    WHERE monitored_db_id = ${monitoredDbId}
      AND captured_at >= ${new Date(now.getTime() - 7 * DAY_MS).toISOString()}::timestamptz
    ORDER BY schema_name, table_name, captured_at ASC
  `)) as unknown as Array<{ schema_name: string; table_name: string; total_size_bytes: string; captured_at: string | Date }>;
  const key = (schema: string, table: string) => JSON.stringify([schema, table]);
  const before = new Map(oldest.map((r) => [key(r.schema_name, r.table_name), r]));

  await db.insert(tableSizeHistory).values(
    tables.map((t) => {
      const then = before.get(key(t.schema, t.name));
      const days = then ? (now.getTime() - new Date(then.captured_at).getTime()) / DAY_MS : 0;
      return {
        monitoredDbId, capturedAt: now, tableName: t.name, schemaName: t.schema,
        tableSizeBytes: t.tableSize, indexSizeBytes: t.indexSize, totalSizeBytes: t.totalSize,
        // Less than half a day says little about a day
        growthRateBytesPerDay: then && days > 0.5 ? (t.totalSize - Number(then.total_size_bytes)) / days : null,
      };
    })
  );
}

/** Position in the write-ahead log, in bytes. PostgreSQL writes it as two hexadecimal halves: "16/B374D848". */
export function walPosition(lsn: string): number {
  const [high, low] = lsn.split("/").map((half) => parseInt(half, 16));
  return high * 2 ** 32 + low;
}

const DATABASE_QUERY = `
SELECT
  round(blks_hit * 100.0 / NULLIF(blks_hit + blks_read, 0), 2)::float8 AS "cacheHitRatio",
  numbackends AS "numBackends",
  xact_commit::float8 AS "xactCommit",
  xact_rollback::float8 AS "xactRollback",
  conflicts::float8 AS "conflictsCount",
  deadlocks::float8 AS "deadlocksCount",
  temp_bytes::float8 AS "tempFileBytes",
  pg_database_size(datid)::float8 AS "dbSizeBytes",
  (SELECT age(datfrozenxid)::float8 FROM pg_database p WHERE p.oid = datid) AS "xidAge",
  current_setting('autovacuum_freeze_max_age')::float8 AS "autovacuumFreezeMaxAge"
FROM pg_stat_database
WHERE datname = current_database()`;

const ARCHIVER_QUERY = `
SELECT
  archived_count::float8 AS "archivedWalCount",
  failed_count::float8 AS "failedWalCount",
  last_archived_wal AS "lastArchivedWal",
  last_failed_wal AS "lastFailedWal",
  COALESCE(last_failed_time > COALESCE(last_archived_time, '-infinity'), false) AS failing,
  current_setting('archive_mode') <> 'off' AS enabled
FROM pg_stat_archiver`;

const WAL_QUERY = `
SELECT CASE WHEN pg_is_in_recovery() THEN pg_last_wal_replay_lsn() ELSE pg_current_wal_lsn() END::text AS lsn`;

/** The parts that only make up the health snapshot. One that can't be read stays empty. */
async function saveHealth(monitoredDbId: string, connectionString: string, now: Date, log: FastifyBaseLogger) {
  const optional = <T>(name: string, read: Promise<T>) =>
    read.catch((err: unknown) => {
      log.warn({ err, monitoredDbId }, `Failed to read ${name}`);
      return null;
    });
  const read = <T extends postgres.Row>(query: string) => safeQuery<T[]>(connectionString, query, { timeoutMs: 5000 }).then((rows) => rows[0]);

  const [database, checkpoints, archiver, wal, [previous]] = await Promise.all([
    read<Record<
      | "cacheHitRatio" | "numBackends" | "xactCommit" | "xactRollback" | "conflictsCount" | "deadlocksCount"
      | "tempFileBytes" | "dbSizeBytes" | "xidAge" | "autovacuumFreezeMaxAge",
      number
    >>(DATABASE_QUERY),
    optional("checkpoints", readCheckpoints(connectionString)),
    optional("WAL archiving", read<{
      archivedWalCount: number; failedWalCount: number; lastArchivedWal: string | null; lastFailedWal: string | null;
      failing: boolean; enabled: boolean;
    }>(ARCHIVER_QUERY)),
    optional("the WAL position", read<{ lsn: string | null }>(WAL_QUERY)),
    db
      .select({ at: dbHealthSnapshots.capturedAt, metrics: dbHealthSnapshots.metrics })
      .from(dbHealthSnapshots)
      .where(eq(dbHealthSnapshots.monitoredDbId, monitoredDbId))
      .orderBy(desc(dbHealthSnapshots.capturedAt))
      .limit(1),
  ]);

  let walVelocityMbPerMin: number | null = null;
  const lsnBefore = (previous?.metrics as { last_wal_lsn?: string } | undefined)?.last_wal_lsn;
  if (wal?.lsn && lsnBefore) {
    const bytes = walPosition(wal.lsn) - walPosition(lsnBefore);
    const minutes = (now.getTime() - previous.at.getTime()) / 60_000;
    // A lower position means it is another server now, for example after a failover
    if (bytes >= 0 && minutes > 0) walVelocityMbPerMin = Math.round((bytes / 1024 ** 2 / minutes) * 100) / 100;
  }

  const { failing, enabled, ...archived } = archiver ?? {};
  await db.insert(dbHealthSnapshots).values({
    monitoredDbId,
    capturedAt: now,
    ...database,
    xidPercentUsed: percentOf(database.xidAge, XID_LIMIT),
    checkpointsRequested: checkpoints?.requested,
    checkpointsTimed: checkpoints?.timed,
    checkpointWriteTime: checkpoints?.writeMs,
    checkpointSyncTime: checkpoints?.syncMs,
    buffersCheckpoint: checkpoints?.buffers,
    ...archived,
    walVelocityMbPerMin,
    metrics: {
      last_wal_lsn: wal?.lsn ?? undefined,
      archive_failing: failing,
      archive_enabled: enabled,
    },
  });
}

/** Records tables that autovacuum clearly doesn't keep up with. */
async function saveStarvation(monitoredDbId: string, connectionString: string, now: Date) {
  const { running, maxWorkers, waiting } = await readAutovacuum(connectionString);
  const starved = waiting.filter((t) => t.deadTuples > 10_000 && t.deadTupleRatio > 20).slice(0, 20);
  if (!starved.length) return;
  const activeWorkers = running?.length ?? 0;
  const isWorkerSaturated = activeWorkers >= maxWorkers;
  await db.insert(autovacuumStarvationEvents).values(
    starved.map((t) => ({
      monitoredDbId,
      tableName: `${t.schemaName}.${t.tableName}`,
      deadTuples: t.deadTuples,
      deadTupleRatio: t.deadTupleRatio,
      activeWorkers,
      maxWorkers,
      isWorkerSaturated,
      suggestedAction: isWorkerSaturated
        ? `All ${maxWorkers} autovacuum workers are busy. Raise autovacuum_max_workers or autovacuum_vacuum_cost_limit.`
        : `Run VACUUM ANALYZE, or lower autovacuum_vacuum_scale_factor for this table.`,
      capturedAt: now,
    }))
  );
}

export async function collectVacuumHealth(monitoredDbId: string, log: FastifyBaseLogger): Promise<void> {
  const [monitoredDb] = await db
    .select()
    .from(monitoredDatabases)
    .where(eq(monitoredDatabases.id, monitoredDbId))
    .limit(1);
  if (!monitoredDb) {
    log.warn({ monitoredDbId }, "Monitored database not found for vacuum health");
    return;
  }

  const connectionString = decrypt(monitoredDb.connectionStringEncrypted, config.encryptionKey);
  const now = new Date();
  /** One part that fails must not stop the others. */
  const attempt = async (name: string, work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (err) {
      log.warn({ err, monitoredDbId }, `Failed to collect ${name}`);
    }
  };

  await attempt("table stats", async () => {
    const tables = await safeQuery<TableRow[]>(connectionString, TABLES_QUERY, { timeoutMs: 15_000 });
    if (!tables.length) return;
    await saveTables(monitoredDbId, now, tables);
    await attempt("table size history", () => saveSizes(monitoredDbId, now, tables.filter((t) => t.bySize <= 100)));
  });
  await attempt("database health", () => saveHealth(monitoredDbId, connectionString, now, log));
  await attempt("autovacuum starvation", () => saveStarvation(monitoredDbId, connectionString, now));
}
