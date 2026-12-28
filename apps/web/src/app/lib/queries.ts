import type { QueryStat, QuerySuggestion } from "./api";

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

/** A statement for one line. The columns and values of an INSERT say little, and push the rest out of view. */
export function shortSql(sql: string): string {
  return sql
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(INSERT INTO [^\s(]+ ?)\([^)]*\)/i, "$1(…)")
    .replace(/^(INSERT INTO [^\s(]+(?: ?\(…\))? VALUES ?)\(.*?(?=(?: (?:ON CONFLICT|RETURNING)\b.*)?$)/i, "$1(…)");
}

const QUIET =
  /("[^"]*"|'(?:[^']|'')*')|\b(SELECT|DISTINCT|FROM|WHERE|GROUP|HAVING|ORDER|BY|LIMIT|OFFSET|LEFT|RIGHT|FULL|INNER|OUTER|CROSS|JOIN|ON|UPDATE|SET|INSERT|INTO|VALUES|DELETE|RETURNING|WITH|AS|AND|OR|NOT|IN|IS|NULL|CASE|WHEN|THEN|ELSE|END|CONFLICT|DO|NOTHING|UNION|ALL)\b/gi;

/** Splits off the keywords, so that names can stand out. Text in quotes stays whole. */
export function sqlParts(sql: string): { text: string; keyword: boolean }[] {
  const parts: { text: string; keyword: boolean }[] = [];
  let end = 0;
  for (const match of sql.matchAll(QUIET)) {
    if (!match[2]) continue;
    if (match.index > end) parts.push({ text: sql.slice(end, match.index), keyword: false });
    parts.push({ text: match[2], keyword: true });
    end = match.index + match[2].length;
  }
  if (end < sql.length) parts.push({ text: sql.slice(end), keyword: false });
  return parts;
}

/** About as much of a statement as a row shows */
const VISIBLE = 48;

/**
 * What tells apart statements that start the same: the rows of an INSERT with many
 * of them, and the start of the query ID when that isn't enough. The search finds it.
 */
export function distinctions(queries: QueryStat[]): Map<number, string> {
  const seen = queries.map((q) => {
    const many = /^\s*INSERT\b[^]*\)\s*,\s*\(/i.test(q.queryText) && q.calls > 0;
    const rows = many ? Math.round(q.rowsReturned / q.calls) : 0;
    const note = rows > 1 ? `${rows.toLocaleString()} rows per call` : "";
    return { id: q.queryid, note, key: `${shortSql(q.queryText).slice(0, VISIBLE)}|${note}` };
  });
  const count = new Map<string, number>();
  for (const { key } of seen) count.set(key, (count.get(key) ?? 0) + 1);
  return new Map(
    seen.map(({ id, note, key }) => [
      id,
      [note, count.get(key)! > 1 && `#${String(Math.abs(id)).slice(0, 6)}`].filter(Boolean).join(" "),
    ])
  );
}

/** Fewer points are a straight line that says nothing. */
export const hasTrend = (q: QueryStat) => (q.trend?.filter((v) => v !== null).length ?? 0) >= 6;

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
    .filter((q) => matches[filter](q) && (!text || q.queryText.toLowerCase().includes(text) || String(q.queryid).includes(text.replace(/^#/, ""))))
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
  /** Null when there is no reason to believe that an index helps. */
  indexDdl: string | null;
  /** Percent of the database time in the last 24 hours. */
  share: number | null;
}

/** What a suggestion is about. Its SQL is in its own data or else in the list. */
export function detailsOf({ metadata, queryid }: QuerySuggestion, queries: QueryStat[]): SuggestionDetails {
  const string = (key: string) => (typeof metadata?.[key] === "string" ? (metadata[key] as string).trim() : "");
  return {
    queryText: string("queryText") || queries.find((q) => q.queryid === queryid)?.queryText.trim() || "",
    indexDdl: string("recommendedIndexDdl") || null,
    share: typeof metadata?.pctOfTotalTime === "number" ? metadata.pctOfTotalTime : null,
  };
}
