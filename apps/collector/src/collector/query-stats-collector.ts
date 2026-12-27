import { createHash } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import { db, queryStats, monitoredDatabases } from "@pgvitals/db";
import { eq } from "drizzle-orm";
import { decrypt } from "../lib/encryption.js";
import { getRedis } from "../lib/redis.js";
import { OWN_QUERY, safeQuery } from "../lib/safe-query.js";
import { redactUtilityLiterals } from "../lib/redact-query.js";
import { config } from "../config.js";

import { estimatePercentiles } from "./percentile-calculator.js";
import { busiest, diffReadings, type Counters, type Reading } from "./query-counters.js";

/* ===================================================================
   Query Stats Collector — polls pg_stat_statements for query metrics
   =================================================================== */

/** Raw row from pg_stat_statements */
interface PgStatStatementsRow {
  position: number;
  userid: string;
  queryid: string;
  query_text: string;
  calls: string;
  total_time_ms: string;
  mean_time_ms: string;
  max_time_ms: string;
  min_time_ms: string;
  stddev_exec_time?: string;
  rows: string;
  shared_blks_hit: string;
  shared_blks_read: string;
  temp_blks_written: string;
  blk_read_time?: string;
  blk_write_time?: string;
}

const CHECK_EXTENSION_QUERY = `
SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'
`;

const TOP_QUERIES = 100;
/** Room for statements that are dropped once their text is known. */
const SPARE_QUERIES = 10;
/** At most this many of those are our own. */
const OWN_QUERIES = 100;

/** Every statement's counters. Leaving the text out (false) keeps this cheap for thousands of them. */
const COUNTERS_QUERY = `
SELECT
  userid::text || ':' || queryid::text AS key,
  SUM(calls)::float8 AS calls,
  SUM(total_exec_time)::float8 AS "timeMs",
  SUM(rows)::float8 AS rows,
  SUM(shared_blks_hit)::float8 AS "blksHit",
  SUM(shared_blks_read)::float8 AS "blksRead",
  SUM(temp_blks_written)::float8 AS "tempBlksWritten"
FROM pg_stat_statements(false)
WHERE queryid IS NOT NULL
  AND dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
GROUP BY 1
`;

/** The statements with the most time overall, plus the given ones ("userid:queryid"). */
const statementsQuery = (keys: string[]) => `
SELECT
  position::int,
  userid::text,
  queryid::text,
  LEFT(query, 2000) AS query_text,
  calls::text,
  total_exec_time AS total_time_ms,
  mean_exec_time AS mean_time_ms,
  max_exec_time AS max_time_ms,
  min_exec_time AS min_time_ms,
  COALESCE(stddev_exec_time, 0)::text AS stddev_exec_time,
  rows::text,
  shared_blks_hit::text,
  shared_blks_read::text,
  COALESCE(temp_blks_written, 0)::text AS temp_blks_written,
  -- PostgreSQL 17 renamed these two
  COALESCE(to_jsonb(s)->>'shared_blk_read_time', to_jsonb(s)->>'blk_read_time', '0') AS blk_read_time,
  COALESCE(to_jsonb(s)->>'shared_blk_write_time', to_jsonb(s)->>'blk_write_time', '0') AS blk_write_time
FROM (
  SELECT *, ROW_NUMBER() OVER (ORDER BY total_exec_time DESC) AS position
  FROM pg_stat_statements
  WHERE queryid IS NOT NULL
  -- The view covers every database on the server
  AND dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND query NOT LIKE '%pg_stat_statements%'
  -- Our own statements, and how each of them starts
  AND query NOT LIKE '%${OWN_QUERY}%'
  AND query <> 'begin read only'
  AND calls > 0
) s
WHERE position <= ${TOP_QUERIES}
  OR userid::text || ':' || queryid::text = ANY ('{${keys.join(",")}}'::text[])
ORDER BY total_exec_time DESC
`;

/** Reads the counters. `period` is what changed since the previous check, or null if that isn't known. */
async function readPeriod(monitoredDbId: string, encryptedUrl: string, connectionString: string) {
  const at = Date.now();
  const rows = await safeQuery<Array<Counters & { key: string }>>(connectionString, COUNTERS_QUERY, { timeoutMs: 15000 });
  const reading: Reading = { at, counters: Object.fromEntries(rows.map(({ key, ...counters }) => [key, counters])) };

  // A changed connection string can mean another server, whose counters don't compare
  const server = createHash("sha256").update(encryptedUrl).digest("hex").slice(0, 16);
  const redisKey = `pgvitals:query-counters:${monitoredDbId}:${server}`;
  const saved = await getRedis().get(redisKey);
  const previous = saved ? (JSON.parse(saved) as Reading) : null;

  // Saved before the results are: a check that fails later is lost, but never counted twice
  if (!previous || previous.at < at) {
    await getRedis().set(redisKey, JSON.stringify(reading), "EX", 3600);
  }
  // One number for a long gap would say nothing about when it happened
  const maxGapMs = Math.max(3 * config.queryStatsIntervalMs, 60_000);
  const counters = diffReadings(previous, reading, maxGapMs);
  return { readAt: new Date(at), period: counters && { startedAt: new Date(previous!.at), counters } };
}

/**
 * Checks if pg_stat_statements extension is available on the target database.
 */
export async function checkPgStatStatements(
  connectionString: string
): Promise<boolean> {
  try {
    const result = await safeQuery<Array<{ "?column?": number }>>(
      connectionString,
      CHECK_EXTENSION_QUERY,
      { timeoutMs: 5000 }
    );
    return result.length > 0;
  } catch {
    return false;
  }
}

