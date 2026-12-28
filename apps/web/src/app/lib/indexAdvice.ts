import type { AdviceType, IndexRecommendation } from "./api";

/* ===================================================================
   Index Advice — words and order for what the check of the indexes found
   =================================================================== */

export const ADVICE: Record<AdviceType, { label: string; plural: string; action: string; why: string }> = {
  invalid: { label: "Invalid", plural: "Invalid", action: "Build it again", why: "An index that isn't finished slows down writes and helps no query." },
  redundant: { label: "Duplicate", plural: "Duplicates", action: "Drop it", why: "Another index can do its work." },
  unused: { label: "Not used", plural: "Not used", action: "Drop it, if nothing else needs it", why: "Every write has to update it, and it takes space in the cache and in backups." },
  bloat: { label: "Bloated", plural: "Bloated", action: "Build it again", why: "Updates and deletes left empty space, so reading it takes longer." },
  missing: { label: "Missing", plural: "Missing", action: "Create it", why: "Without an index, PostgreSQL reads the whole table each time." },
};
export const ADVICE_TYPES = Object.keys(ADVICE) as AdviceType[];
export const isAdviceType = (value: string | null): value is AdviceType => value !== null && value in ADVICE;

const IMPACT = { high: 3, medium: 2, low: 1 };
/** What counts as a lot: rows read in full, or bytes to win back. */
const MUCH = { rows: 1e9, bytes: 50 * 1024 ** 2 };

/** Orders by impact, then by how much there is to win. */
export function impactOf(r: IndexRecommendation): number {
  // A broken index only costs, so it comes first
  if (r.recommendationType === "invalid") return IMPACT[r.impact] + 0.999;
  const part = (value: number, much: number) => (value / (value + much)) * 0.99;
  const share = r.recommendationType === "missing" ? part(r.metadata.seq_tup_read ?? 0, MUCH.rows) : part(freedBytes(r) ?? 0, MUCH.bytes);
  return IMPACT[r.impact] + share;
}

/** Bytes that following the advice frees. Null for one that needs space. */
export const freedBytes = ({ recommendationType: type, metadata: m }: IndexRecommendation): number | null =>
  type === "bloat" ? (m.bloat_bytes ?? null) : type === "unused" || type === "redundant" ? (m.index_size_bytes ?? null) : null;

const indexKey = (r: IndexRecommendation) => `${r.metadata.schemaname}.${r.indexName}`;

/** The advice that an index is bloated, when another one says to drop it or build it again anyway. */
export const bloatOf = (r: IndexRecommendation, advice: IndexRecommendation[]) =>
  r.recommendationType === "bloat" || r.indexName === null
    ? undefined
    : advice.find((b) => b.recommendationType === "bloat" && indexKey(b) === indexKey(r));

/** Open advice, one per index. Bloat comes back when the other advice is dismissed. */
export function openAdvice(advice: IndexRecommendation[]): IndexRecommendation[] {
  const open = advice.filter((r) => !r.dismissed);
  const covered = new Set(open.map((r) => bloatOf(r, open)));
  return open.filter((r) => !covered.has(r));
}

/** The bytes of several, each index once: one can be unused and bloated. */
export function totalFreed(advice: IndexRecommendation[]): number {
  const largest = new Map<string, number>();
  for (const r of advice) {
    const key = indexKey(r);
    largest.set(key, Math.max(largest.get(key) ?? 0, freedBytes(r) ?? 0));
  }
  return [...largest.values()].reduce((sum, bytes) => sum + bytes, 0);
}

/** Without CONCURRENTLY it is faster and works inside a transaction, but blocks writes. */
export const toSql = (ddl: string, concurrently: boolean) => {
  const plain = ddl.replace(/\s+CONCURRENTLY\b/i, "");
  return concurrently ? plain.replace(/^(\s*(?:CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX|REINDEX\s+INDEX))\b/i, "$1 CONCURRENTLY") : plain;
};

/** `schema.name` for everything outside the usual schema. */
export const tableName = ({ tableName: name, metadata: { schemaname } }: IndexRecommendation) =>
  !schemaname || schemaname === "public" ? name : `${schemaname}.${name}`;

export const matches = (r: IndexRecommendation, search: string) =>
  `${tableName(r)} ${r.indexName ?? ""} ${r.metadata.covering_index_name ?? ""}`.toLowerCase().includes(search.trim().toLowerCase());
