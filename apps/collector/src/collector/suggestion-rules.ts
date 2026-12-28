import { analyzeSqlAdvice } from "./sql-advisor.js";
import { ident } from "../incidents/words.js";
import type { WindowQuery } from "./query-windows.js";

/* ===================================================================
   Suggestion Rules — what to change about a query, and the numbers
   that say so. Without enough evidence there is no suggestion, and
   none of them promises how much it saves.
   =================================================================== */

const BLOCK = 8192;
/** Percent of the database time. Below this, changing a query changes nothing. */
const MIN_SHARE = 1;
/** Many fast calls are normal, so they have to add up to more. */
const MIN_SHARE_CALLS = 3;
const HEAVY_SHARE = 10;
const MIN_CALLS = 5;
const MANY_CALLS_PER_SECOND = 20;
const FAST_MS = 15;
/** One row per call, with some room for calls that find none or two. */
const ONE_ROW = 1.5;
const MIN_PAGES_PER_CALL = 100;
const PAGES_PER_ROW = 20;
const MIN_TABLE_ROWS = 10_000;
const MIN_SPILL_PER_CALL = 128;
const MIN_DISK_PAGES = 10_000;
/** pg_stat_statements texts are saved up to this length. A cut text can't be understood. */
const MAX_TEXT = 2000;

export interface TableFacts {
  schema: string;
  table: string;
  rows: number;
  columns: string[];
  /** Definitions as PostgreSQL shows them. */
  indexes: string[];
}

export interface Suggestion {
  queryid: number;
  suggestionType: string;
  title: string;
  description: string;
  severity: "info" | "warning";
  metadata: Record<string, unknown>;
}

const plain = (n: number) => (n >= 100 ? Math.round(n).toLocaleString("en-US") : String(Math.round(n * 10) / 10));
const percent = (n: number) => `${plain(n)}%`;
const ms = (n: number) => (n >= 1000 ? `${plain(n / 1000)} s` : n >= 0.1 ? `${plain(n)} ms` : `${Math.round(n * 1000)} µs`);
function size(pages: number) {
  const kb = (pages * BLOCK) / 1024;
  return kb < 1024 ? `${plain(kb)} KB` : kb < 1024 ** 2 ? `${plain(kb / 1024)} MB` : `${plain(kb / 1024 ** 2)} GB`;
}
const rowsOf = (n: number) => (n < 0.95 ? "less than one row" : n < 1.05 ? "one row" : `${plain(n)} rows`);

const withoutComments = (sql: string) => sql.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ").trim();

/** The first columns of a B-tree index, in order. Stops at an expression. */
export function keyColumns(definition: string): string[] {
  const start = definition.match(/ USING btree \(/);
  if (!start) return [];
  let depth = 1;
  let quoted = false;
  let key = "";
  const keys: string[] = [];
  for (const char of definition.slice(start.index! + start[0].length)) {
    if (char === '"') quoted = !quoted;
    if (char === "(" && !quoted) depth++;
    if (char === ")" && !quoted) depth--;
    if (depth === 0 || (depth === 1 && char === "," && !quoted)) {
      keys.push(key.trim());
      key = "";
      if (depth === 0) break;
    } else key += char;
  }
  const columns: string[] = [];
  for (const k of keys) {
    const name = k.match(/^(?:"((?:[^"]|"")+)"|([a-z_][\w$]*))(?=\s|$)/);
    if (!name) break;
    columns.push(name[1]?.replace(/""/g, '"') ?? name[2]);
  }
  return columns;
}

/**
 * An index for a simple query on one large table, if none has these columns yet.
 * Anything harder to read (joins, OR, CTEs) gets none, because a guess can cost more than it helps.
 */
