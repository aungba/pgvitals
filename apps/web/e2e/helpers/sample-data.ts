import { OPEN } from "./incident-data";

/* A database with a real-looking problem: a transaction left open blocks others.
   It started 20 minutes ago. Between 10 and 9 hours ago nothing was checked. */

const MINUTE = 60_000;
const GAP_MINUTES = { from: 600, to: 540 };
const PROBLEM_MINUTES = 20;

const session = (pid: number, more: object = {}) => ({
  pid, usename: "app", applicationName: "web-bff", clientAddr: "10.0.0.8", state: "idle", stateDurationSeconds: 12,
  queryText: "SELECT * FROM orders WHERE id = $1", queryStart: new Date().toISOString(), waitEventType: null, waitEvent: null, blockingPid: null, ...more,
});
const waiting = { state: "active", waitEventType: "Lock", waitEvent: "transactionid", queryText: "UPDATE orders SET status = $1 WHERE id = $2" };
const SESSIONS = [
  session(4101, { applicationName: "checkout-api", state: "idle in transaction", stateDurationSeconds: 372, queryText: "UPDATE orders SET paid = true WHERE id = $1" }),
  session(4102, { ...waiting, stateDurationSeconds: 300, blockingPid: 4101 }),
  session(4103, { ...waiting, stateDurationSeconds: 200, blockingPid: 4102 }),
  session(4104, { applicationName: "report-job", state: "idle in transaction", stateDurationSeconds: 95 }),
  ...Array.from({ length: 8 }, (_, i) => session(4110 + i)),
];
const problem = (id: string, type: string, severity: string, details: object) => ({
  id, type, severity, title: type, description: type, details, since: new Date(Date.now() - PROBLEM_MINUTES * MINUTE).toISOString(), incidentId: OPEN,
});
const problems = () => [
  problem("p1", "blocking_chain", "critical", { blocked_pid: 4102, blocking_pid: 4101, duration_seconds: 300 }),
  problem("p2", "blocking_chain", "critical", { blocked_pid: 4103, blocking_pid: 4102, duration_seconds: 200 }),
  problem("p3", "idle_in_transaction", "warning", { pid: 4104, application_name: "report-job", duration_seconds: 95, query_text: "SELECT 1" }),
];

const snapshot = (dbId: string, at: number) => ({
  id: at > Date.now() - PROBLEM_MINUTES * MINUTE ? "with-problem" : "calm", databaseId: dbId, connectionCount: 12, activeCount: 2,
  idleCount: 8, idleInTxnCount: 2, idleInTxnAbortedCount: 0, maxConnections: 100, timestamp: new Date(at).toISOString(),
  serverConnectionCount: 42, peakConnectionCount: 45,
});

export function overviewAt(dbId: string, at: string | null) {
  const moment = at ? Date.parse(at) : Date.now();
  const minutesAgo = (Date.now() - moment) / MINUTE;
  const database = { id: dbId, name: "production-primary" };
  if (minutesAgo < GAP_MINUTES.from && minutesAgo > GAP_MINUTES.to) {
    return { database, snapshot: null, utilization: null, health: null, rollbacks: null, firstCheckAt: "2026-01-01T00:00:00.000Z", stale: false, problems: [] };
  }
  return {
    database,
    snapshot: snapshot(dbId, moment),
    utilization: { percent: 42, connectionCount: 42, maxConnections: 100 },
    health: {
      cacheHitRatio: 99.4, dbSizeBytes: 10 * 1024 ** 3, tempFileBytes: 0, numBackends: 42, xactCommit: 154200, xactRollback: 12,
      deadlocksCount: 900, capturedAt: new Date(moment).toISOString(),
    },
    rollbacks: null,
    firstCheckAt: "2026-01-01T00:00:00.000Z",
    stale: false,
    problems: minutesAgo < PROBLEM_MINUTES ? problems() : [],
  };
}

export const sessionsOf = (snapshotId: string | null) => ({
  snapshotId, snapshotTimestamp: null, sessions: snapshotId === "with-problem" ? SESSIONS : SESSIONS.slice(4),
});

const between = (params: URLSearchParams) => {
  const to = Date.parse(params.get("to") ?? "") || Date.now();
  return { from: Date.parse(params.get("from") ?? "") || to - 24 * 60 * MINUTE, to };
};

