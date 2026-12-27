import type { FastifyBaseLogger } from "fastify";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db, indexRecommendations, monitoredDatabases, queryStats } from "@pgvitals/db";
import { config } from "../config.js";
import { recordCheck } from "../lib/check-status.js";
import { describeError } from "../lib/describe-error.js";
import { decrypt } from "../lib/encryption.js";
import { safeQuery } from "../lib/safe-query.js";
import { USER_TABLES } from "./autovacuum.js";
import { analyzeSqlAdvice } from "./sql-advisor.js";

/* ===================================================================
   Index Advisor — unused, redundant, invalid and bloated indexes, and
   tables that are often read in full. Following wrong advice can stop
   an application, so it stays silent when a case isn't clear.
   =================================================================== */

export type AdviceType = (typeof indexRecommendations.$inferSelect)["recommendationType"];

/** One index, as PostgreSQL describes it. */
export interface IndexFacts {
  oid: number;
  schema: string;
  table: string;
  name: string;
  method: string;
  /** What is indexed, with operator class, collation and direction. In order. */
  keys: string[];
  /** The same without those, as used in SQL. */
  columns: string[];
  included: string[];
  /** The condition of a partial index. */
  predicate: string | null;
  unique: boolean;
  /** Belongs to a constraint, or is needed for replication. It can't just be dropped. */
  needed: boolean;
  valid: boolean;
  /** CREATE INDEX CONCURRENTLY or REINDEX is working on it. */
  building: boolean;
  /** Its table has partitions or chunks, so its own numbers say nothing. */
  parent: boolean;
  /** Belongs to the index of a parent table, and can only be dropped with that one. */
  child: boolean;
  scans: number;
  size: number;
  pages: number;
  rows: number;
  fillfactor: number;
  /** Average width of a row in it. Null without statistics, or for expressions. */
  width: number | null;
  definition: string;
}

export interface TableFacts {
  schema: string;
  table: string;
  rows: number;
  size: number;
  fullScans: number;
  fullScanRows: number;
  indexScans: number;
  columns: string[];
}

export interface Advice {
  type: AdviceType;
  schema: string;
  table: string;
  index: string | null;
  sql: string | null;
  reason: string;
  impact: "high" | "medium" | "low";
  metadata: Record<string, unknown>;
}

const MB = 1024 * 1024;
const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;
const nameOf = (i: Pick<IndexFacts, "schema" | "name">) => `${quoted(i.schema)}.${quoted(i.name)}`;
const impactOf = (bytes: number): Advice["impact"] => (bytes > 50 * MB ? "high" : bytes > 10 * MB ? "medium" : "low");