/**
 * Collects query stats from pg_stat_statements and stores them in the query_stats table.
 * Computes pct_of_total_time for each query relative to total database time.
 */
export async function collectQueryStats(
  monitoredDbId: string,
  log: FastifyBaseLogger
): Promise<void> {
  // 1. Fetch the monitored database record
  const [monitoredDb] = await db
    .select()
    .from(monitoredDatabases)
    .where(eq(monitoredDatabases.id, monitoredDbId))
    .limit(1);

  if (!monitoredDb) {
    log.warn({ monitoredDbId }, "Monitored database not found for query stats");
    return;
  }

  // 2. Decrypt connection string
  const connectionString = decrypt(
    monitoredDb.connectionStringEncrypted,
    config.encryptionKey
  );

  // 3. Check if pg_stat_statements is available
  const isAvailable = await checkPgStatStatements(connectionString);
  if (!isAvailable) {
    log.debug(
      { monitoredDbId },
      "pg_stat_statements not available, skipping query stats collection"
    );
    return;
  }

  // 4. Query pg_stat_statements
  log.info({ monitoredDbId }, "Collecting query stats");

  let rows: PgStatStatementsRow[];
  let reading: Awaited<ReturnType<typeof readPeriod>>;
  try {
    reading = await readPeriod(monitoredDbId, monitoredDb.connectionStringEncrypted, connectionString);
    const asked = reading.period ? busiest(reading.period.counters, TOP_QUERIES + SPARE_QUERIES + OWN_QUERIES) : [];
    const found = await safeQuery<PgStatStatementsRow[]>(connectionString, statementsQuery(asked), { timeoutMs: 15000 });
    const others = new Set(found.map((r) => `${r.userid}:${r.queryid}`));
    const wanted = new Set(asked.filter((key) => others.has(key)).slice(0, TOP_QUERIES + SPARE_QUERIES));
    rows = found.filter((r) => r.position <= TOP_QUERIES || wanted.has(`${r.userid}:${r.queryid}`));
  } catch (err: unknown) {
    // pg_stat_statements extension may exist in pg_extension but the module
    // isn't loaded via shared_preload_libraries (PG error code 55000).
    if (
      err instanceof Error &&
      "code" in err &&
      (err as Record<string, unknown>).code === "55000"
    ) {
      log.warn(
        { monitoredDbId },
        "pg_stat_statements is installed but not loaded via shared_preload_libraries — skipping query stats collection. " +
          "Add pg_stat_statements to shared_preload_libraries in postgresql.conf and restart PostgreSQL."
      );
      return;
    }
    throw err;
  }

  if (rows.length === 0) {
    log.info({ monitoredDbId }, "No query stats found");
    return;
  }

  // 5. Compute total time for percentage calculation
  const totalDbTime = rows.reduce(
    (sum, r) => sum + parseFloat(r.total_time_ms || "0"),
    0
  );

  // 6. Insert rows into query_stats
  const { readAt: now, period } = reading;
  const counted = new Set<string>();
  const statsRows = rows.map((r) => {
    const totalTimeMs = parseFloat(r.total_time_ms || "0");
    const meanTimeMs = parseFloat(r.mean_time_ms || "0");
    const maxTimeMs = parseFloat(r.max_time_ms || "0");
    const minTimeMs = parseFloat(r.min_time_ms || "0");
    const stddevExecTime = parseFloat(r.stddev_exec_time || "0");
    const blkReadTime = parseFloat(r.blk_read_time || "0");
    const blkWriteTime = parseFloat(r.blk_write_time || "0");

    const percentiles = estimatePercentiles(meanTimeMs, stddevExecTime, minTimeMs, maxTimeMs);
    const ioTimePercentage = totalTimeMs > 0
      ? Math.round(((blkReadTime + blkWriteTime) / totalTimeMs) * 10000) / 100
      : 0;

    // A statement has two rows if it also runs inside functions. Its period covers both.
    const key = `${r.userid}:${r.queryid}`;
    const inPeriod = counted.has(key) ? undefined : period?.counters.get(key);
    counted.add(key);

    return {
      monitoredDbId,
      capturedAt: now,
      queryid: parseInt(r.queryid, 10),
      queryText: redactUtilityLiterals(r.query_text || ""),
      calls: parseInt(r.calls, 10) || 0,
      totalTimeMs,
      meanTimeMs,
      maxTimeMs,
      minTimeMs,
      rowsReturned: parseInt(r.rows, 10) || 0,
      sharedBlksHit: parseInt(r.shared_blks_hit, 10) || 0,
      sharedBlksRead: parseInt(r.shared_blks_read, 10) || 0,
      tempBlksWritten: parseInt(r.temp_blks_written, 10) || 0,
      pctOfTotalTime: totalDbTime > 0
        ? Math.round((totalTimeMs / totalDbTime) * 10000) / 100
        : 0,
      stddevExecTime,
      p95ExecTime: percentiles.p95,
      p99ExecTime: percentiles.p99,
      varianceRatio: percentiles.varianceRatio,
      blkReadTime,
      blkWriteTime,
      ioTimePercentage,
      ...(period && {
        periodStartedAt: period.startedAt,
        periodCalls: inPeriod?.calls ?? 0,
        periodTimeMs: inPeriod?.timeMs ?? 0,
        periodRows: inPeriod?.rows ?? 0,
        periodBlksHit: inPeriod?.blksHit ?? 0,
        periodBlksRead: inPeriod?.blksRead ?? 0,
        periodTempBlksWritten: inPeriod?.tempBlksWritten ?? 0,
      }),
    };
  });

  await db.insert(queryStats).values(statsRows);

  log.info(
    { monitoredDbId, queryCount: statsRows.length },
    "Query stats collected"
  );
}