export function snapshotsBetween(dbId: string, params: URLSearchParams) {
  const { from, to } = between(params);
  const step = (to - from) / 288;
  return Array.from({ length: 288 }, (_, i) => to - i * step)
    .filter((at) => (Date.now() - at) / MINUTE > GAP_MINUTES.from || (Date.now() - at) / MINUTE < GAP_MINUTES.to)
    .map((at, i) => ({ ...snapshot(dbId, at), id: `s${i}` }));
}

export function trendsBetween(params: URLSearchParams) {
  const { from, to } = between(params);
  return {
    points: Array.from({ length: 60 }, (_, i) => ({
      at: new Date(from + ((i + 1) / 60) * (to - from)).toISOString(), cacheHitRatio: 99.4, commitsPerSecond: 120 + (i % 7),
      dbSizeBytes: 10 * 1024 ** 3 + i * 1024 ** 2, replicaLagSeconds: null,
    })),
    totals: { deadlocks: 0, tempFileBytes: 0, sizeChangeBytes: 60 * 1024 ** 2 },
  };
}

/** Three open alerts, and 60 that are over: one every 2 hours. */
export function alertsBetween(params: URLSearchParams) {
  const { from, to } = between(params);
  const more = { monitoredDbId: "db", fingerprint: "f", lastNotifiedAt: null, feedback: null, feedbackAt: null };
  const open = problems().map((p) => ({
    ...more, id: p.id, alertType: p.type, severity: p.severity, rootCauseHint: null as string | null, details: p.details, incidentId: p.incidentId, firedAt: p.since, lastSeenAt: new Date().toISOString() as string | null, resolvedAt: null as string | null,
  }));
  const over = Array.from({ length: 60 }, (_, i) => {
    const firedAt = Date.now() - (i + 1) * 120 * MINUTE;
    return {
      ...more, id: `over-${i}`, alertType: "connection_spike", severity: "warning", rootCauseHint: "Connection count jumped by 88%.",
      details: { previous_count: 8, current_count: 15, increase_percent: 88 },
      firedAt: new Date(firedAt).toISOString(), lastSeenAt: new Date(firedAt + (i ? 4 : 0) * MINUTE).toISOString(), resolvedAt: new Date(firedAt + 6 * MINUTE).toISOString(),
    };
  });
  const status = params.get("status");
  const found = [...(status === "resolved" ? [] : open), ...(status === "active" ? [] : over)]
    .filter((a) => !params.has("from") || (Date.parse(a.firedAt) >= from && Date.parse(a.firedAt) <= to));
  const offset = Number(params.get("offset") ?? 0);
  return { alerts: found.slice(offset, offset + Number(params.get("limit") ?? 50)), total: found.length };
}

/** Lock Queue is on, CPU Pressure isn't, and Slack is set up. */
export const alertSettings = () => ({
  rules: [{
    id: "r1", monitoredDbId: "db", alertType: "lock_queue_storm", thresholdValue: 5, cooldownMinutes: 15, enabled: true, createdAt: new Date().toISOString(),
  }],
  defaults: [
    { alertType: "lock_queue_storm", thresholdValue: 5, recommended: true },
    { alertType: "connection_exhaustion", thresholdValue: 80, recommended: true },
    { alertType: "cpu_pressure", thresholdValue: 90, recommended: false },
  ],
  channels: { slack: { enabled: true, saved: ["webhookUrl"] } },
  channelsDiffer: false,
  access: "edit",
});

const minutesAgo = (n: number) => new Date(Date.now() - n * MINUTE).toISOString();

/** One deadlock, and a session waiting for a lock over three checks. */
export function insightsBetween(params: URLSearchParams) {
  const { from, to } = between(params);
  const row = { sampleQuery: null, databaseName: "app", userName: null, errorCount: 1, share: null as number | null };
  const insights = [
    { ...row, id: "e1", capturedAt: minutesAgo(120), severity: "error", errorType: "deadlock", errorMessage: "1 deadlock" },
    { ...row, id: "r1", capturedAt: minutesAgo(200), severity: "warning", errorType: "high_rollback_rate", errorMessage: "x", errorCount: 1800, share: 15.2 },
    ...[40, 35, 30].map((n) => ({
      ...row, id: `w${n}`, capturedAt: minutesAgo(n), severity: "warning", errorType: "lock_contention", errorMessage: "Waits for locks",
      errorCount: n === 35 ? 4 : 2, sampleQuery: "UPDATE orders SET status = $1", userName: "app",
    })),
  ].filter((i) => Date.parse(i.capturedAt) >= from && Date.parse(i.capturedAt) <= to);
  return { insights, complete: true };
}