function formatBytes(bytes: number): string {
  if (bytes < MB) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * MB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${(bytes / (1024 * MB)).toFixed(1)} GB`;
}

const SERVER_QUERY = `
SELECT
  (SELECT stats_reset FROM pg_stat_database WHERE datname = current_database())::text AS "statsSince",
  EXISTS (SELECT 1 FROM pg_stat_replication) AS "hasReplicas",
  pg_is_in_recovery() AS "isReplica"`;

const INDEXES_QUERY = `
SELECT
  x.indexrelid::int8::float8 AS oid,
  t.schemaname AS schema,
  t.relname AS "table",
  i.relname AS name,
  am.amname AS method,
  ARRAY(
    SELECT pg_get_indexdef(x.indexrelid, k, true) || ' ' || x.indclass[k - 1] || ' ' || x.indcollation[k - 1] || ' ' || x.indoption[k - 1]
    FROM generate_series(1, x.indnkeyatts) k ORDER BY k
  ) AS keys,
  ARRAY(SELECT pg_get_indexdef(x.indexrelid, k, true) FROM generate_series(1, x.indnkeyatts) k ORDER BY k) AS columns,
  ARRAY(SELECT pg_get_indexdef(x.indexrelid, k, true) FROM generate_series(x.indnkeyatts + 1, x.indnatts) k ORDER BY k) AS included,
  pg_get_expr(x.indpred, x.indrelid) AS predicate,
  x.indisunique AS "unique",
  (x.indisprimary OR x.indisexclusion OR x.indisreplident OR EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = x.indexrelid)) AS needed,
  (x.indisvalid AND x.indisready) AS valid,
  EXISTS (
    SELECT 1 FROM pg_stat_progress_create_index p
    -- Without pg_monitor only the session is visible, not what it builds
    WHERE p.index_relid = x.indexrelid OR (p.index_relid IS NULL AND p.datname = current_database())
  ) AS building,
  c.relhassubclass AS parent,
  EXISTS (SELECT 1 FROM pg_inherits h WHERE h.inhrelid = x.indexrelid) AS child,
  COALESCE(s.idx_scan, 0)::float8 AS scans,
  pg_relation_size(x.indexrelid)::float8 AS size,
  i.relpages::float8 AS pages,
  i.reltuples::float8 AS rows,
  COALESCE((SELECT option_value::float8 FROM pg_options_to_table(i.reloptions) WHERE option_name = 'fillfactor'), 90)::float8 AS fillfactor,
  CASE WHEN x.indexprs IS NULL THEN (
    SELECT CASE WHEN count(st.avg_width) = x.indnatts THEN sum(st.avg_width) END
    FROM unnest(x.indkey::int2[]) AS k(attnum)
    LEFT JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = k.attnum
    LEFT JOIN pg_stats st ON st.schemaname = t.schemaname AND st.tablename = t.relname AND st.attname = a.attname AND NOT st.inherited
  )::float8 END AS width,
  pg_get_indexdef(x.indexrelid) AS definition
FROM pg_index x
JOIN pg_stat_user_tables t ON t.relid = x.indrelid
JOIN (SELECT oid, relhassubclass FROM pg_class) c ON c.oid = x.indrelid
JOIN (SELECT oid, relname, relam, relpages, reltuples, reloptions, relkind FROM pg_class) i ON i.oid = x.indexrelid AND i.relkind = 'i'
JOIN pg_am am ON am.oid = i.relam
LEFT JOIN pg_stat_user_indexes s ON s.indexrelid = x.indexrelid
WHERE ${USER_TABLES.replaceAll("schemaname", "t.schemaname").replaceAll("relname", "t.relname")}`;

/** Often read in full, although it has many rows. */
const TABLES_QUERY = `
SELECT
  schemaname AS schema,
  relname AS "table",
  n_live_tup::float8 AS rows,
  pg_total_relation_size(relid)::float8 AS size,
  seq_scan::float8 AS "fullScans",
  seq_tup_read::float8 AS "fullScanRows",
  COALESCE(idx_scan, 0)::float8 AS "indexScans",
  ARRAY(SELECT attname::text FROM pg_attribute WHERE attrelid = relid AND attnum > 0 AND NOT attisdropped) AS columns
FROM pg_stat_user_tables
WHERE ${USER_TABLES}
  AND n_live_tup >= 10000
  AND seq_scan >= 50
  -- Many lookups by its primary key don't make reading all of it cheaper
  AND (seq_scan > COALESCE(idx_scan, 0) OR seq_tup_read >= 10000000)
