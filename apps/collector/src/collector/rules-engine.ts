import type { FastifyBaseLogger } from "fastify";
import { alertRules, db, rootCauseHints, snapshots } from "@pgvitals/db";
import { and, desc, eq, gt, isNotNull } from "drizzle-orm";
import type { AlertType } from "../alerting/fingerprint.js";
import { config } from "../config.js";
import type {
  CollectionResult,
  SessionRow,
  BlockingPair,
  ServerUsageRow,
} from "./connection-collector.js";

/** A generated hint ready for insertion */
export interface GeneratedHint {
  ruleType: string;
  severity: "info" | "warning" | "critical";
  title: string;
  description: string;
  metadata: Record<string, unknown>;
  /** What the alert rule's threshold is compared with. Hints without it have no threshold. */
  value?: number;
}

// --- Thresholds ---
// When the dashboard shows a hint. An alert rule can have its own threshold.
const HINT_THRESHOLDS = {
  idle_in_transaction: 300, // seconds
  connection_hog: 70, // % of max_connections
  blocking_chain: 30, // seconds
  connection_exhaustion: 80, // % of max_connections
  connection_spike: 50, // % increase
  cpu_pressure: 100, // % of CPU cores
  lock_queue_storm: 2, // sessions blocked by one session
  replication_lag: 30, // seconds
  wal_retention_risk: 250, // MB
} satisfies Partial<Record<AlertType, number>>;
type Thresholds = Record<keyof typeof HINT_THRESHOLDS, number>;

const CONNECTION_EXHAUSTION_CRITICAL_PERCENT = 80;
const CPU_PRESSURE_CRITICAL_PERCENT = 200;
/** One snapshot is too short a moment to judge CPU by, so average several. */
const CPU_PRESSURE_SNAPSHOTS = 6;
/** A jump also needs this many more connections, and this share of the limit. From 10 to 17 is no news. */
const CONNECTION_SPIKE_MIN_MORE = 10;
const CONNECTION_SPIKE_MIN_LIMIT_PERCENT = 2;
const LOCK_STORM_WAITING = 3;
const LOCK_STORM_WAITING_CRITICAL = 10;

/**
 * Evaluates heuristic rules against a snapshot and writes any generated hints
 * to the root_cause_hints table.
 */
export async function evaluateRules(
  result: CollectionResult,
  log: FastifyBaseLogger
): Promise<GeneratedHint[]> {
  const hints: GeneratedHint[] = [];
  const thresholds = await loadThresholds(result.monitoredDbId);

  hints.push(...checkIdleInTransactionLong(result.sessions, thresholds.idle_in_transaction));
  hints.push(
    ...checkConnectionHog(
      result.serverUsage,
      result.aggregates.maxConnections,
      thresholds.connection_hog
    )
  );
  hints.push(
    ...checkBlockingChainLong(result.sessions, result.blockingPairs, thresholds.blocking_chain)
  );
  hints.push(...checkConnectionExhaustion(result, thresholds.connection_exhaustion));
  hints.push(...(await checkCpuPressure(result, thresholds.cpu_pressure)));

  // Connection spike needs the previous snapshot
  const spikeHints = await checkConnectionSpike(
    result.monitoredDbId,
    result.aggregates.connectionCount,
    result.aggregates.maxConnections,
    thresholds.connection_spike
  );
  hints.push(...spikeHints);

  // Check for high-frequency concurrent lock storms
  hints.push(...checkMicroQueryLockStorm(result.sessions));

  // Check for cascading lock queue storms and blocking root blockers
  hints.push(...checkLockQueueStorm(result.sessions, result.blockingPairs, thresholds.lock_queue_storm));

  if (hints.length > 0) {
    const rows = hints.map((h) => ({
      snapshotId: result.snapshotId,
      monitoredDbId: result.monitoredDbId,
      ruleType: h.ruleType,
      severity: h.severity,
      title: h.title,
      description: h.description,
      metadata: h.metadata,
    }));

    await db.insert(rootCauseHints).values(rows);

    log.info(
      { monitoredDbId: result.monitoredDbId, hintCount: hints.length },
      "Root cause hints generated"
    );
  }

  return hints;
}

