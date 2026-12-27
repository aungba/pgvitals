import type { QueryStat, QuerySuggestion } from "./api";
import { analyzeSqlAdvice } from "./sqlAdvisor";

/* ===================================================================
   Queries — which ones to show, in which order, and what to say
   about them
   =================================================================== */

export type QuerySort = "share" | "added" | "change" | "calls" | "mean" | "total" | "rows" | "rowsPerCall" | "temp" | "statement";
export type QueryFilter = "all" | "select" | "writes" | "slow" | "heavy" | "slower";

type ServerSort = "total_time" | "calls" | "mean_time" | "rows" | "temp_blks" | "change";

/** `server` picks the 50 queries to load, from the most down. */
export const SORTS: { key: QuerySort; label: string; server: ServerSort; compares?: boolean }[] = [
  { key: "share", label: "Database time", server: "total_time" },
  { key: "added", label: "Added time", server: "change", compares: true },
  { key: "change", label: "Change in speed", server: "change", compares: true },
  { key: "calls", label: "Calls", server: "calls" },
  { key: "mean", label: "Average time", server: "mean_time" },
  { key: "rows", label: "Rows", server: "rows" },
  { key: "rowsPerCall", label: "Rows per call", server: "rows" },
  { key: "temp", label: "Disk spill", server: "temp_blks" },
  { key: "total", label: "Total time", server: "total_time" },
  { key: "statement", label: "Statement", server: "total_time" },
];

export const FILTERS: { key: QueryFilter; label: string }[] = [
  { key: "all", label: "All statements" },
  { key: "select", label: "SELECT" },
  { key: "writes", label: "Writes" },
  { key: "slow", label: "Over 100 ms" },
  { key: "heavy", label: "Over 15% of time" },
  { key: "slower", label: "Slower than before" },
];

/** The filter named in an address. The Logs page links to "dml". */
export function parseFilter(value: string | null): QueryFilter {
  if (value === "dml") return "writes";
  return FILTERS.find((f) => f.key === value)?.key ?? "all";
}

/** Without a period there is no comparison, only the trend over 7 days. */
export const isSlower = (q: QueryStat) =>
  q.change === undefined ? (q.meanTimeTrend ?? 0) > 10 : q.change?.status === "slower";

export const isHeavy = (q: QueryStat) => q.pctOfTotalTime >= 15;
export const isSlow = (q: QueryStat) => q.meanTimeMs >= 100;

/** The first table of a statement, without its schema. */
export function tableOf(sql: string): string | null {
  const name = sql.match(/\b(?:FROM|JOIN|UPDATE|INTO)\s+([a-zA-Z0-9_."]+)/i)?.[1].replace(/"/g, "").split(".").pop();
  return name && name.length > 1 ? name : null;
}

const KEYWORDS =
  "SELECT|FROM|WHERE|GROUP BY|HAVING|ORDER BY|LIMIT|OFFSET|(?:(?:LEFT|RIGHT|FULL)(?: OUTER)? |INNER |CROSS )?JOIN|UPDATE|SET|INSERT INTO|VALUES|DELETE FROM|RETURNING";

/** Each clause on its own line. Leaves text in quotes alone. */
export function formatSql(sql: string): string {
  const flat = new RegExp(`('(?:[^']|'')*'|"[^"]*")|\\s*\\b(${KEYWORDS.replace(/ (?=[A-Z])/g, "\\s+")})\\b`, "gi");
  return sql
    .trim()
    .replace(flat, (match, quoted?: string, keyword?: string) =>
      quoted ? match : `\n${keyword!.replace(/\s+/g, " ").toUpperCase()}`
    )
    .trim();
}

const VALUE: Record<Exclude<QuerySort, "statement">, (q: QueryStat) => number | null> = {
  share: (q) => q.pctOfTotalTime,
  added: (q) => q.change?.extraMsPerMin ?? null,
  change: (q) => (q.change === undefined ? q.meanTimeTrend : (q.change?.meanTimePct ?? null)),
  calls: (q) => q.calls,
  mean: (q) => q.meanTimeMs,
  total: (q) => q.totalTimeMs,
  rows: (q) => q.rowsReturned,
  rowsPerCall: (q) => (q.calls > 0 ? q.rowsReturned / q.calls : null),
  temp: (q) => q.tempBlksWritten,
};

export function selectQueries(
  queries: QueryStat[],
  { search, filter, sort, descending }: { search: string; filter: QueryFilter; sort: QuerySort; descending: boolean }
): QueryStat[] {
  const text = search.trim().toLowerCase();
  const matches: Record<QueryFilter, (q: QueryStat) => boolean> = {
    all: () => true,
    select: (q) => /^\s*(SELECT|WITH)\b/i.test(q.queryText),
    writes: (q) => /^\s*(UPDATE|INSERT|DELETE|MERGE)\b/i.test(q.queryText),
    slow: isSlow,
    heavy: isHeavy,
    slower: isSlower,
  };
  const direction = descending ? -1 : 1;
  return queries
    .filter((q) => matches[filter](q) && (!text || q.queryText.toLowerCase().includes(text) || String(q.queryid).includes(text)))
    .sort((a, b) => {
      if (sort === "statement") return direction * a.queryText.localeCompare(b.queryText);
      const [x, y] = [VALUE[sort](a), VALUE[sort](b)];
      // Those without a value stay last in both directions
      if (x === null || y === null) return Number(x === null) - Number(y === null);
      return direction * (x - y);
    });
}

/** The slower queries that cost the most extra time. Those that hardly use the database don't matter. */
export const mostSlower = (queries: QueryStat[], count = 3) =>
  queries
    .filter((q) => q.change?.status === "slower" && q.pctOfTotalTime >= 1)
    .sort((a, b) => b.change!.extraMsPerMin - a.change!.extraMsPerMin)
    .slice(0, count);

export interface SuggestionDetails {
  queryText: string;
  indexDdl: string | null;
  /** Database time an index might save. An estimate, 0 when unknown. */
  savedHours: number;
}

/** What a suggestion is about, from its own data or else from the query in the list. */
export function detailsOf({ metadata, queryid }: QuerySuggestion, queries: QueryStat[]): SuggestionDetails {
  const query = queries.find((q) => q.queryid === queryid);
  const number = (key: string) => (typeof metadata?.[key] === "number" ? (metadata[key] as number) : undefined);
  const string = (key: string) => (typeof metadata?.[key] === "string" ? (metadata[key] as string).trim() : undefined);

  const queryText = string("queryText") || query?.queryText.trim() || "";
  const calls = number("calls") ?? query?.calls;
  const mean = number("meanTimeMs") ?? query?.meanTimeMs;
  const advice = queryText ? analyzeSqlAdvice(queryText, calls, mean) : null;
  return {
    queryText,
    indexDdl: string("recommendedIndexDdl") || advice?.recommendedIndexDdl || null,
    savedHours: number("estimatedSavingsHours") ?? (calls && mean ? (advice?.estimatedSavingsHours ?? 0) : 0),
  };
}
