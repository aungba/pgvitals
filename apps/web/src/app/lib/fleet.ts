import type { DatabaseSummary } from "./api";
import { formatAge } from "./format";
import { describeProblems, type ProblemView } from "./problems";

/* ===================================================================
   All databases — the state of each one, and the order to look at them
   =================================================================== */

export interface FleetRow extends DatabaseSummary {
  issues: ProblemView[];
  critical: number;
  warning: number;
}

export type FleetSort = "status" | "name" | "connections" | "cache" | "lag" | "size";

export function toRows(databases: DatabaseSummary[]): FleetRow[] {
  return databases.map((db) => {
    const issues = describeProblems(db.problems);
    const critical = issues.filter((i) => i.severity === "critical").length;
    return { ...db, issues, critical, warning: issues.length - critical };
  });
}

export function statusOf(row: FleetRow, now: number): { label: string; tone: "good" | "warning" | "critical" | "neutral" } {
  if (row.stale) return { label: `No data for ${formatAge(now - Date.parse(row.updatedAt!))}`, tone: "critical" };
  if (row.critical) return { label: `${row.critical} critical${row.warning ? `, ${row.warning} warning` : ""}`, tone: "critical" };
  if (row.warning) return { label: `${row.warning} warning`, tone: "warning" };
  if (!row.updatedAt) return { label: "Waiting for data", tone: "neutral" };
  return { label: "Healthy", tone: "good" };
}

/** The higher, the sooner to look at it. */
const urgency = (r: FleetRow) =>
  (r.stale ? 1_000_000 : 0) + r.critical * 10_000 + r.warning * 100 + (r.connections?.percent ?? 0) / 100;

const VALUE: Record<Exclude<FleetSort, "name">, (r: FleetRow) => number | null> = {
  status: urgency,
  connections: (r) => r.connections?.percent ?? null,
  cache: (r) => r.cacheHitRatio,
  lag: (r) => r.replicaLagSeconds,
  size: (r) => r.dbSizeBytes,
};

/** Rows without a value stay last in both directions. */
export function sortRows(rows: FleetRow[], sort: FleetSort, descending: boolean): FleetRow[] {
  const direction = descending ? -1 : 1;
  return [...rows].sort((a, b) => {
    const byName = a.name.localeCompare(b.name);
    if (sort === "name") return direction * byName;
    const [x, y] = [VALUE[sort](a), VALUE[sort](b)];
    if (x === null || y === null) return Number(x === null) - Number(y === null) || byName;
    return direction * (x - y) || byName;
  });
}