export function indexFor(queryText: string, tables: TableFacts[]): { table: TableFacts; columns: string[]; partly: boolean; ddl: string } | null {
  if (queryText.length >= MAX_TEXT) return null;
  const sql = withoutComments(queryText);
  if (!/^(select|update|delete)\b/i.test(sql) || /\bOR\b|\bUNION\b|\bJOIN\b/i.test(sql)) return null;
  if ((sql.match(/\bSELECT\b/gi)?.length ?? 0) > 1 || /\bFROM\s+[^\s,]+(\s+(AS\s+)?\w+)?\s*,/i.test(sql)) return null;

  const { tableName, equalityColumns, rangeColumns } = analyzeSqlAdvice(sql);
  const named = sql.match(/\b(?:FROM|UPDATE)\s+(?:ONLY\s+)?(?:"?([\w$]+)"?\.)?"?[\w$]+"?/i)?.[1];
  const found = tables.filter((t) => t.table === tableName && (!named || t.schema === named));
  // Two schemas can have a table of this name
  if (found.length !== 1 || found[0].rows < MIN_TABLE_ROWS) return null;
  const [table] = found;

  const columns = [...equalityColumns, ...rangeColumns.slice(0, 1)].slice(0, 3);
  if (equalityColumns.length === 0 || !columns.every((c) => table.columns.includes(c))) return null;

  const existing = table.indexes.map(keyColumns);
  // In any order: which one comes first matters little when all of them are compared
  const has = existing.some((keys) => {
    const first = keys.slice(0, columns.length);
    return columns.every((c) => first.includes(c));
  });
  // With a unique key, PostgreSQL already finds the row directly
  const unique = table.indexes.some((d) => {
    const keys = keyColumns(d);
    return d.includes("UNIQUE") && keys.length > 0 && keys.every((k) => equalityColumns.includes(k));
  });
  if (has || unique) return null;
  return {
    table,
    columns,
    partly: existing.some((keys) => keys.length > 0 && columns.includes(keys[0])),
    ddl: `CREATE INDEX CONCURRENTLY ON ${ident(table.schema)}.${ident(table.table)} (${columns.map(ident).join(", ")});`,
  };
}

