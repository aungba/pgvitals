import type { IncidentProblem } from "./types.js";

/* ===================================================================
   Titles — names an incident after its most telling problem
   =================================================================== */

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const waiting = (n: number) => `${plural(n, "session")} ${n === 1 ? "waits" : "wait"} for a lock`;

const blocked = (p: IncidentProblem) => Math.max(p.most, Number(p.details.blocked_count) || 0);

const isQueue = (p: IncidentProblem) => p.ruleType === "lock_queue_storm" || p.ruleType === "blocking_chain_long";

const TITLES: Record<string, (p: IncidentProblem) => string> = {
  connection_exhaustion: () => "Connections are running out",
  monitoring_failure: () => "PG Vitals can't reach this database",
  lock_queue_storm: (p) => waiting(blocked(p)),
  blocking_chain_long: (p) => waiting(blocked(p)),
  cpu_pressure: () => "More queries are running than the CPU can handle",
  connection_hog: (p) => `${p.details.application_name || "One service"} uses most of the connections`,
  pool_exhaustion: (p) => `The pool ${p.details.pool_name ?? ""} is full`.replace("  ", " "),
  idle_in_transaction_long: (p) => (p.most === 1 ? "A transaction was left open" : `${plural(p.most, "transaction")} were left open`),
  micro_query_lock_storm: () => "Many sessions write to the same rows",
  connection_spike: () => "Connections jumped",
  replication_not_streaming: (p) => `${p.details.replica_name ?? "A replica"} stopped copying`,
  replication_lag: (p) => `${p.details.replica_name ?? "A replica"} is behind`,
  wal_retention_risk: (p) => `WAL is piling up for ${p.details.slot_name ?? "a replication slot"}`,
  replication_slot_stalled: (p) => `Nothing reads from ${p.details.slot_name ?? "a replication slot"}`,
  plan_regression: () => "A query got a worse plan",
};
/** The first one names the incident, unless another is more severe. */
const ORDER = Object.keys(TITLES);

/** @param all the problems it happened with. Two of them count waiting sessions, but not all of the same ones */
export const titleOfProblem = (p: IncidentProblem, all: IncidentProblem[] = []) =>
  (isQueue(p) ? waiting(Math.max(...[p, ...all.filter(isQueue)].map(blocked))) : TITLES[p.ruleType]?.(p) ?? p.title).slice(0, 512);

export function titleOf(problems: IncidentProblem[]): string {
  const rank = (p: IncidentProblem) => ORDER.indexOf(p.ruleType) + 1 || ORDER.length + 1;
  const [first] = [...problems].sort(
    (a, b) => Number(b.severity === "critical") - Number(a.severity === "critical") || rank(a) - rank(b)
  );
  return titleOfProblem(first, problems);
}
