import type { FastifyBaseLogger } from "fastify";
import {
  alerts, autovacuumStarvationEvents, db, dbErrorStats, dbHealthSnapshots, explainCaptures, incidents, indexRecommendations, logInsights,
  monitoredDatabases, organizations, poolerSnapshots, queryPlanSnapshots, queryStats, querySuggestions, replicationSlotSnapshots,
  replicationSnapshots, rootCauseHints, schemaEvents, schemaSnapshots, sessionsSnapshot, snapshots, tableBloatStats, tableSizeHistory,
} from "@pgvitals/db";
import { and, eq, inArray, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { computeEffectivePlan } from "../middleware/auth.js";
import { getLimits } from "../middleware/plan-limits.js";

/* ===================================================================
   Data Retention — deletes data older than the organization's plan keeps:
   1 day on Free, 30 days on Pro and during the trial, 90 days on Team
   =================================================================== */

const DAY_MS = 24 * 60 * 60_000;

interface Purged {
  table: PgTable;
  time: PgColumn;
  dbId: PgColumn;
  /** Which old rows may go. The others stay whatever their age. */
  only?: SQL;
}

const PURGED: Record<string, Purged> = {
  sessions: { table: sessionsSnapshot, time: sessionsSnapshot.timestamp, dbId: sessionsSnapshot.monitoredDbId },
  snapshots: { table: snapshots, time: snapshots.timestamp, dbId: snapshots.monitoredDbId },
  hints: { table: rootCauseHints, time: rootCauseHints.detectedAt, dbId: rootCauseHints.monitoredDbId },
  // An open alert stays until it is resolved
  alerts: { table: alerts, time: alerts.firedAt, dbId: alerts.monitoredDbId, only: isNotNull(alerts.resolvedAt) },
  // Its notes go with it
  incidents: { table: incidents, time: incidents.startedAt, dbId: incidents.monitoredDbId, only: isNotNull(incidents.endedAt) },
  queryStats: { table: queryStats, time: queryStats.capturedAt, dbId: queryStats.monitoredDbId },
  explains: { table: explainCaptures, time: explainCaptures.capturedAt, dbId: explainCaptures.monitoredDbId },
  indexRecommendations: {
    table: indexRecommendations, time: indexRecommendations.detectedAt, dbId: indexRecommendations.monitoredDbId,
    only: eq(indexRecommendations.dismissed, true),
  },
  tableBloat: { table: tableBloatStats, time: tableBloatStats.capturedAt, dbId: tableBloatStats.monitoredDbId },
  health: { table: dbHealthSnapshots, time: dbHealthSnapshots.capturedAt, dbId: dbHealthSnapshots.monitoredDbId },
  suggestions: {
    table: querySuggestions, time: querySuggestions.detectedAt, dbId: querySuggestions.monitoredDbId,
    only: eq(querySuggestions.dismissed, true),
  },
  tableSizes: { table: tableSizeHistory, time: tableSizeHistory.capturedAt, dbId: tableSizeHistory.monitoredDbId },
  replication: { table: replicationSnapshots, time: replicationSnapshots.capturedAt, dbId: replicationSnapshots.monitoredDbId },
  slots: { table: replicationSlotSnapshots, time: replicationSlotSnapshots.capturedAt, dbId: replicationSlotSnapshots.monitoredDbId },
  logInsights: { table: logInsights, time: logInsights.capturedAt, dbId: logInsights.monitoredDbId },
  errorStats: { table: dbErrorStats, time: dbErrorStats.capturedAt, dbId: dbErrorStats.monitoredDbId },
  plans: { table: queryPlanSnapshots, time: queryPlanSnapshots.capturedAt, dbId: queryPlanSnapshots.monitoredDbId },
  pooler: { table: poolerSnapshots, time: poolerSnapshots.capturedAt, dbId: poolerSnapshots.monitoredDbId },
  schemaEvents: { table: schemaEvents, time: schemaEvents.detectedAt, dbId: schemaEvents.monitoredDbId },
  // The next check compares with the newest, which is old when nothing has changed
  schemaSnapshots: {
    table: schemaSnapshots, time: schemaSnapshots.capturedAt, dbId: schemaSnapshots.monitoredDbId,
    only: sql`${schemaSnapshots.capturedAt} < (SELECT max(newest.captured_at) FROM schema_snapshots newest WHERE newest.monitored_db_id = ${schemaSnapshots.monitoredDbId})`,
  },
  starvation: {
    table: autovacuumStarvationEvents, time: autovacuumStarvationEvents.capturedAt, dbId: autovacuumStarvationEvents.monitoredDbId,
  },
};

/** The databases by how many days of data their plan keeps. */
async function databasesByRetention(): Promise<Map<number, string[]>> {
  const rows = await db
    .select({ id: monitoredDatabases.id, planTier: organizations.planTier, trialEndsAt: organizations.trialEndsAt })
    .from(monitoredDatabases)
    .innerJoin(organizations, eq(monitoredDatabases.orgId, organizations.id));
  const groups = new Map<number, string[]>();
  for (const { id, ...org } of rows) {
    const { retentionDays } = getLimits(org.planTier, computeEffectivePlan(org).isTrialActive);
    groups.set(retentionDays, [...(groups.get(retentionDays) ?? []), id]);
  }
  return groups;
}

/**
 * Deletes what is older than each plan keeps. Runs on startup and once a day.
 * Throws, and deletes nothing, when the plans can't be read.
 */
export async function purgeOldData(log: FastifyBaseLogger): Promise<void> {
  const groups = await databasesByRetention();
  const now = Date.now();
  const deleted: Record<string, number> = {};
  for (const [name, { table, time, dbId, only }] of Object.entries(PURGED)) {
    deleted[name] = 0;
    for (const [days, ids] of groups) {
      try {
        const result = await db.delete(table).where(and(lt(time, new Date(now - days * DAY_MS)), inArray(dbId, ids), only));
        deleted[name] += result.count;
      } catch (err) {
        log.warn({ err, table: name }, "Retention purge failed for a table");
      }
    }
  }
  log.info({ deleted }, "Data retention purge complete");
}
