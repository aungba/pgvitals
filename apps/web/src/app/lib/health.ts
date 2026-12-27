import type { Autovacuum, Health, HealthTable, Replica, ReplicaPoint, ReplicationSlot } from "./api";
import { formatAge, formatBytes, formatDuration, formatNumber, plural } from "./format";

/* ===================================================================
   Health — when a table, a replica or the whole database needs attention
   =================================================================== */

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const MINUTE = 60_000;

export const HEALTH_TABS = [
  { key: "vacuum", label: "Vacuum" },
  { key: "storage", label: "Storage" },
  { key: "replication", label: "Replication" },
] as const;
export type HealthTab = (typeof HEALTH_TABS)[number]["key"];

export type Tone = "warning" | "critical";
type Named = { schemaName: string; tableName: string };

/** Unique, also when two schemas have a table with the same name. */
export const tableKey = (t: Named) => `${t.schemaName}.${t.tableName}`;
/** Without "public", which most tables are in. */
export const shortName = (t: Named) => (t.schemaName === "public" ? t.tableName : tableKey(t));

const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;
export const sqlName = (t: Named) => `${quoted(t.schemaName)}.${quoted(t.tableName)}`;
export const vacuumSql = (t: Named) => `VACUUM (ANALYZE) ${sqlName(t)};`;

/**
 * Judged by dead rows, not by days: a table that nobody changes needs no vacuum,
 * and a few dead rows in a small table cost nothing.
 */
export function vacuumTone({ nDeadTup, deadTupRatio }: Pick<HealthTable, "nDeadTup" | "deadTupRatio">): Tone | null {
  if (nDeadTup < 1000 || deadTupRatio < 20) return null;
  return deadTupRatio >= 40 && nDeadTup >= 10_000 ? "critical" : "warning";
}

/** Space worth winning back. */
export const isBloated = (t: Pick<HealthTable, "estimatedBloatBytes" | "estimatedBloatPct">) =>
  (t.estimatedBloatPct ?? 0) >= 50 && (t.estimatedBloatBytes ?? 0) >= GB;

const XID_CRITICAL = 1_500_000_000;
/** Autovacuum starts at `freezeMaxAge`, so an age around it is normal. */
export function xidTone(age: number | null, freezeMaxAge: number | null): Tone | null {
  if (age === null) return null;
  if (age >= XID_CRITICAL) return "critical";
  return age >= Math.max(500_000_000, 1.5 * (freezeMaxAge ?? 200_000_000)) ? "warning" : null;
}

export function replicaTone(r: Pick<Replica, "replicationState" | "timeLagSeconds">): Tone | null {
  if (r.replicationState !== "streaming") return "critical";
  const lag = r.timeLagSeconds ?? 0;
  return lag >= 120 ? "critical" : lag >= 30 ? "warning" : null;
}

const isLost = (s: Pick<ReplicationSlot, "walStatus">) => s.walStatus === "lost" || s.walStatus === "unreserved";
export function slotTone(s: Pick<ReplicationSlot, "active" | "walStatus" | "retainedBytes" | "conflicting">): Tone | null {
  if (isLost(s) || s.conflicting || s.retainedBytes >= 1000 * MB || (!s.active && s.retainedBytes >= 250 * MB)) return "critical";
  return !s.active || s.retainedBytes >= 250 * MB ? "warning" : null;
}

export interface AttentionItem {
  key: string;
  tone: Tone;
  title: string;
  text: string;
  /** Where to see more: a tab of this page, or another page of the database. */
  link?: { label: string; path: string };
}

/** What has loaded. A part that failed is left out, and named by the page. */
export interface HealthData {
  health?: Health;
  tables?: HealthTable[];
  autovacuum?: Autovacuum;
  replicas?: Replica[];
  slots?: ReplicationSlot[];
}

const tab = (key: HealthTab, more: Record<string, string> = {}) => `/health?${new URLSearchParams({ tab: key, ...more })}`;
const names = (list: string[]) => (list.length > 3 ? `${list.slice(0, 3).join(", ")} and ${list.length - 3} more` : list.join(", "));

