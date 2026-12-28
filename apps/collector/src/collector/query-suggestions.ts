import type { FastifyBaseLogger } from "fastify";
import { db, queryStats, querySuggestions, schemaSnapshots, tableBloatStats } from "@pgvitals/db";
import { and, desc, eq, inArray, max, sql } from "drizzle-orm";
import { compareWindows, queryWindow } from "./query-windows.js";
import { pickSuggestions, suggestionsFor, type Suggestion, type TableFacts } from "./suggestion-rules.js";

/* ===================================================================
   Query Suggestions — at most one for each query, for the queries that
   took the most time in the last 24 hours
   =================================================================== */

const DAY_MS = 24 * 60 * 60 * 1000;
/** A few minutes can be anything, for example a backup. */
const MIN_MINUTES = 30;

/** Tables with their size, columns and indexes, as last checked. */
async function tableFacts(monitoredDbId: string): Promise<TableFacts[]> {
  const latest = db.select({ at: max(tableBloatStats.capturedAt) }).from(tableBloatStats).where(eq(tableBloatStats.monitoredDbId, monitoredDbId));
  const [[schema], sizes] = await Promise.all([
    db
      .select({ tables: schemaSnapshots.tablesJson, indexes: schemaSnapshots.indexesJson })
      .from(schemaSnapshots)
      .where(eq(schemaSnapshots.monitoredDbId, monitoredDbId))
      .orderBy(desc(schemaSnapshots.capturedAt))
      .limit(1),
    db
      .select({ schema: tableBloatStats.schemaName, table: tableBloatStats.tableName, rows: tableBloatStats.nLiveTup })
      .from(tableBloatStats)
      .where(and(eq(tableBloatStats.monitoredDbId, monitoredDbId), eq(tableBloatStats.capturedAt, sql`(${latest})`))),
  ]);
  if (!schema) return [];
  const key = (s: string, t: string) => JSON.stringify([s, t]);
  const rows = new Map(sizes.map((s) => [key(s.schema, s.table), s.rows]));
  const indexes = new Map<string, string[]>();
  for (const i of schema.indexes as { schema: string; tableName: string; definition: string }[]) {
    const k = key(i.schema, i.tableName);
    indexes.set(k, [...(indexes.get(k) ?? []), i.definition]);
  }
  return (schema.tables as { schema: string; tableName: string; columns: { name: string }[] }[]).map((t) => ({
    schema: t.schema,
    table: t.tableName,
    rows: rows.get(key(t.schema, t.tableName)) ?? 0,
    columns: t.columns.map((c) => c.name),
    indexes: indexes.get(key(t.schema, t.tableName)) ?? [],
  }));
}

/** Updates the suggestions of a database. Called after collectQueryStats() in the query-stats worker. */
export async function analyzeQuerySuggestions(monitoredDbId: string, log: FastifyBaseLogger): Promise<void> {
  const [{ to }] = await db.select({ to: max(queryStats.capturedAt) }).from(queryStats).where(eq(queryStats.monitoredDbId, monitoredDbId));
  if (!to) return;

  const from = new Date(to.getTime() - DAY_MS);
  const weekBefore = (date: Date) => new Date(date.getTime() - 7 * DAY_MS);
  const [today, lastWeek, tables] = await Promise.all([
    queryWindow(monitoredDbId, from, to),
    queryWindow(monitoredDbId, weekBefore(from), weekBefore(to)),
    tableFacts(monitoredDbId),
  ]);
  const queries = today.coveredMinutes >= MIN_MINUTES ? await compareWindows(monitoredDbId, today, lastWeek, { sort: "total_time", limit: 100 }) : [];
  await saveSuggestions(monitoredDbId, queries.map((q) => suggestionsFor(q, today.coveredMinutes, tables)), to);
  log.debug({ monitoredDbId, minutes: Math.round(today.coveredMinutes) }, "Query suggestions updated");
}

/**
 * Updates them in place: ids stay the same, dismissed ones stay dismissed, and what is no longer true goes away.
 * @param perQuery what there is to say about each query. The heaviest query comes first.
 */
async function saveSuggestions(monitoredDbId: string, perQuery: Suggestion[][], at: Date): Promise<void> {
  const keyOf = (s: { queryid: number; suggestionType: string }) => `${s.queryid}:${s.suggestionType}`;
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`query-suggestions:${monitoredDbId}`}))`);
    const stored = await tx.select().from(querySuggestions).where(eq(querySuggestions.monitoredDbId, monitoredDbId));
    const dismissed = new Map(stored.filter((s) => s.dismissed).map((s) => [keyOf(s), s.id]));
    const open = new Map(stored.filter((s) => !s.dismissed).map((s) => [keyOf(s), s.id]));

    // Still true, so retention must not delete them and bring them back
    const confirmed = perQuery.flat().flatMap((s) => dismissed.get(keyOf(s)) ?? []);
    if (confirmed.length) await tx.update(querySuggestions).set({ detectedAt: at }).where(inArray(querySuggestions.id, confirmed));

    const shown = pickSuggestions(perQuery, (s) => dismissed.has(keyOf(s)));
    const kept = new Set<string>();
    for (const s of shown) {
      const id = open.get(keyOf(s));
      if (id) {
        kept.add(id);
        await tx.update(querySuggestions).set({ ...s, detectedAt: at }).where(eq(querySuggestions.id, id));
      } else await tx.insert(querySuggestions).values({ ...s, monitoredDbId, detectedAt: at });
    }
    const gone = stored.filter((s) => !s.dismissed && !kept.has(s.id)).map((s) => s.id);
    if (gone.length) await tx.delete(querySuggestions).where(inArray(querySuggestions.id, gone));
  });
}