/**
 * An enabled alert rule can ask to be alerted earlier than the dashboard would show a hint.
 * One with a higher threshold doesn't hide the hint; the alerting engine filters it.
 */
export async function loadThresholds(monitoredDbId: string): Promise<Thresholds> {
  const rules = await db
    .select({ type: alertRules.alertType, threshold: alertRules.thresholdValue })
    .from(alertRules)
    .where(and(eq(alertRules.monitoredDbId, monitoredDbId), eq(alertRules.enabled, true)));

  const thresholds: Thresholds = { ...HINT_THRESHOLDS };
  for (const { type, threshold } of rules) {
    if (type in thresholds) {
      const key = type as keyof Thresholds;
      thresholds[key] = Math.min(thresholds[key], threshold);
    }
  }
  return thresholds;
}

/**
 * Rule 1: idle_in_transaction_long
 * Sessions in 'idle in transaction' state for at least the threshold (300 seconds).
 */
function checkIdleInTransactionLong(sessions: SessionRow[], threshold: number): GeneratedHint[] {
  const hints: GeneratedHint[] = [];

  for (const s of sessions) {
    if (
      s.state === "idle in transaction" &&
      s.state_duration_seconds != null &&
      s.state_duration_seconds >= threshold
    ) {
      const appName = s.application_name || "Unknown application";
      hints.push({
        ruleType: "idle_in_transaction_long",
        severity: "warning",
        title: `Long idle-in-transaction session (PID ${s.pid})`,
        description: `${appName} opened a transaction and never committed/rolled back. Check for missing COMMIT/ROLLBACK or an exception path that skips cleanup. Duration: ${s.state_duration_seconds}s.`,
        metadata: {
          pid: s.pid,
          application_name: s.application_name,
          duration_seconds: s.state_duration_seconds,
          query_text: s.query_text,
        },
        value: s.state_duration_seconds,
      });
    }
  }

  return hints;
}

/**
 * Rule 2: connection_hog
 * Single application_name using at least the threshold (70%) of max_connections,
 * counted across every database on the server.
 */
function checkConnectionHog(
  serverUsage: ServerUsageRow[],
  maxConnections: number,
  threshold: number
): GeneratedHint[] {
  const hints: GeneratedHint[] = [];
  const appCounts = new Map<string, number>();

  for (const u of serverUsage) {
    const app = u.application_name || "unknown";
    appCounts.set(app, (appCounts.get(app) ?? 0) + u.connections);
  }

  for (const [app, count] of appCounts) {
    const percent = (count / maxConnections) * 100;
    if (percent >= threshold) {
      hints.push({
        ruleType: "connection_hog",
        severity: "warning",
        title: `Connection hog: ${app}`,
        description: `${app} is consuming most of your connection budget (${count}/${maxConnections}). Check pool size configuration.`,
        metadata: {
          application_name: app,
          connection_count: count,
          max_connections: maxConnections,
          percent: Math.round(percent),
        },
        value: percent,
      });
    }
  }

  return hints;
}

/**
 * Rule 3: blocking_chain_long
 * Blocking chains where the blocked session has been waiting at least the threshold (30 seconds).
 */