/** The most serious first. */
export function attention({ health, tables = [], autovacuum, replicas = [], slots = [] }: HealthData, now = Date.now()): AttentionItem[] {
  const items: AttentionItem[] = [];
  const current = health?.current;
  const day = health?.day;

  if (current && now - Date.parse(current.capturedAt) > 15 * MINUTE) {
    items.push({
      key: "old", tone: "warning", title: "These numbers are old",
      text: `The last check worked ${formatAge(now - Date.parse(current.capturedAt))} ago. PG Vitals normally checks every 5 minutes.`,
    });
  }

  const age = xidTone(current?.xidAge ?? null, current?.autovacuumFreezeMaxAge ?? null);
  if (age) {
    items.push({
      key: "xid", tone: age, title: `Transaction IDs are ${current!.xidPercentUsed!.toFixed(0)}% used up`,
      text: "PostgreSQL stops accepting writes when they run out. Vacuum the oldest tables, and end old transactions that hold it back.",
      link: { label: "Oldest tables", path: `${tab("vacuum")}#oldest` },
    });
  }

  if (autovacuum && !autovacuum.enabled) {
    items.push({
      key: "autovacuum", tone: "critical", title: "Autovacuum is off",
      text: "Dead rows stay in every table until someone runs VACUUM. Set autovacuum = on.",
    });
  } else if (autovacuum?.running && autovacuum.running.length >= autovacuum.maxWorkers && autovacuum.waiting.length > 0) {
    items.push({
      key: "workers", tone: "warning", title: `All ${autovacuum.maxWorkers} autovacuum workers are busy`,
      text: `${plural(autovacuum.waiting.length, "table has", "tables have")} to wait. More workers, or a higher autovacuum_vacuum_cost_limit, clean up faster.`,
      link: { label: "Workers", path: `${tab("vacuum")}#autovacuum` },
    });
  }

  const dirty = tables.filter(vacuumTone).sort((a, b) => b.nDeadTup - a.nDeadTup);
  if (dirty.length) {
    const [worst] = dirty;
    items.push({
      key: "dead", tone: dirty.some((t) => vacuumTone(t) === "critical") ? "critical" : "warning",
      title: dirty.length === 1 ? `${shortName(worst)} needs a vacuum` : `${dirty.length} tables need a vacuum`,
      text: `${worst.deadTupRatio.toFixed(0)}% of the rows in ${shortName(worst)} are dead (${formatNumber(worst.nDeadTup)}). They take space and slow down scans.`,
      link: { label: `Open ${shortName(worst)}`, path: tab("vacuum", { table: tableKey(worst) }) },
    });
  }

  const bloated = tables.filter(isBloated).sort((a, b) => b.estimatedBloatBytes! - a.estimatedBloatBytes!);
  if (bloated.length) {
    items.push({
      key: "bloat", tone: "warning",
      title: `About ${formatBytes(bloated.reduce((sum, t) => sum + t.estimatedBloatBytes!, 0))} is empty space in ${plural(bloated.length, "table")}`,
      text: `${names(bloated.map(shortName))}. A normal vacuum reuses this space but doesn't give it back to the disk.`,
      link: { label: `Open ${shortName(bloated[0])}`, path: tab("vacuum", { table: tableKey(bloated[0]) }) },
    });
  }

  for (const s of slots) {
    const tone = slotTone(s);
    if (!tone) continue;
    items.push({
      key: `slot ${s.slotName}`, tone,
      title: isLost(s)
        ? `The slot ${s.slotName} lost WAL it needs`
        : s.conflicting ? `The slot ${s.slotName} was invalidated`
        : s.active ? `The slot ${s.slotName} is far behind` : `Nothing reads from the slot ${s.slotName}`,
      text: isLost(s) || s.conflicting
        ? "Its replica or consumer can't continue and has to be set up again."
        : `It keeps ${formatBytes(s.retainedBytes)} of WAL on disk${s.active ? "" : ", and more until its reader is back or it is dropped"}.`,
      link: { label: "Open the slot", path: tab("replication", { slot: s.slotName }) },
    });
  }

  for (const r of replicas) {
    const tone = replicaTone(r);
    if (!tone) continue;
    const stopped = r.replicationState !== "streaming";
    items.push({
      key: `replica ${r.id}`, tone,
      title: stopped ? `${r.replicaName} isn't streaming` : `${r.replicaName} is ${formatDuration(r.timeLagSeconds!)} behind`,
      text: stopped ? `Its state is "${r.replicationState}". ${formatBytes(r.byteLag)} are still to copy.` : `Reads there are old. ${formatBytes(r.byteLag)} are still to copy.`,
      link: { label: "Replicas", path: tab("replication") },
    });
  }

  if (current?.archiveFailing) {
    items.push({
      key: "archive", tone: "critical", title: "WAL archiving fails",
      text: `The newest attempt failed${current.lastFailedWal ? ` for ${current.lastFailedWal}` : ""}${day?.failedWal ? `, ${plural(day.failedWal, "failure")} in 24 hours` : ""}. Backups to a point in time miss this part, and WAL stays on disk. The reason is in PostgreSQL's log.`,
    });
  }

  const early = day?.checkpointsRequested ?? 0;
  const checkpoints = early + (day?.checkpointsTimed ?? 0);
  if (early >= 5 && early / checkpoints > 0.5) {
    items.push({
      key: "checkpoints", tone: "warning", title: `${early} of ${checkpoints} checkpoints came early`,
      text: "The WAL reached max_wal_size before the time was up, or something asked for a checkpoint. Early ones write more to disk.",
      link: { label: "Check max_wal_size", path: "/config" },
    });
  }

  if (current?.cacheHitRatio != null && current.cacheHitRatio < 90) {
    items.push({
      key: "cache", tone: "warning", title: `Only ${current.cacheHitRatio.toFixed(1)}% of reads come from memory`,
      text: "99% is usual for web applications, less for analytics. Look for queries that read whole tables, or for a small shared_buffers.",
      link: { label: "Caches per table", path: tab("storage") },
    });
  }

  if (day?.deadlocks) {
    items.push({
      key: "deadlocks", tone: "warning", title: `${plural(day.deadlocks, "deadlock")} in 24 hours`,
      text: "PostgreSQL canceled a transaction to end each one.",
      link: { label: "Server events", path: "/logs?filter=deadlock" },
    });
  }

  return items.sort((a, b) => Number(b.tone === "critical") - Number(a.tone === "critical"));
}

