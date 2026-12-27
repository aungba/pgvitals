import { alertRules, db, monitoredDatabases } from "@pgvitals/db";
import { asc, eq } from "drizzle-orm";
import type { ChannelsConfig } from "./channels.js";
import type { AlertType } from "./fingerprint.js";

/* ===================================================================
   Default Alert Rules — what a new database is alerted about
   =================================================================== */

interface AlertDefault {
  alertType: AlertType;
  thresholdValue: number;
  /** On for new databases. The others are too noisy, or need setting up first. */
  recommended: boolean;
}

/** Alert types that can be turned on in the app, in the order it shows them. */
export const ALERT_DEFAULTS: AlertDefault[] = [
  { alertType: "connection_exhaustion", thresholdValue: 80, recommended: true },
  { alertType: "connection_hog", thresholdValue: 70, recommended: true },
  { alertType: "idle_in_transaction", thresholdValue: 300, recommended: true },
  { alertType: "blocking_chain", thresholdValue: 30, recommended: true },
  { alertType: "lock_queue_storm", thresholdValue: 5, recommended: true },
  { alertType: "monitoring_failure", thresholdValue: 3, recommended: true },
  { alertType: "plan_regression", thresholdValue: 1, recommended: true },
  { alertType: "replication_lag", thresholdValue: 30, recommended: true },
  { alertType: "wal_retention_risk", thresholdValue: 250, recommended: true },
  // Fires as soon as a consumer disconnects, even for a restart
  { alertType: "replication_slot_stalled", thresholdValue: 1, recommended: false },
  { alertType: "connection_spike", thresholdValue: 50, recommended: false },
  // Needs the number of CPU cores
  { alertType: "cpu_pressure", thresholdValue: 100, recommended: false },
  // Needs the address of PgBouncer
  { alertType: "pool_exhaustion", thresholdValue: 1, recommended: false },
];

const ALERT_TYPE_NAMES: Record<AlertType, string> = {
  idle_in_transaction: "Idle in Transaction",
  connection_hog: "Connection Hog",
  blocking_chain: "Blocking Chain",
  connection_exhaustion: "Connection Exhaustion",
  connection_spike: "Connection Spike",
  replication_lag: "Replication Lag",
  monitoring_failure: "Monitoring Failure",
  pool_exhaustion: "Pool Exhaustion",
  wal_retention_risk: "WAL Retention",
  replication_slot_stalled: "Stalled Replication Slot",
  invalid_indexes: "Invalid Indexes",
  lock_queue_storm: "Lock Queue",
  checkpoint_sync_stall: "Checkpoint Stall",
  cpu_pressure: "CPU Pressure",
  plan_regression: "Plan Regression",
};

export function formatAlertType(type: string): string {
  return ALERT_TYPE_NAMES[type as AlertType] ?? type;
}


/**
 * A database's channels. They are stored on each rule, and older versions saved them one
 * rule at a time, so rules can differ: `differ` says so and `channels` combines them.
 */
export function databaseChannels(rules: Array<{ channels: unknown; updatedAt: Date }>): { channels: ChannelsConfig; differ: boolean } {
  const all = [...rules]
    .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
    .map((r) => (r.channels ?? {}) as ChannelsConfig);
  const channels: ChannelsConfig = Object.assign({}, ...all); // the latest saved wins
  const asText = (c: ChannelsConfig) => JSON.stringify(Object.keys(c).sort().map((k) => [k, c[k as keyof ChannelsConfig]]));
  return { channels, differ: all.some((c) => asText(c) !== asText(channels)) };
}

type Executor = Pick<typeof db, "select">;

export function loadRules(monitoredDbId: string, executor: Executor = db) {
  return executor
    .select()
    .from(alertRules)
    .where(eq(alertRules.monitoredDbId, monitoredDbId))
    .orderBy(asc(alertRules.createdAt), asc(alertRules.id));
}

/**
 * Turns on the recommended alerts that have no rule yet. Existing rules are left alone,
 * so an alert that someone turned off stays off.
 */
export async function createRecommendedRules(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  monitoredDbId: string
): Promise<void> {
  // Two requests at once must not both see the same rule as missing
  await tx
    .select({ id: monitoredDatabases.id })
    .from(monitoredDatabases)
    .where(eq(monitoredDatabases.id, monitoredDbId))
    .for("update");

  const rules = await loadRules(monitoredDbId, tx);
  const missing = ALERT_DEFAULTS.filter(
    (d) => d.recommended && !rules.some((r) => r.alertType === d.alertType)
  );
  if (missing.length === 0) return;

  const { channels } = databaseChannels(rules);
  await tx.insert(alertRules).values(
    missing.map(({ alertType, thresholdValue }) => ({ monitoredDbId, alertType, thresholdValue, channels }))
  );
}