/** Everything that the numbers of a period say about one query, the most useful first. */
export function suggestionsFor(q: WindowQuery, minutes: number, tables: TableFacts[]): Suggestion[] {
  const share = q.pctOfTotalTime;
  if (share < MIN_SHARE || q.calls < MIN_CALLS || minutes <= 0) return [];
  const sql = withoutComments(q.queryText);
  const pages = (q.blksHit + q.blksRead) / q.calls;
  const rows = q.rows / q.calls;
  const perSecond = q.calls / (minutes * 60);
  const found: Suggestion[] = [];
  const add = (suggestionType: string, title: string, description: string, metadata: Record<string, unknown> = {}) =>
    found.push({
      queryid: q.queryid,
      suggestionType,
      title,
      description,
      severity: share >= HEAVY_SHARE || suggestionType === "regression" ? "warning" : "info",
      metadata: {
        queryText: q.queryText, pctOfTotalTime: share, calls: q.calls, meanTimeMs: q.meanTimeMs,
        rowsPerCall: rows, pagesPerCall: pages, periodMinutes: minutes, ...metadata,
      },
    });

  const { change } = q;
  if (change?.status === "slower" && change.comparedWith === "period") {
    add(
      "regression",
      `Slower than a week ago: ${ms(change.previousMeanTimeMs!)} → ${ms(q.meanTimeMs)}`,
      `Each call took ${percent(change.meanTimePct!)} longer than in the same 24 hours a week earlier. Compare its plans, and look for a table that grew or an index that is gone.`,
      { previousMeanMs: change.previousMeanTimeMs, currentMeanMs: q.meanTimeMs, pctChange: change.meanTimePct }
    );
  }

  // A sum or a count has to read many rows to return one
  const summarizes = /\b(count|sum|avg|min|max|\w+_agg)\s*\(|\bGROUP\s+BY\b|\bDISTINCT\b/i.test(sql);
  if (!summarizes && pages >= MIN_PAGES_PER_CALL && pages >= PAGES_PER_ROW * Math.max(rows, 1)) {
    const index = indexFor(q.queryText, tables);
    if (index) {
      const { table, columns, partly, ddl } = index;
      const together = columns.length === 1 ? `starts with ${columns[0]}` : `has ${columns.slice(0, -1).join(", ")} and ${columns.at(-1)} together`;
      add(
        "missing_index",
        `Reads ${size(pages)} of ${table.table} to find ${rowsOf(rows)}`,
        `That is the average of each call. No index ${together}${partly ? ", only some with a part of them" : ""}. One might help. Test it first, because every write has to update it too.`,
        { recommendedIndexDdl: ddl, tableName: table.table, schemaName: table.schema, indexColumns: columns }
      );
    }
  }

  const spill = q.tempBlksWritten / q.calls;
  if (spill >= MIN_SPILL_PER_CALL) {
    add(
      "temp_spill",
      `Writes ${size(spill)} of temporary files per call`,
      "A sort or a join didn't fit in work_mem, so it went to the disk. Sort or join fewer rows, or raise work_mem for the user that runs it, not for the whole server.",
      { tempBlksPerCall: spill }
    );
  }

  const read = q.blksHit + q.blksRead;
  if (q.blksRead >= MIN_DISK_PAGES && q.blksRead > q.blksHit) {
    add(
      "cache_miss",
      `Reads ${percent((q.blksRead / read) * 100)} of its data from the disk`,
      `It read ${size(q.blksRead)} that wasn't in PostgreSQL's cache. Look at its plan: it may read more than it needs. If it needs all of it, the server may have too little memory.`,
      { blksRead: q.blksRead, blksHit: q.blksHit }
    );
  }

  if (perSecond >= MANY_CALLS_PER_SECOND && q.meanTimeMs < FAST_MS && rows <= ONE_ROW && share >= MIN_SHARE_CALLS) {
    const each = `Each call takes only ${ms(q.meanTimeMs)}, but there are many.`;
    const [, verb] = sql.match(/^(select|insert|update|delete)\b/i) ?? [];
    const advice: Record<string, [string, string]> = {
      select: ["n_plus_one", "If your code runs it in a loop, read all the rows with one query."],
      insert: ["unbatched_insert", "If your code has several rows at once, put them in one INSERT, or in one transaction."],
      update: ["unbatched_update", "If your code changes several rows at once, do it in one UPDATE, or in one transaction."],
      delete: ["unbatched_delete", "If your code deletes several rows at once, do it in one DELETE, or in one transaction."],
    };
    const [type, text] = advice[verb?.toLowerCase() ?? ""] ?? [];
    if (type) add(type, `Runs ${plain(perSecond)} times a second, for one row or none each time`, `${each} ${text}`, { callsPerSecond: perSecond });
  }
  return found;
}

const MAX_SUGGESTIONS = 10;

/** Whether one starts with the other. The first is enough for now: once it exists, the numbers show if the other query needs more. */
function sameIndex(a: Suggestion, b: Suggestion): boolean {
  if (a.suggestionType !== "missing_index" || b.suggestionType !== "missing_index") return false;
  if (a.metadata.tableName !== b.metadata.tableName || a.metadata.schemaName !== b.metadata.schemaName) return false;
  const [x, y] = [a.metadata.indexColumns as string[], b.metadata.indexColumns as string[]];
  return x.slice(0, y.length).every((column, i) => column === y[i]);
}

/**
 * What to show: at most one for each query, and one for each index.
 * @param perQuery what there is to say about each query, the heaviest query first
 */
export function pickSuggestions(perQuery: Suggestion[][], isDismissed: (s: Suggestion) => boolean): Suggestion[] {
  const picked: Suggestion[] = [];
  for (const all of perQuery) {
    const next = all.find((s) => !isDismissed(s) && !picked.some((p) => sameIndex(p, s)));
    if (next) picked.push(next);
  }
  return picked.slice(0, MAX_SUGGESTIONS);
}
