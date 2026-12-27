import { generateFingerprint, hintToAlertType, type AlertSource } from "../alerting/fingerprint.js";
import type { GeneratedHint } from "../collector/rules-engine.js";

/* ===================================================================
   Groups — which problems belong to one incident. Those that affect each
   other share one. Everything else gets its own, so that two unrelated
   problems at the same time stay apart.
   =================================================================== */

export const SESSIONS = "sessions";
export const UNREACHABLE = "unreachable";

/**
 * Too common, or too short, to be an incident on their own. They join one that is open,
 * but don't start it, keep it open or make it worse. Unless they raise an alert.
 */
const JOINS_ONLY = new Set(["connection_spike", "micro_query_lock_storm"]);
export const joinsOnly = (ruleType: string) => JOINS_ONLY.has(ruleType);

/** The kind of a group: "sessions", "plan", "replica", "slot" or "unreachable". */
export const kindOf = (groupKey: string) => groupKey.split(":")[0];
export const subjectOf = (groupKey: string) => groupKey.slice(groupKey.indexOf(":") + 1);

export function groupOf(hint: GeneratedHint, all: GeneratedHint[] = []): string {
  const m = hint.metadata;
  switch (hint.ruleType) {
    case "plan_regression":
      return `plan:${m.queryid}`;
    case "replication_lag":
    case "replication_not_streaming":
      return `replica:${m.replica_name ?? "unknown"}`;
    case "wal_retention_risk":
    case "replication_slot_stalled":
      return `slot:${m.slot_name ?? "unknown"}`;
    case "monitoring_failure":
      // A full server refuses PG Vitals too. That is the connection problem, not another one
      return all.some((h) => h.ruleType === "connection_exhaustion") ? SESSIONS : UNREACHABLE;
    case "invalid_indexes":
    case "checkpoint_sync_stall":
      return hint.ruleType;
    default:
      return SESSIONS;
  }
}

/** Which check sees a rule's problems, and can therefore say that they are gone. */
export function sourceOf(ruleType: string): AlertSource {
  switch (ruleType) {
    case "plan_regression":
      return "plans";
    case "replication_lag":
    case "replication_not_streaming":
      return "replication";
    case "wal_retention_risk":
    case "replication_slot_stalled":
      return "slots";
    case "pool_exhaustion":
      return "pooler";
    default:
      return "connections";
  }
}

/** The same for the same problem at the next check. */
export const identityOf = (monitoredDbId: string, hint: GeneratedHint) =>
  hintToAlertType(hint.ruleType)
    ? generateFingerprint(monitoredDbId, hint)
    : `${hint.ruleType}:${String(hint.metadata.query_snippet ?? hint.metadata.pid ?? "")}`;