ORDER BY seq_tup_read DESC
LIMIT 50`;

const tableKey = (t: { schema: string; table: string }) => JSON.stringify([t.schema, t.table]);
const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Whether `b` does everything that `a` does, so that `a` isn't needed. */
export function covers(b: IndexFacts, a: IndexFacts): boolean {
  if (a.oid === b.oid || a.needed || !a.valid || !b.valid || tableKey(a) !== tableKey(b)) return false;
  if (a.method !== b.method || a.predicate !== b.predicate) return false;
  const equal = same(a.keys, b.keys);
  // Only a B-tree can be used by its first columns alone. A unique index also is a rule for the data.
  if (!equal && (a.unique || a.method !== "btree" || !same(a.keys, b.keys.slice(0, a.keys.length)))) return false;
  if (a.unique && !b.unique) return false;
  return a.included.every((column) => b.included.includes(column) || b.columns.includes(column));
}

/** Each index that isn't needed, with the one that replaces it. Never both of a pair. */
export function findRedundant(indexes: IndexFacts[]): { index: IndexFacts; by: IndexFacts }[] {
  // Of two that replace each other: keep the one of a constraint, then a unique one, then the older one
  const rank = (i: IndexFacts) => [Number(i.needed), Number(i.unique), -i.oid];
  const preferred = (a: IndexFacts, b: IndexFacts) => {
    const [x, y] = [rank(a), rank(b)];
    const at = x.findIndex((v, i) => v !== y[i]);
    return x[at] > y[at];
  };
  const replaces = (b: IndexFacts, a: IndexFacts) => covers(b, a) && (!covers(a, b) || preferred(b, a));
  const candidates = indexes.filter((i) => !i.parent && !i.child);
  const byTable = new Map<string, IndexFacts[]>();
  for (const i of candidates) byTable.set(tableKey(i), [...(byTable.get(tableKey(i)) ?? []), i]);
  return candidates.flatMap((index) => {
    const others = byTable.get(tableKey(index))!;
    const covering = others.filter((b) => replaces(b, index));
    // One that stays, also when all the others are dropped
    const by = covering.find((b) => !others.some((c) => replaces(c, b)));
    return by ? [{ index, by }] : [];
  });
}

/** Bytes that a new B-tree of the same rows wouldn't need. Null when it can't be estimated. */
export function estimateIndexBloat({ method, rows, width, pages, fillfactor }: Pick<IndexFacts, "method" | "rows" | "width" | "pages" | "fillfactor">): number | null {
  if (method !== "btree" || width === null || rows <= 0) return null;
  const entry = 4 + 8 + Math.ceil(width / 8) * 8;
  const needed = Math.ceil((rows * entry) / (8152 * (fillfactor / 100))) + 1;
  return Math.max(0, pages - needed) * 8192;
}

/** An index for the slowest known query that filters this table, if no index starts with those columns. */
export function indexForTable(
  table: TableFacts,
  indexes: IndexFacts[],
  queries: { queryid: number; queryText: string; calls: number; meanTimeMs: number }[]
): { queryid: number; ddl: string } | null {
  const existing = indexes.filter((i) => tableKey(i) === tableKey(table) && i.valid && !i.predicate);
  for (const q of queries) {
    if (!/^\s*(select|with|update|delete)\b/i.test(q.queryText)) continue;
    const { tableName, equalityColumns, rangeColumns, recommendedIndexDdl: ddl } = analyzeSqlAdvice(q.queryText, q.calls, q.meanTimeMs);
    if (!ddl || tableName !== table.table) continue;
    const filters = [...equalityColumns, ...rangeColumns];
    // The parser reads SQL loosely, so make sure that these are columns
    if (!filters.every((c) => table.columns.includes(c))) continue;
    if (existing.some((i) => filters.includes(i.columns[0].replace(/^"|"$/g, "")))) continue;
    return { queryid: q.queryid, ddl: ddl.replace(`ON ${quoted(table.table)}`, `ON ${quoted(table.schema)}.${quoted(table.table)}`) };
  }
  return null;
}

/** Everything there is to say about the indexes of a database. */
export function adviseIndexes(
  indexes: IndexFacts[],
  tables: TableFacts[],
  queries: Parameters<typeof indexForTable>[2],
  server: { statsSince: string | null; hasReplicas: boolean; isReplica: boolean }
): Advice[] {
  const common = (i: IndexFacts) => ({ schema: i.schema, table: i.table, index: i.name });
  const facts = (i: IndexFacts) => ({ index_size_bytes: i.size, indexdef: i.definition });
  const drop = (i: IndexFacts) => `DROP INDEX CONCURRENTLY ${nameOf(i)};`;
  const advice: Advice[] = [];

  const redundant = findRedundant(indexes);
  for (const { index, by } of redundant) {
    const equal = same(index.keys, by.keys);
    advice.push({
      ...common(index), type: "redundant", sql: drop(index), impact: impactOf(index.size),
      reason: equal
        ? `${by.name} is the same index. Every write updates both.`
        : `${by.name} starts with the same columns, so it can answer the same queries. Every write updates both.`,
      metadata: { ...facts(index), covering_index_name: by.name, covering_indexdef: by.definition, scans: index.scans },
    });
  }

  const alsoRedundant = new Set(redundant.map((r) => r.index.oid));
  for (const i of indexes) {
    if (!i.valid) {
      if (i.building || i.child) continue;
      // What REINDEX CONCURRENTLY leaves behind when it fails
      const leftover = /_cc(new|old)\d*$/.test(i.name);
      advice.push({
        ...common(i), type: "invalid", impact: "high",
        sql: i.needed || !leftover ? `REINDEX INDEX CONCURRENTLY ${nameOf(i)};` : drop(i),
        reason: `Creating it failed or was canceled. No query uses it, but every write may still update it.`,
        metadata: { ...facts(i), leftover, drop_sql: i.needed || leftover ? null : drop(i) },
      });
      continue;
    }
    if (i.scans === 0 && !i.unique && !i.needed && !i.parent && !i.child && !alsoRedundant.has(i.oid)) {
      advice.push({
        ...common(i), type: "unused", sql: drop(i), impact: impactOf(i.size),
        reason: `No query on this server used it since the statistics began. It takes ${formatBytes(i.size)}, and every write updates it.`,
        metadata: { ...facts(i), stats_since: server.statsSince, has_replicas: server.hasReplicas || server.isReplica },
      });
    }
    const bloat = i.child || i.parent ? null : estimateIndexBloat(i);
    if (bloat !== null && !alsoRedundant.has(i.oid) && bloat > 10 * MB && bloat > i.size * 0.3) {
      const percent = Math.round((bloat / i.size) * 100);
      advice.push({
        ...common(i), type: "bloat", sql: `REINDEX INDEX CONCURRENTLY ${nameOf(i)};`, impact: bloat > 50 * MB ? "high" : "medium",
        reason: `About ${percent}% of it is empty. Rebuilding it could free ${formatBytes(bloat)}.`,
        metadata: { ...facts(i), bloat_bytes: bloat, bloat_pct: percent },
      });
    }
  }

  for (const t of tables) {
    const found = indexForTable(t, indexes, queries);
    const perScan = t.fullScanRows / t.fullScans;
    // Reading a few rows and stopping is no problem
    if (perScan < 1000) continue;
    advice.push({
      schema: t.schema, table: t.table, index: null, type: "missing", sql: found?.ddl ?? null,
      impact: t.fullScanRows > 1e9 ? "high" : t.fullScanRows > 1e7 ? "medium" : "low",
      reason: `Read in full ${t.fullScans.toLocaleString("en-US")} times, about ${Math.round(perScan).toLocaleString("en-US")} rows each time.`,
      metadata: {
        seq_scan: t.fullScans, seq_tup_read: t.fullScanRows, idx_scan: t.indexScans, n_live_tup: t.rows,
        table_size_bytes: t.size, stats_since: server.statsSince, queryid: found?.queryid ?? null,
      },
    });
  }
  return advice;
}

/** The queries of the last day that took the most time. */
async function heaviestQueries(monitoredDbId: string) {
  const [latest] = await db
    .select({ at: queryStats.capturedAt })
    .from(queryStats)
    .where(and(eq(queryStats.monitoredDbId, monitoredDbId), gte(queryStats.capturedAt, new Date(Date.now() - 24 * 60 * 60_000))))
    .orderBy(desc(queryStats.capturedAt))
    .limit(1);
  if (!latest) return [];
  return db
    .select({ queryid: queryStats.queryid, queryText: queryStats.queryText, calls: queryStats.calls, meanTimeMs: queryStats.meanTimeMs })
    .from(queryStats)
    .where(and(eq(queryStats.monitoredDbId, monitoredDbId), eq(queryStats.capturedAt, latest.at)))
    .orderBy(desc(queryStats.totalTimeMs))
    .limit(200);
}

/**
 * Updates the stored advice in place: ids stay the same, dismissed advice stays dismissed,
 * and what is fixed goes away. `detectedAt` is when it was last confirmed.
 */
export async function saveAdvice(monitoredDbId: string, advice: Advice[], at: Date): Promise<void> {
  const keyOf = (type: string, schema: unknown, table: string, index: string | null) => JSON.stringify([type, schema ?? "public", table, index]);
  await db.transaction(async (tx) => {
    // The scheduled check and "Check now" can run at the same time
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`index-advice:${monitoredDbId}`}))`);
    const stored = await tx.select().from(indexRecommendations).where(eq(indexRecommendations.monitoredDbId, monitoredDbId));
    const known = new Map<string, (typeof stored)[number]>();
    const gone: string[] = [];
    for (const row of stored.sort((a, b) => Number(b.dismissed) - Number(a.dismissed))) {
      const key = keyOf(row.recommendationType, (row.metadata as Record<string, unknown>).schemaname, row.tableName, row.indexName);
      if (known.has(key)) gone.push(row.id);
      else known.set(key, row);
    }

    for (const a of advice) {
      const key = keyOf(a.type, a.schema, a.table, a.index);
      const old = known.get(key);
      known.delete(key);
      const first = (old?.metadata as Record<string, unknown> | undefined)?.first_seen ?? old?.detectedAt.toISOString() ?? at.toISOString();
      const values = {
        suggestedDdl: a.sql, reason: a.reason, impact: a.impact, detectedAt: at,
        metadata: { ...a.metadata, schemaname: a.schema, first_seen: first },
      };
      if (old) await tx.update(indexRecommendations).set(values).where(eq(indexRecommendations.id, old.id));
      else await tx.insert(indexRecommendations).values({ monitoredDbId, tableName: a.table, indexName: a.index, recommendationType: a.type, ...values });
    }
    // Dismissed advice stays for the days of history, in case the problem comes back
    gone.push(...[...known.values()].filter((row) => !row.dismissed).map((row) => row.id));
    if (gone.length) await tx.delete(indexRecommendations).where(inArray(indexRecommendations.id, gone));
  });
}