function checkBlockingChainLong(
  sessions: SessionRow[],
  blockingPairs: BlockingPair[],
  threshold: number
): GeneratedHint[] {
  const hints: GeneratedHint[] = [];

  if (blockingPairs.length === 0) return hints;

  // Build a lookup by PID
  const sessionByPid = new Map<number, SessionRow>();
  for (const s of sessions) {
    sessionByPid.set(s.pid, s);
  }

  for (const pair of blockingPairs) {
    const blockedSession = sessionByPid.get(pair.blocked_pid);
    if (!blockedSession) continue;

    const duration = blockedSession.state_duration_seconds ?? 0;
    if (duration >= threshold) {
      const queryPreview =
        blockedSession.query_text?.substring(0, 100) ?? "unknown query";
      hints.push({
        ruleType: "blocking_chain_long",
        severity: "critical",
        title: `Long blocking chain (PID ${pair.blocked_pid} blocked by ${pair.blocking_pid})`,
        description: `Query "${queryPreview}" has been blocked by PID ${pair.blocking_pid} for ${duration}s. Consider whether the blocking transaction can be shortened or run at a lower isolation level.`,
        metadata: {
          blocked_pid: pair.blocked_pid,
          blocking_pid: pair.blocking_pid,
          duration_seconds: duration,
          blocked_query: blockedSession.query_text,
        },
        value: duration,
      });
    }
  }

  return hints;
}

/**
 * Rule 4: connection_exhaustion
 * Connections to the whole server reach the threshold (80%) of max_connections.
 */
function checkConnectionExhaustion(
  { aggregates, serverUsage, databaseName }: CollectionResult,
  threshold: number
): GeneratedHint[] {
  const { serverConnectionCount: used, maxConnections } = aggregates;
  const percent = (used / maxConnections) * 100;
  if (percent < threshold) return [];

  const poolerApps = ["pgbouncer", "pgpool", "odyssey", "supavisor"];
  const hasPooler = serverUsage.some((u) =>
    poolerApps.some((p) => u.application_name?.toLowerCase().includes(p))
  );
  const poolerNote = hasPooler
    ? ""
    : " No connection pooler was detected. Consider adding one.";

  const perDatabase = new Map<string, number>();
  for (const u of serverUsage) {
    perDatabase.set(u.datname, (perDatabase.get(u.datname) ?? 0) + u.connections);
  }
  const byDatabase = [...perDatabase]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, count]) => `${name}: ${count}`)
    .join(", ");
  const otherDatabases = used - (perDatabase.get(databaseName) ?? 0);
  const sharedNote = otherDatabases > 0
    ? ` The limit covers every database on the server (${byDatabase}).`
    : "";

  return [
    {
      ruleType: "connection_exhaustion",
      severity: percent >= CONNECTION_EXHAUSTION_CRITICAL_PERCENT ? "critical" : "warning",
      title: "Connection limit approaching",
      description: `You're nearing your connection limit (${used}/${maxConnections}, ${Math.round(percent)}%).${sharedNote}${poolerNote}`,
      metadata: {
        connection_count: used,
        max_connections: maxConnections,
        percent: Math.round(percent),
        by_database: byDatabase,
        pooler_detected: hasPooler,
      },
      value: percent,
    },
  ];
}

/**
 * Rule 5: connection_spike
 * Sudden spike in connection count — at least the threshold (50%) more than the previous snapshot,
 * and enough of them to matter for this server.
 */
async function checkConnectionSpike(
  monitoredDbId: string,
  currentCount: number,
  maxConnections: number,
  threshold: number
): Promise<GeneratedHint[]> {
  const hints: GeneratedHint[] = [];

  // We need at least 2 snapshots to compare. The query returns newest first.
  // Since the current snapshot was just inserted, let's get the one before it.
  const allRecent = await db
    .select({ id: snapshots.id, connectionCount: snapshots.connectionCount })
    .from(snapshots)
    .where(eq(snapshots.monitoredDbId, monitoredDbId))
    .orderBy(desc(snapshots.timestamp))
    .limit(2);

  if (allRecent.length < 2) return hints;

  // allRecent[0] is the current snapshot, allRecent[1] is the previous
  const previousCount = allRecent[1].connectionCount;

  if (previousCount <= 0) return hints;

  const increasePercent = ((currentCount - previousCount) / previousCount) * 100;

  if (increasePercent >= threshold && isManyMore(currentCount - previousCount, maxConnections)) {
    const pctDisplay = Math.round(increasePercent);
    hints.push({
      ruleType: "connection_spike",
      severity: "warning",
      title: `Connection spike detected (+${pctDisplay}%)`,
      description: `Connection count jumped from ${previousCount} to ${currentCount} (+${pctDisplay}%) in the last polling interval. This could indicate a deployment, traffic burst, or connection leak.`,
      metadata: {
        previous_count: previousCount,
        current_count: currentCount,
        increase_percent: pctDisplay,
      },
      value: increasePercent,
    });
  }

  return hints;
}

