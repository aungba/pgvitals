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
export const impactOf = (r: IndexRecommendation) => IMPACT[r.impact];

/** Bytes that following the advice frees. Null for one that needs space. */
export const freedBytes = ({ recommendationType: type, metadata: m }: IndexRecommendation): number | null =>
  type === "bloat" ? (m.bloat_bytes ?? null) : type === "unused" || type === "redundant" ? (m.index_size_bytes ?? null) : null;

/** The bytes of several, each index once: one can be unused and bloated. */
export function totalFreed(advice: IndexRecommendation[]): number {
  const largest = new Map<string, number>();
  for (const r of advice) {
    const key = `${r.metadata.schemaname}.${r.indexName}`;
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