/** Checks the indexes and stores the advice. When reading fails, the earlier advice stays. */
export async function analyzeIndexes(monitoredDbId: string, log: FastifyBaseLogger): Promise<{ found: number } | { error: string }> {
  const [monitoredDb] = await db.select().from(monitoredDatabases).where(eq(monitoredDatabases.id, monitoredDbId)).limit(1);
  if (!monitoredDb) return { error: "Database not found" };

  const connectionString = decrypt(monitoredDb.connectionStringEncrypted, config.encryptionKey);
  let advice: Advice[];
  try {
    const read = <T>(query: string) => safeQuery<Array<T & Record<string, unknown>>>(connectionString, query, { timeoutMs: 15_000 });
    const [server] = await read<{ statsSince: string | null; hasReplicas: boolean; isReplica: boolean }>(SERVER_QUERY);
    const indexes = await read<IndexFacts>(INDEXES_QUERY);
    const tables = await read<TableFacts>(TABLES_QUERY);
    advice = adviseIndexes([...indexes], [...tables], tables.length ? await heaviestQueries(monitoredDbId) : [], {
      ...server,
      statsSince: server.statsSince && new Date(server.statsSince).toISOString(),
    });
  } catch (err) {
    log.warn({ err, monitoredDbId }, "Failed to read the indexes");
    const error = describeError(err);
    await recordCheck(monitoredDbId, "indexes", { error });
    return { error };
  }
  const at = new Date();
  await saveAdvice(monitoredDbId, advice, at);
  await recordCheck(monitoredDbId, "indexes", { at });
  log.info({ monitoredDbId, found: advice.length }, "Index check complete");
  return { found: advice.length };
}
