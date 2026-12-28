import type { Alert, AlertRule, AlertSettings, ChannelName } from "./api";
import { formatBytes, formatDuration, formatNumber } from "./format";
import { describeProblems, type ProblemView } from "./problems";

/* ===================================================================
   Alerts — names and texts of the alert types, their rules and channels
   =================================================================== */

export interface AlertTypeInfo {
  name: string;
  description: string;
  /** Left out when the check has no adjustable threshold. */
  unit?: string;
  min?: number;
  max?: number;
}

/** In the words of the page. Thresholds, and which alerts are recommended, come from the API. */
export const ALERT_TYPES: Record<string, AlertTypeInfo> = {
  connection_exhaustion: {
    name: "Connection Exhaustion", unit: "% of the limit", max: 100,
    description: "The whole server uses this share of max_connections, or refuses new ones.",
  },
  connection_hog: {
    name: "Connection Hog", unit: "% of the limit", max: 100,
    description: "One application uses this share of max_connections.",
  },
  idle_in_transaction: { name: "Idle in Transaction", unit: "seconds", description: "A session leaves a transaction open for this long." },
  blocking_chain: { name: "Blocking Chain", unit: "seconds", description: "A query waits for another transaction for this long." },
  lock_queue_storm: { name: "Lock Queue", unit: "sessions", min: 2, description: "One session blocks this many others." },
  monitoring_failure: {
    name: "Monitoring Failure", unit: "failed checks",
    description: "PG Vitals can't read this database this many times in a row.",
  },
  plan_regression: { name: "Plan Regression", description: "A query switches to a plan that costs over 30% more, or loses an index. The same plan counts only when the query also got slower." },
  replication_lag: { name: "Replication Lag", unit: "seconds", description: "A replica is this far behind, or stops copying." },
  wal_retention_risk: { name: "WAL Retention", unit: "MB", description: "A replication slot keeps this much WAL, which can fill the disk." },
  replication_slot_stalled: {
    name: "Stalled Replication Slot",
    description: "A replication slot has no reader. Also fires while a reader restarts, so WAL Retention is usually better.",
  },
  connection_spike: { name: "Connection Spike", unit: "% more", description: "Connections grow by this much between two checks, and by at least 10 and 2% of the limit." },
  cpu_pressure: {
    name: "CPU Pressure", unit: "% of the cores",
    description: "Queries need this share of the CPU cores over 6 checks. An estimate: PostgreSQL doesn't report CPU use.",
  },
  pool_exhaustion: { name: "Pool Exhaustion", unit: "clients", description: "This many clients wait for one PgBouncer pool. Needs the address of PgBouncer, on the Pooler page." },
};

export const alertName = (type: string) =>
  ALERT_TYPES[type]?.name ?? type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, " ");

/** From the first check that saw it to the last one. Older alerts only know when they were resolved. */
export const lasted = (a: Alert, now = Date.now()) =>
  (a.resolvedAt ? Date.parse(a.lastSeenAt ?? a.resolvedAt) : now) - Date.parse(a.firedAt);
export const seenOnce = (a: Alert) => a.resolvedAt !== null && a.lastSeenAt === a.firedAt;

/** One alert in words: what was seen, where, why, and what to do. */
export function describeAlert(a: Alert): ProblemView {
  return describeProblems([{
    id: a.id, type: a.alertType, severity: a.severity, title: null,
    description: a.rootCauseHint, details: a.details ?? {}, since: a.firedAt,
  }])[0];
}

const readable = (key: string) => {
  const text = key.replace(/_(seconds|bytes)$/, "").replace(/_/g, " ").replace(/\b(pid|wal|cpu|sql|id)\b/g, (w) => w.toUpperCase());
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** What was measured when the alert fired. */
export function measurements(details: Record<string, unknown> | null): [string, string][] {
  return Object.entries(details ?? {}).flatMap(([key, value]): [string, string][] => {
    if (value === null || value === undefined || value === "") return [];
    if (typeof value === "number") {
      if (/_seconds$/.test(key)) return [[readable(key), formatDuration(value)]];
      if (/bytes$|^byte_lag$/.test(key)) return [[readable(key), formatBytes(value)]];
      // Not "4,101": these are names, not amounts
      return [[readable(key), /pid|id$/.test(key) ? String(value) : formatNumber(value)]];
    }
    return [[readable(key), typeof value === "object" ? JSON.stringify(value) : String(value)]];
  });
}

export interface RuleValues {
  enabled: boolean;
  /** As typed, so that an empty field stays empty. */
  threshold: string;
  cooldown: string;
}

export function savedValues(settings: AlertSettings, type: string): RuleValues {
  const rule: AlertRule | undefined = settings.rules.find((r) => r.alertType === type);
  const fallback = settings.defaults.find((d) => d.alertType === type);
  return {
    enabled: rule?.enabled ?? false,
    threshold: String(rule?.thresholdValue ?? fallback?.thresholdValue ?? 1),
    cooldown: String(rule?.cooldownMinutes ?? 15),
  };
}

const isWhole = (text: string, min: number, max: number) => /^\d+$/.test(text) && Number(text) >= min && Number(text) <= max;

/** What is wrong with a rule's values, or null. */
export function ruleError(type: string, { enabled, threshold, cooldown }: RuleValues, cpuCores: string): string | null {
  const { unit, min = 1, max = 1_000_000 } = ALERT_TYPES[type] ?? {};
  if (unit && !isWhole(threshold, min, max)) {
    return max < 1_000_000 ? `Enter a whole number from ${min} to ${max}` : `Enter a whole number of ${min} or more`;
  }
  if (!isWhole(cooldown, 1, 10_080)) return "Enter a pause of 1 to 10,080 minutes";
  if (type === "cpu_pressure") {
    if (enabled && !cpuCores) return "Enter the number of CPU cores first";
    if (cpuCores && !isWhole(cpuCores, 1, 1024)) return "Enter 1 to 1,024 CPU cores";
  }
  return null;
}

export const CHANNELS: { name: ChannelName; label: string }[] = [
  { name: "slack", label: "Slack" },
  { name: "email", label: "Email" },
  { name: "pagerduty", label: "PagerDuty" },
  { name: "teams", label: "Microsoft Teams" },
  { name: "webhook", label: "Webhook" },
];