export const isManyMore = (more: number, maxConnections: number) =>
  more >= Math.max(CONNECTION_SPIKE_MIN_MORE, (maxConnections * CONNECTION_SPIKE_MIN_LIMIT_PERCENT) / 100);

/**
 * Rule 6: micro_query_lock_storm
 * Several sessions run the same write and wait for a lock. Running it at the same time is normal.
 */
export function checkMicroQueryLockStorm(sessions: SessionRow[]): GeneratedHint[] {
  const hints: GeneratedHint[] = [];
  const writeLockSessions = sessions.filter(
    (s) =>
      s.state === "active" &&
      s.query_text &&
      /^\s*(UPDATE|DELETE|INSERT|SELECT\s+[\s\S]*\s+FOR\s+(UPDATE|SHARE|KEY\s+SHARE|NO\s+KEY\s+UPDATE)|LOCK)/i.test(
        s.query_text
      )
  );

  if (writeLockSessions.length < 3) return hints;

  // Group by query pattern snippet
  const queryGroups = new Map<string, SessionRow[]>();
  for (const s of writeLockSessions) {
    const key = (s.query_text || "").slice(0, 60).trim();
    if (!queryGroups.has(key)) queryGroups.set(key, []);
    queryGroups.get(key)!.push(s);
  }

  for (const [querySnippet, sessList] of queryGroups) {
    const lockWaiting = sessList.filter((s) => s.wait_event_type === "Lock").length;
    if (lockWaiting >= LOCK_STORM_WAITING) {
      const apps = Array.from(
        new Set(sessList.map((s) => s.application_name || "a service without a name"))
      ).join(", ");

      hints.push({
        ruleType: "micro_query_lock_storm",
        severity: lockWaiting >= LOCK_STORM_WAITING_CRITICAL ? "critical" : "warning",
        title: `${lockWaiting} sessions wait to write to the same rows`,
        description: `${sessList.length} sessions of ${apps} run "${querySnippet}…" at the same time, and ${lockWaiting} of them wait for a lock. They change the same rows, so each has to wait for the one before it. Write in batches, or let fewer workers run this statement at once.`,
        metadata: {
          concurrent_sessions: sessList.length,
          lock_waiting_sessions: lockWaiting,
          applications: apps,
          query_snippet: querySnippet,
          pids: sessList.map((s) => s.pid),
        },
      });
    }
  }

  return hints;
}

/**
 * Rule 7: lock_queue_storm
 * Detects cascading multi-session lock queues and DDL lock acquisitions blocking OLTP sessions.
 */