/** 1240000000 → "1.24 billion" */
export function formatXids(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} billion`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(0)} million`;
  return n.toLocaleString();
}

/** 1536 → "+1.5 KB/day" */
export function formatGrowth(bytes: number): string {
  return Math.abs(bytes) < 1 ? "0 B/day" : `${bytes > 0 ? "+" : ""}${formatBytes(Math.round(bytes))}/day`;
}

export interface LagPoint {
  at: number;
  lags: Record<string, number | null>;
}

/** One point per time with the lag of every replica. The slowest replica comes first. */
export function toLines(history: ReplicaPoint[]): { names: string[]; points: LagPoint[] } {
  const points = new Map<number, LagPoint>();
  const worst = new Map<string, number>();
  for (const h of history) {
    const at = Date.parse(h.capturedAt);
    if (!points.has(at)) points.set(at, { at, lags: {} });
    // PostgreSQL reports no lag when there is nothing to copy
    points.get(at)!.lags[h.replicaName] = h.timeLagSeconds ?? (h.byteLag === 0 ? 0 : null);
    worst.set(h.replicaName, Math.max(worst.get(h.replicaName) ?? 0, h.timeLagSeconds ?? 0));
  }
  return { names: [...worst].sort((a, b) => b[1] - a[1]).map(([name]) => name), points: [...points.values()].sort((a, b) => a.at - b.at) };
}