export function eventHistory(params: URLSearchParams) {
  const { from, to } = between(params);
  const none = { deadlocks: 0, rollbacks: 0, conflicts: 0, tempFiles: 0, tempBytes: 0 };
  return {
    points: Array.from({ length: 24 }, (_, i) => ({
      at: new Date(from + ((i + 1) / 24) * (to - from)).toISOString(), counts: i === 5 ? null : { ...none, deadlocks: Number(i === 21), rollbacks: 3 },
      averaged: i === 8,
    })),
    totals: { ...none, deadlocks: 1, rollbacks: 69, tempFiles: 2, tempBytes: 3 * 1024 ** 2 },
    checkedAt: new Date().toISOString(),
  };
}

export function schemaEventsBetween(params: URLSearchParams) {
  const { from, to } = between(params);
  const day = 24 * 60;
  const events = [
    { id: "s1", eventType: "alter_column", objectName: "public.orders.total", detectedAt: minutesAgo(day), details: { from: "integer", to: "bigint" } },
    { id: "s2", eventType: "drop_index", objectName: "public.idx_orders_customer", detectedAt: minutesAgo(day), details: { definition: "CREATE INDEX idx_orders_customer ON public.orders USING btree (customer_id)" } },
    { id: "s3", eventType: "create_table", objectName: "public.refunds", detectedAt: minutesAgo(3 * day), details: null },
  ].filter((e) => Date.parse(e.detectedAt) >= from && Date.parse(e.detectedAt) <= to);
  return { events, total: events.length, checkedAt: minutesAgo(day) };
}

export function summary(dbId: string, otherId: string) {
  const row = { updatedAt: new Date().toISOString(), stale: false, history: Array.from({ length: 48 }, (_, i) => 30 + (i % 9)), cacheHitRatio: 99.4, dbSizeBytes: 10 * 1024 ** 3, replicaLagSeconds: null, since: null };
  return {
    databases: [
      { ...row, id: otherId, name: "staging-replica", environment: "staging", connections: { used: 9, max: 100, percent: 9 }, problems: [] },
      { ...row, id: dbId, name: "production-primary", environment: "production", connections: { used: 42, max: 100, percent: 42 }, problems: problems() },
    ],
  };
}

/** Two queries. The first one is ten times slower than in the period before. */
export function queriesBetween(dbId: string, params: URLSearchParams) {
  const { from, to } = between(params);
  const minutes = (to - from) / MINUTE;
  const row = { monitoredDbId: dbId, capturedAt: new Date(to).toISOString(), maxTimeMs: null, minTimeMs: null, tempBlksWritten: 0, meanTimeTrend: null };
  const change = { previousCallsPerMin: 10, comparedWith: "period" };
  return {
    queries: [
      {
        ...row, id: "q-1", queryid: 123456789, queryText: "SELECT * FROM orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 20",
        calls: 15400, totalTimeMs: 462000, meanTimeMs: 30, rowsReturned: 308000, rowsPerCall: 20, sharedBlksHit: 95000, sharedBlksRead: 4500,
        pctOfTotalTime: 38.5, trend: [3, 3, 3, 3, null, 3, 28, 30, 31, 30],
        change: { ...change, status: "slower", previousMeanTimeMs: 3, meanTimePct: 900, extraMsPerMin: 290 },
      },
      {
        ...row, id: "q-2", queryid: 987654321, queryText: "SELECT id, email, status FROM users WHERE status = 'active' AND last_login < $1",
        calls: 4200, totalTimeMs: 50400, meanTimeMs: 12, rowsReturned: 42000, rowsPerCall: 10, sharedBlksHit: 40000, sharedBlksRead: 1200,
        pctOfTotalTime: 18.2, trend: Array(10).fill(12),
        change: { ...change, status: null, previousMeanTimeMs: 12, meanTimePct: 0, extraMsPerMin: 0 },
      },
    ],
    latestCapturedAt: null,
    window: { from: new Date(from).toISOString(), to: new Date(to).toISOString(), coveredMinutes: minutes, totalCalls: 19600, totalTimeMs: 512400 },
    comparison: { from: new Date(from - (to - from)).toISOString(), to: new Date(from).toISOString(), coveredMinutes: minutes },
  };
}