function checkLockQueueStorm(
  sessions: SessionRow[],
  blockingPairs: BlockingPair[],
  threshold: number
): GeneratedHint[] {
  const hints: GeneratedHint[] = [];

  const blockerCounts = new Map<number, number>();
  for (const pair of blockingPairs) {
    blockerCounts.set(pair.blocking_pid, (blockerCounts.get(pair.blocking_pid) ?? 0) + 1);
  }

  const sessionByPid = new Map<number, SessionRow>();
  for (const s of sessions) {
    sessionByPid.set(s.pid, s);
  }

  for (const [rootPid, blockedCount] of blockerCounts) {
    if (blockedCount >= threshold) {
      const rootSession = sessionByPid.get(rootPid);
      const queryPreview = rootSession?.query_text?.substring(0, 100) ?? "idle / inactive";
      const isDdl = rootSession?.query_text
        ? /^\s*(ALTER\s+TABLE|CREATE\s+INDEX|DROP\s+TABLE|TRUNCATE|LOCK\s+TABLE)/i.test(rootSession.query_text)
        : false;

      hints.push({
        ruleType: "lock_queue_storm",
        severity: "critical",
        title: `Lock queue storm: PID ${rootPid} is blocking ${blockedCount} sessions`,
        description: isDdl
          ? `DDL statement in PID ${rootPid} ("${queryPreview}") is holding an exclusive table lock and blocking ${blockedCount} incoming queries. This can quickly exhaust your connection pool. Terminate via: SELECT pg_terminate_backend(${rootPid});`
          : `Session PID ${rootPid} ("${queryPreview}") is the root blocker for a cascade of ${blockedCount} waiting sessions. Terminate via: SELECT pg_terminate_backend(${rootPid});`,
        metadata: {
          root_pid: rootPid,
          blocked_count: blockedCount,
          root_query: rootSession?.query_text,
          is_ddl: isDdl,
          suggested_remediation: `SELECT pg_terminate_backend(${rootPid});`,
        },
        value: blockedCount,
      });
    }
  }

  return hints;
}


/**
 * Rule 8: cpu_pressure
 * PostgreSQL doesn't report CPU usage. Active sessions that aren't waiting for anything
 * are using CPU or queuing for it, so compare their average number with the CPU cores.
 */
async function checkCpuPressure(
  result: CollectionResult,
  threshold: number
): Promise<GeneratedHint[]> {
  const { cpuCores: cores, monitoredDbId } = result;
  if (!cores) return [];

  // A gap in collection must not mix in old snapshots
  const windowMs = Math.max(5 * 60_000, config.pollingIntervalMs * CPU_PRESSURE_SNAPSHOTS * 2);
  const recent = await db
    .select({ onCpu: snapshots.onCpuCount })
    .from(snapshots)
    .where(
      and(
        eq(snapshots.monitoredDbId, monitoredDbId),
        isNotNull(snapshots.onCpuCount),
        gt(snapshots.timestamp, new Date(Date.now() - windowMs))
      )
    )
    .orderBy(desc(snapshots.timestamp))
    .limit(CPU_PRESSURE_SNAPSHOTS);
  if (recent.length < CPU_PRESSURE_SNAPSHOTS) return [];

  const average = recent.reduce((sum, r) => sum + (r.onCpu ?? 0), 0) / recent.length;
  const percent = (average / cores) * 100;
  if (percent < threshold) return [];

  // What is running right now in this database; others are only counted
  const queries = new Map<string, { count: number; app: string }>();
  for (const s of result.sessions) {
    if (s.state !== "active" || s.wait_event_type || !s.query_text) continue;
    const key = s.query_text.slice(0, 200).trim();
    const entry = queries.get(key) ?? { count: 0, app: s.application_name || "a service without a name" };
    entry.count++;
    queries.set(key, entry);
  }
  const top = [...queries].sort((a, b) => b[1].count - a[1].count).slice(0, 3);
  const topNote = top.length
    ? ` Most common right now: "${top[0][0].slice(0, 100)}" (${top[0][1].count}x, ${top[0][1].app}).`
    : " None of it comes from this database right now, so check the others on the server.";

  return [
    {
      ruleType: "cpu_pressure",
      severity: percent >= CPU_PRESSURE_CRITICAL_PERCENT ? "critical" : "warning",
      title: `CPU pressure: about ${average.toFixed(1)} running queries for ${cores} cores`,
      description: `Over the last ${recent.length} checks, about ${average.toFixed(1)} queries at a time were using or waiting for ${cores} CPU cores (${Math.round(percent)}%).${topNote} This is an estimate; confirm it with your hosting provider's CPU graph.`,
      metadata: {
        average_on_cpu: Number(average.toFixed(1)),
        cpu_cores: cores,
        percent: Math.round(percent),
        top_queries: top.map(([query, { count, app }]) => `${count}x ${app}: ${query}`).join("\n"),
      },
      value: percent,
    },
  ];
}
