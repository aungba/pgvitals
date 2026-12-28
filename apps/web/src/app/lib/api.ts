/* ===================================================================
   PG Vitals — API Client
   Type-safe fetch wrapper for the collector API
   =================================================================== */

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

/* ---------- Types ---------- */

export interface Database {
  id: string;
  name: string;
  connectionString: string;
  environment: "production" | "staging" | "development";
  isActive: boolean;
  cpuCores?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface Snapshot {
  id: string;
  databaseId: string;
  connectionCount: number;
  activeCount: number;
  idleCount: number;
  idleInTxnCount: number;
  idleInTxnAbortedCount: number;
  maxConnections: number;
  timestamp: string;
  /** Connections to every database on the server. */
  serverConnectionCount: number;
  /** The highest of those, when the snapshot stands for several. */
  peakConnectionCount: number;
}

export interface UtilizationData {
  percent: number;
  /** Connections to the whole server, which is what max_connections limits */
  connectionCount: number;
  maxConnections: number;
}

export interface HealthOverview {
  cacheHitRatio: number | null;
  dbSizeBytes: number | null;
  tempFileBytes: number | null;
  numBackends: number | null;
  xactCommit: number | null;
  xactRollback: number | null;
  deadlocksCount: number | null;
  capturedAt: string;
}

export interface OverviewResponse {
  database: { id: string; name: string };
  snapshot: Snapshot | null;
  utilization: UtilizationData | null;
  health: HealthOverview | null;
  /** A high share of rolled back transactions in the hour before. Null when it is normal. */
  rollbacks: { percent: number; count: number } | null;
  /** The oldest check that is kept. */
  firstCheckAt: string | null;
  /** Collection has stopped, so these are the last known numbers. */
  stale: boolean;
  problems: Problem[];
}

/** Something that was wrong at a moment: an open alert, or a hint without one. */
export interface Problem {
  id: string;
  type: string;
  severity: "warning" | "critical";
  title: string | null;
  description: string | null;
  details: Record<string, unknown>;
  since: string | null;
  /** Null while it is too new for an incident. */
  incidentId?: string | null;
}

export interface DatabaseSummary {
  id: string;
  name: string;
  environment: Database["environment"];
  /** Null until the first check. */
  updatedAt: string | null;
  stale: boolean;
  connections: { used: number; max: number; percent: number } | null;
  /** The highest use in each step of the last day, in percent. */
  history: (number | null)[];
  /** The first check, when it was less than a day ago. `history` starts there. */
  since: string | null;
  cacheHitRatio: number | null;
  dbSizeBytes: number | null;
  replicaLagSeconds: number | null;
  problems: Problem[];
}

export interface Trends {
  points: {
    at: string;
    cacheHitRatio: number | null;
    commitsPerSecond: number | null;
    dbSizeBytes: number | null;
    replicaLagSeconds: number | null;
  }[];
  totals: { deadlocks: number | null; tempFileBytes: number | null; sizeChangeBytes: number | null };
}

export interface Session {
  pid: number;
  usename: string;
  applicationName: string;
  clientAddr: string;
  state: string;
  stateDurationSeconds: number;
  queryText: string;
  queryStart: string | null;
  waitEventType: string | null;
  waitEvent: string | null;
  blockingPid: number | null;
}

export interface SnapshotsResponse {
  snapshots: Snapshot[];
}

/** One problem that the checks saw, from the first to the last time. */
export interface Hint {
  /** Changes while the problem goes on. `problem` doesn't, also when it comes back. */
  id: string;
  problem: string;
  type: string;
  ruleType: string;
  severity: "info" | "warning" | "critical";
  title: string;
  description: string;
  details: Record<string, unknown>;
  firstSeen: string;
  lastSeen: string;
  /** How many checks saw it. */
  checks: number;
  ongoing: boolean;
}

export interface CreateDatabasePayload {
  name: string;
  connectionString: string;
  environment: "production" | "staging" | "development";
}

/* ---------- Fetch helper ---------- */

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
import { getGlobalToken } from "./tokenStore";

async function request<T>(
  path: string,
  options?: RequestInit & { token?: string },
): Promise<T> {
  const url = `${API_URL}${path}`;
  const headers: Record<string, string> = {
    ...options?.headers as Record<string, string>,
  };
  if (options?.body) {
    headers["Content-Type"] = "application/json";
  }

  // Use provided token, or auto-fetch from global Clerk token getter
  let token = options?.token;
  if (!token) {
    try {
      token = (await getGlobalToken()) ?? undefined;
    } catch {
      // Clerk not available — continue without token (dev mode)
    }
  }

  // If no token yet and Clerk is configured, wait for it to load.
  // window.Clerk becomes available once the Clerk JS bundle loads,
  // which may be after the first React render cycle.
  const isE2E = (typeof window !== "undefined" && (navigator.webdriver || (window as any).__E2E__)) ||
    process.env.NEXT_PUBLIC_E2E === "true" || process.env.PLAYWRIGHT_TEST === "true";
  const clerkConfigured = !isE2E && (
    (typeof window !== "undefined" && !!(window as any).__clerk_publishable_key) ||
    !!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
  );

  if (!token && clerkConfigured) {
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise((r) => setTimeout(r, 300));
      try {
        token = (await getGlobalToken()) ?? undefined;
      } catch {
        // ignore
      }
      if (token) break;
    }
  }

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  const res = await fetch(url, {
    ...options,
    headers,
  });

  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      message = body.error || body.message || message;
    } catch {
      // ignore parse errors
    }
    throw new ApiError(res.status, message);
  }

  return res.json() as Promise<T>;
}

/* ---------- API functions ---------- */

export async function getDatabases(token?: string): Promise<Database[]> {
  const data = await request<{ databases: Database[] }>("/api/databases", { token });
  return data.databases;
}

export async function getDatabase(id: string, token?: string): Promise<Database> {
  const data = await request<{ database: Database }>(`/api/databases/${id}`, { token });
  return data.database;
}

export async function createDatabase(
  payload: CreateDatabasePayload,
  token?: string,
): Promise<Database> {
  const data = await request<{ database: Database }>("/api/databases", {
    method: "POST",
    body: JSON.stringify(payload),
    token,
  });
  return data.database;
}

/** What a connection test found. */
export interface ConnectionDetails {
  version: string;
  maxConnections: number;
  databaseName: string;
  /** The user in the address, as SQL needs it. */
  user: string;
  /** What works with this user and server. Null when that couldn't be checked. */
  access: {
    canSeeSessions: boolean;
    queryStats: boolean;
    queryStatsError: string | null;
    hypopg: boolean;
  } | null;
}

export async function validateConnection(connectionString: string): Promise<ConnectionDetails> {
  const data = await request<{ details: ConnectionDetails }>("/api/databases/validate", {
    method: "POST",
    body: JSON.stringify({ connectionString }),
  });
  return data.details;
}

export async function setCpuCores(id: string, cpuCores: number | null, token?: string): Promise<void> {
  await request(`/api/databases/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ cpuCores }),
    token,
  });
}

export async function deleteDatabase(id: string, token?: string): Promise<void> {
  await request<{ success: boolean }>(`/api/databases/${id}`, {
    method: "DELETE",
    token,
  });
}

/** The state now, or at a past moment (ISO date). */
export async function getOverview(id: string, at?: string): Promise<OverviewResponse> {
  return request<OverviewResponse>(`/api/databases/${id}/overview?${new URLSearchParams(at ? { at } : {})}`);
}

export async function getSummary(): Promise<DatabaseSummary[]> {
  return (await request<{ databases: DatabaseSummary[] }>("/api/databases/summary")).databases;
}

export async function getTrends(id: string, period: { from: string; to?: string }): Promise<Trends> {
  return request<Trends>(`/api/databases/${id}/trends?${new URLSearchParams(period)}`);
}

/** Alerts that fired in a period. */
export async function getAlertsBetween(id: string, period: { from: string; to?: string }): Promise<Alert[]> {
  const params = new URLSearchParams({ limit: "200", ...period });
  return (await request<{ alerts: Alert[] }>(`/api/databases/${id}/alerts?${params}`)).alerts;
}

export interface SessionsResponse {
  snapshotId?: string | null;
  snapshotTimestamp?: string | null;
  sessions: Session[];
}

export async function getSessions(
  id: string,
  timestampOrSnapshotId?: string,
  token?: string,
  snapshotId?: string,
): Promise<{ snapshotId: string | null; snapshotTimestamp: string | null; sessions: Session[] }> {
  let url = `/api/databases/${id}/sessions`;
  const params = new URLSearchParams();

  if (snapshotId) {
    params.set("snapshotId", snapshotId);
    if (timestampOrSnapshotId && timestampOrSnapshotId !== snapshotId) {
      params.set("timestamp", timestampOrSnapshotId);
    }
  } else if (timestampOrSnapshotId) {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(timestampOrSnapshotId);
    if (isUuid) {
      params.set("snapshotId", timestampOrSnapshotId);
    } else {
      params.set("timestamp", timestampOrSnapshotId);
    }
  }

  const qs = params.toString();
  if (qs) {
    url += `?${qs}`;
  }

  const data = await request<SessionsResponse>(url, { token });
  return {
    snapshotId: data.snapshotId ?? null,
    snapshotTimestamp: data.snapshotTimestamp ?? null,
    sessions: data.sessions ?? [],
  };
}

export async function getSnapshots(
  id: string,
  limit = 200,
  from?: string,
  to?: string,
  token?: string,
  timeframe?: string,
): Promise<Snapshot[]> {
  const params = new URLSearchParams();
  if (limit) params.set("limit", limit.toString());
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  if (timeframe) params.set("timeframe", timeframe);
  const data = await request<SnapshotsResponse>(
    `/api/databases/${id}/snapshots?${params.toString()}`,
    { token },
  );
  return data.snapshots ?? [];
}

/** The newest first. `complete` is false when there were more. */
export const getHints = (id: string, period: { from: string; to?: string }) =>
  request<{ incidents: Hint[]; complete: boolean; checkedAt: string | null }>(`/api/databases/${id}/hints?${new URLSearchParams(period)}`);

/* ---------- Incidents: problems that belong together ---------- */

/** Texts of a cause and its analysis have times as {{ISO}}. */
export interface IncidentSummary {
  id: string;
  severity: "warning" | "critical";
  title: string;
  startedAt: string;
  endedAt: string | null;
  lastSeenAt: string;
  cause: { title: string; why: string; strength: "strong" | "partial"; at: string } | null;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  kind: string;
  /** The rules that saw a problem. */
  problems: string[];
}

export interface IncidentProblem {
  ruleType: string;
  severity: "warning" | "critical";
  title: string;
  description: string;
  firstSeen: string;
  lastSeen: string;
  /** How many there were at the latest check, and at most. */
  count: number;
  most: number;
  over: boolean;
}

export interface IncidentActivity {
  at: string;
  kind: "opened" | "joined" | "worse" | "sent" | "reminded" | "acknowledged" | "unacknowledged" | "ended";
  /** The rule that joined, the channels that got the message, or who acknowledged. */
  text?: string;
}

export interface IncidentNote {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  canDelete: boolean;
}

export interface Advice {
  title: string;
  text: string;
  sql?: string;
}

export interface IncidentCause {
  id: string;
  title: string;
  verdict: "likely" | "possible" | "ruled_out" | "unknown";
  why: string;
  evidence: { kind: "for" | "against" | "unknown"; text: string }[];
  now?: Advice;
  later?: Advice;
}

export interface IncidentStep {
  at: string;
  /** It happened between then and `at`. */
  since?: string;
  role: "first" | "effect" | "noticed" | "ended";
  text: string;
}

export interface IncidentLane {
  key: string;
  label: string;
  source: string;
  unit: "" | "ms" | "/min" | "%" | "bytes" | "MB/min" | "s";
  points: (number | null)[];
  /** The normal value, or null when there is too little data to know it. */
  before: number | null;
  /** The point where it left its normal range. */
  changedAt: number | null;
}

export interface IncidentAnalysis {
  from: string;
  to: string;
  /** The points where the incident starts and ends. */
  start: number;
  end: number;
  cause: IncidentCause | null;
  strength: "strong" | "partial" | null;
  causes: IncidentCause[];
  steps: IncidentStep[];
  lanes: IncidentLane[];
  /** What PG Vitals can't see, and what it would show. */
  gaps: { name: string; text: string }[];
}

export interface IncidentResponse {
  incident: Omit<IncidentSummary, "problems"> & { problems: IncidentProblem[]; activity: IncidentActivity[] };
  alerts: { id: string; alertType: string; severity: "warning" | "critical"; firedAt: string; resolvedAt: string | null }[];
  notes: IncidentNote[];
  /** Null when the data for it couldn't be read. */
  analysis: IncidentAnalysis | null;
}

export const getIncidents = (id: string, period: { from: string; to?: string }) =>
  request<{ incidents: IncidentSummary[]; complete: boolean }>(`/api/databases/${id}/incidents?${new URLSearchParams(period)}`);

export const getIncident = (id: string, incidentId: string) =>
  request<IncidentResponse>(`/api/databases/${id}/incidents/${encodeURIComponent(incidentId)}`);

export const acknowledgeIncident = (id: string, incidentId: string, on: boolean) =>
  request<{ incident: IncidentSummary }>(`/api/databases/${id}/incidents/${incidentId}/acknowledge`, { method: on ? "POST" : "DELETE" });

export const addIncidentNote = (id: string, incidentId: string, body: string) =>
  request<{ note: IncidentNote }>(`/api/databases/${id}/incidents/${incidentId}/notes`, { method: "POST", body: JSON.stringify({ body }) });

export const deleteIncidentNote = (id: string, incidentId: string, noteId: string) =>
  request<{ success: boolean }>(`/api/databases/${id}/incidents/${incidentId}/notes/${noteId}`, { method: "DELETE" });

/* ---------- Alert Types ---------- */

export interface Alert {
  id: string;
  monitoredDbId: string;
  alertType: string;
  severity: "warning" | "critical";
  fingerprint: string;
  details: Record<string, unknown>;
  rootCauseHint: string | null;
  firedAt: string;
  /** The last check that saw it. Null for alerts from before this was saved. */
  lastSeenAt: string | null;
  resolvedAt: string | null;
  lastNotifiedAt: string | null;
  feedback: "useful" | "not_useful" | null;
  feedbackAt: string | null;
  incidentId?: string | null;
}

export type ChannelName = "slack" | "email" | "pagerduty" | "teams" | "webhook";

/** A channel's settings. Its secrets stay on the server; `saved` names those that are set. */
export interface AlertChannel {
  enabled: boolean;
  saved: string[];
  smtpHost?: string;
  smtpPort?: number;
  smtpUser?: string;
  useTls?: boolean;
  fromAddress?: string;
  toAddresses?: string[];
}
export type AlertChannels = Partial<Record<ChannelName, AlertChannel>>;
/** What the form sends: a secret that is missing or empty stays as saved, and null removes it. */
export type ChannelInput = Record<string, unknown>;

export interface AlertSettings {
  rules: AlertRule[];
  /** Every alert type the app can turn on */
  defaults: { alertType: string; thresholdValue: number; recommended: boolean }[];
  channels: AlertChannels;
  /** Rules saved by older versions can have different channels */
  channelsDiffer: boolean;
  /** "view" for members, "plan" when the plan has no alerts. */
  access: "edit" | "view" | "plan";
}

export interface AlertRule {
  id: string;
  monitoredDbId: string;
  alertType: string;
  thresholdValue: number;
  cooldownMinutes: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/* ---------- Alert API Functions ---------- */

/** Alerts, newest first. With a period, those that fired in it. */
export async function getAlerts(
  dbId: string,
  options: { status?: "active" | "resolved"; from?: string; to?: string; limit?: number; offset?: number } = {},
): Promise<{ alerts: Alert[]; total: number }> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(options)) if (value !== undefined) params.set(key, String(value));
  return request<{ alerts: Alert[]; total: number }>(`/api/databases/${dbId}/alerts?${params}`);
}

export async function getAlert(dbId: string, alertId: string): Promise<Alert> {
  return (await request<{ alert: Alert }>(`/api/databases/${dbId}/alerts/${encodeURIComponent(alertId)}`)).alert;
}

export async function getAlertSettings(dbId: string, token?: string): Promise<AlertSettings> {
  return request<AlertSettings>(`/api/databases/${dbId}/alert-rules`, { token });
}

/** Turns on the recommended alerts that have no rule yet. */
export async function turnOnRecommendedAlerts(dbId: string, token?: string): Promise<void> {
  await request(`/api/databases/${dbId}/alert-rules/recommended`, { method: "POST", body: "{}", token });
}

/** Sets where all of a database's alerts are sent. */
export async function saveAlertChannels(dbId: string, channels: Partial<Record<ChannelName, ChannelInput>>, token?: string): Promise<void> {
  await request(`/api/databases/${dbId}/alert-channels`, {
    method: "PUT",
    body: JSON.stringify({ channels }),
    token,
  });
}

export async function createAlertRule(
  dbId: string,
  payload: {
    alertType: string;
    thresholdValue: number;
    cooldownMinutes?: number;
    enabled?: boolean;
  },
  token?: string,
): Promise<AlertRule> {
  const data = await request<{ rule: AlertRule }>(
    `/api/databases/${dbId}/alert-rules`,
    { method: "POST", body: JSON.stringify(payload), token },
  );
  return data.rule;
}

/** Sends a test message. The settings don't have to be saved. */
export async function testAlertChannel(dbId: string, channel: ChannelName, config: ChannelInput): Promise<void> {
  await request(`/api/databases/${dbId}/alert-rules/test`, { method: "POST", body: JSON.stringify({ channel, config }) });
}

/* ---------- Query Performance Types ---------- */

export interface QueryStat {
  id: string;
  monitoredDbId: string;
  capturedAt: string;
  queryid: number;
  queryText: string;
  calls: number;
  totalTimeMs: number;
  meanTimeMs: number;
  /** Null for a period: PostgreSQL only keeps these since the last reset. */
  maxTimeMs: number | null;
  minTimeMs: number | null;
  rowsReturned: number;
  rowsPerCall: number;
  sharedBlksHit: number;
  sharedBlksRead: number;
  tempBlksWritten: number;
  pctOfTotalTime: number;
  /** % change of the average time (32.5 means +32.5%): against the comparison period, or 7 days ago without a period. */
  meanTimeTrend: number | null;
  firstSeen?: string | null;
  lastSeen?: string | null;
  /** Only for a period. Null when there is nothing to compare with. */
  change?: QueryChange | null;
  /** Only for a period: its average time in equal steps, null where it didn't run. */
  trend?: (number | null)[];
}

export interface QueryChange {
  status: "slower" | "more_calls" | "new" | null;
  previousMeanTimeMs: number | null;
  previousCallsPerMin: number | null;
  meanTimePct: number | null;
  /** Milliseconds of database time per minute, added since the comparison period. */
  extraMsPerMin: number;
  comparedWith: "period" | "history" | null;
}

export interface QueryPeriod {
  from: string;
  /** Leave out for "until now". */
  to?: string;
}
export type QueryComparison = "previous" | "day" | "week";

interface QueryWindowInfo {
  from: string;
  to: string;
  /** Minutes with data. */
  coveredMinutes: number;
}

export interface QueryList {
  queries: QueryStat[];
  latestCapturedAt: string | null;
  window?: QueryWindowInfo & { totalCalls: number; totalTimeMs: number };
  comparison?: QueryWindowInfo;
}

export interface QueryPoint {
  capturedAt: string;
  calls: number;
  meanTimeMs: number | null;
}

export interface ExplainCapture {
  id: string;
  queryid: number;
  queryText: string;
  planJson: unknown;
  planText: string | null;
  warnings: Array<{
    type: string;
    message: string;
    nodeType: string;
    details: Record<string, unknown>;
  }>;
  capturedAt: string;
  /** Values were made up for parameters like $1. Only known right after the capture. */
  exampleValues?: boolean;
}

export interface QuerySuggestion {
  id: string;
  monitoredDbId: string;
  queryid: number;
  suggestionType: string;
  title: string;
  description: string;
  severity: string;
  metadata: Record<string, unknown>;
  detectedAt: string;
  dismissed: boolean;
}

/* ---------- Query Performance API Functions ---------- */

export async function getQueryStatsStatus(
  dbId: string,
  token?: string,
): Promise<{ available: boolean }> {
  return request<{ available: boolean }>(
    `/api/databases/${dbId}/query-stats/status`,
    { token },
  );
}

export async function getQueries(
  dbId: string,
  sort: "total_time" | "calls" | "mean_time" | "rows" | "temp_blks" | "change" = "total_time",
  /** Without a period: totals since the statistics were last reset. */
  period?: QueryPeriod & { compare: QueryComparison },
  limit = 50,
): Promise<QueryList> {
  const params = new URLSearchParams({ sort, limit: String(limit), ...period });
  return request<QueryList>(`/api/databases/${dbId}/queries?${params}`);
}

export async function getQueryDetail(
  dbId: string,
  queryid: number,
  period?: QueryPeriod,
): Promise<{ query: QueryStat; timeSeries: QueryPoint[] }> {
  const params = new URLSearchParams({ ...period });
  return request<{ query: QueryStat; timeSeries: QueryPoint[] }>(
    `/api/databases/${dbId}/queries/${queryid}?${params}`,
  );
}

export async function captureExplainPlan(
  dbId: string,
  queryid: number,
  queryText: string,
  options?: {
    parameters?: Record<string, string>;
    overrideQueryText?: string;
  },
  token?: string,
): Promise<{ explain: ExplainCapture }> {
  return request<{ explain: ExplainCapture }>(
    `/api/databases/${dbId}/queries/${queryid}/explain`,
    {
      method: "POST",
      body: JSON.stringify({
        queryText,
        parameters: options?.parameters,
        overrideQueryText: options?.overrideQueryText,
      }),
      token,
    },
  );
}

export async function getExplainCaptures(
  dbId: string,
  queryid: number,
  token?: string,
): Promise<{ explains: ExplainCapture[] }> {
  return request<{ explains: ExplainCapture[] }>(
    `/api/databases/${dbId}/queries/${queryid}/explains`,
    { token },
  );
}

export async function getQuerySuggestions(
  dbId: string,
  dismissed = false,
  token?: string,
): Promise<{ suggestions: QuerySuggestion[] }> {
  return request<{ suggestions: QuerySuggestion[] }>(
    `/api/databases/${dbId}/query-suggestions?dismissed=${dismissed}`,
    { token },
  );
}

export async function dismissQuerySuggestion(
  dbId: string,
  sugId: string,
  token?: string,
): Promise<void> {
  await request<{ success: boolean }>(
    `/api/databases/${dbId}/query-suggestions/${sugId}/dismiss`,
    { method: "POST", token },
  );
}

/* ---------- Index Advisor Types ---------- */

export type AdviceType = "unused" | "missing" | "invalid" | "redundant" | "bloat";

/** Sizes in bytes. Which ones there are depends on the type. */
export interface IndexFacts {
  schemaname?: string;
  first_seen?: string;
  index_size_bytes?: number;
  indexdef?: string;
  covering_index_name?: string;
  covering_indexdef?: string;
  scans?: number;
  stats_since?: string | null;
  has_replicas?: boolean;
  leftover?: boolean;
  drop_sql?: string | null;
  bloat_bytes?: number;
  bloat_pct?: number;
  seq_scan?: number;
  seq_tup_read?: number;
  idx_scan?: number;
  n_live_tup?: number;
  table_size_bytes?: number;
  queryid?: number | null;
}

export interface IndexRecommendation {
  id: string;
  tableName: string;
  indexName: string | null;
  recommendationType: AdviceType;
  suggestedDdl: string | null;
  reason: string;
  impact: "high" | "medium" | "low";
  metadata: IndexFacts;
  /** The last check that still found it. */
  detectedAt: string;
  dismissed: boolean;
  dismissedAt: string | null;
}

export interface IndexAdvice {
  checkedAt: string | null;
  error: string | null;
  access: "view" | "edit";
  recommendations: IndexRecommendation[];
}

export const getIndexAdvice = (dbId: string) => request<IndexAdvice>(`/api/databases/${dbId}/index-recommendations`);

export const setAdviceDismissed = (dbId: string, id: string, dismissed: boolean) =>
  request<object>(`/api/databases/${dbId}/index-recommendations/${id}/${dismissed ? "dismiss" : "restore"}`, { method: "POST" });

export const checkIndexes = (dbId: string) => request<{ found: number }>(`/api/databases/${dbId}/index-recommendations/analyze`, { method: "POST" });

/* ---------- Health ---------- */

/** One table, as the last check found it. Ratios are percentages. */
export interface HealthTable {
  id: string;
  schemaName: string;
  tableName: string;
  nLiveTup: number;
  nDeadTup: number;
  deadTupRatio: number;
  tableSizeBytes: number;
  totalSizeBytes: number;
  lastVacuum: string | null;
  lastAutovacuum: string | null;
  lastAnalyze: string | null;
  lastAutoanalyze: string | null;
  vacuumCount: number;
  autovacuumCount: number;
  seqScan: number;
  idxScan: number;
  cacheHitRatio: number | null;
  idxCacheHitRatio: number | null;
  /** An estimate. Null before the table's first ANALYZE. */
  estimatedBloatBytes: number | null;
  estimatedBloatPct: number | null;
  nHotUpd: number | null;
  nUpd: number | null;
  hotUpdateRatio: number | null;
}

/** The whole database at one check. Null where it couldn't be read. */
export interface HealthSnapshot {
  capturedAt: string;
  cacheHitRatio: number | null;
  walVelocityMbPerMin: number | null;
  archiveEnabled: boolean | null;
  /** The newest attempt to archive a WAL file failed. */
  archiveFailing: boolean | null;
  lastArchivedWal: string | null;
  lastFailedWal: string | null;
  dbSizeBytes: number | null;
  numBackends: number | null;
  xidAge: number | null;
  autovacuumFreezeMaxAge: number | null;
  /** Of the 2 billion after which PostgreSQL stops writing. */
  xidPercentUsed: number | null;
}

/** Counted in the last 24 hours. Null when there is nothing to compare yet. */
export type HealthDay = Record<
  | "commits" | "rollbacks" | "deadlocks" | "conflicts" | "tempFileBytes" | "checkpointsRequested" | "checkpointsTimed"
  | "checkpointWriteMs" | "checkpointSyncMs" | "archivedWal" | "failedWal",
  number | null
>;

export interface Health {
  current: HealthSnapshot | null;
  history: HealthSnapshot[];
  day: HealthDay;
}

export const getHealth = (dbId: string) => request<Health>(`/api/databases/${dbId}/health`);

export const getHealthTables = (dbId: string) =>
  request<{ tables: HealthTable[]; capturedAt: string | null }>(`/api/databases/${dbId}/vacuum-stats`);

export interface TableSize {
  schemaName: string;
  tableName: string;
  tableSizeBytes: number;
  indexSizeBytes: number;
  totalSizeBytes: number;
  /** Null until there is half a day to compare. */
  growthRateBytesPerDay: number | null;
}

export interface TableSizes {
  tables: TableSize[];
  /** One size per table and day, oldest first. */
  history: { schemaName: string; tableName: string; totalSizeBytes: number; capturedAt: string }[];
  capturedAt: string | null;
}

export const getTableSizes = (dbId: string) => request<TableSizes>(`/api/databases/${dbId}/disk-growth`);

export interface TableXid {
  schemaName: string;
  tableName: string;
  xidAge: number;
  xidPercent: number;
  tableSize: number;
  lastVacuum: string | null;
}

export const getTableXids = (dbId: string) =>
  request<{ freezeMaxAge: number | null; tables: TableXid[] }>(`/api/databases/${dbId}/xid-per-table`);

export interface Autovacuum {
  enabled: boolean;
  maxWorkers: number;
  /** Null when the monitoring user may not see them. */
  running: { task: string; seconds: number }[] | null;
  waiting: {
    schemaName: string;
    tableName: string;
    deadTuples: number;
    deadTupleRatio: number;
    /** Autovacuum starts at this many dead rows. */
    startsAt: number;
    /** Switched off for this table. */
    disabled: boolean;
    lastVacuum: string | null;
  }[];
}

export const getAutovacuum = (dbId: string) => request<Autovacuum>(`/api/databases/${dbId}/autovacuum/starvation`);

/* ---------- Replication ---------- */

export interface Replica {
  id: string;
  replicaName: string;
  clientAddr: string | null;
  replicationState: string;
  byteLag: number;
  timeLagSeconds: number | null;
  writeLagMs: number | null;
  flushLagMs: number | null;
  replayLagMs: number | null;
}

/** `capturedAt` is when the check last worked, `error` why the latest one didn't. */
interface Checked {
  capturedAt: string | null;
  error: string | null;
}

export const getReplicas = (dbId: string) => request<Checked & { replicas: Replica[] }>(`/api/databases/${dbId}/replication`);

export interface ReplicaPoint {
  capturedAt: string;
  replicaName: string;
  byteLag: number;
  timeLagSeconds: number | null;
}

export const getReplicaHistory = (dbId: string) =>
  request<{ history: ReplicaPoint[] }>(`/api/databases/${dbId}/replication/history?hours=24`);

export interface ReplicationSlot {
  id: string;
  slotName: string;
  plugin: string | null;
  slotType: string;
  active: boolean;
  walStatus: string | null;
  retainedBytes: number;
  restartLsn: string | null;
  confirmedFlushLsn: string | null;
  temporary: boolean;
  conflicting: boolean;
}

export const getReplicationSlots = (dbId: string) =>
  request<Checked & { slots: ReplicationSlot[] }>(`/api/databases/${dbId}/replication/slots`);

/* ---------- Log Insights ---------- */

export interface LogInsight {
  id: string;
  capturedAt: string;
  severity: "error" | "warning" | "info";
  errorType: string;
  errorMessage: string;
  errorCount: number;
  /** For rollbacks: percent of all transactions. Null for older ones. */
  share: number | null;
  sampleQuery: string | null;
  databaseName: string | null;
  userName: string | null;
}

export interface EventCounts {
  deadlocks: number;
  rollbacks: number;
  conflicts: number;
  tempFiles: number;
  tempBytes: number;
}

export interface EventHistory {
  /** `counts` is null where nothing was measured. `averaged` when no check ran then, so the counts are spread evenly. */
  points: { at: string; counts: EventCounts | null; averaged?: boolean }[];
  totals: EventCounts | null;
  checkedAt: string | null;
  /** The first check, when it is in the period. `points` start there. */
  since: string | null;
}

interface Period {
  from: string;
  to?: string;
}

/** What was noticed in a period, newest first. Not `complete` when there was too much to send. */
export async function getLogInsights(dbId: string, period: Period): Promise<{ insights: LogInsight[]; complete: boolean }> {
  return request(`/api/databases/${dbId}/log-insights?${new URLSearchParams({ ...period })}`);
}

export async function getEventHistory(dbId: string, period: Period): Promise<EventHistory> {
  return request(`/api/databases/${dbId}/error-stats?${new URLSearchParams({ ...period })}`);
}

/* ---------- Organization & Team Management ---------- */

export type Role = "owner" | "admin" | "member";

export interface Organization {
  id: string;
  name: string;
  planTier: "free" | "pro" | "team";
  createdAt: string;
}

export interface TeamMember {
  id: string;
  /** Null when it couldn't be read. */
  email: string | null;
  role: Role;
  /** Hasn't accepted the invitation yet. */
  invited: boolean;
  you: boolean;
  createdAt: string;
}

/** The organization, and what you are in it. */
export async function getOrganization(): Promise<Organization & { role: Role }> {
  const { org, role } = await request<{ org: Organization; role: Role }>("/api/org");
  return { ...org, role };
}

export async function updateOrganization(name: string): Promise<void> {
  await request("/api/org", { method: "PUT", body: JSON.stringify({ name }) });
}

export async function getTeamMembers(): Promise<TeamMember[]> {
  return (await request<{ members: TeamMember[] }>("/api/org/members")).members;
}

export async function inviteTeamMember(email: string, role: "admin" | "member"): Promise<void> {
  await request("/api/org/members", { method: "POST", body: JSON.stringify({ email, role }) });
}

export async function updateMemberRole(memberId: string, role: "admin" | "member"): Promise<void> {
  await request(`/api/org/members/${memberId}`, { method: "PUT", body: JSON.stringify({ role }) });
}

export async function removeMember(memberId: string): Promise<void> {
  await request(`/api/org/members/${memberId}`, { method: "DELETE" });
}

export interface Invitation {
  id: string;
  organizationName: string;
  role: "admin" | "member";
}

export async function getInvitations(): Promise<Invitation[]> {
  const data = await request<{ invitations?: Invitation[] }>("/api/invitations");
  return data.invitations ?? [];
}

export async function respondToInvitation(id: string, action: "accept" | "decline"): Promise<void> {
  await request<{ success: boolean }>(`/api/invitations/${id}/${action}`, { method: "POST" });
}

/* ---------- Plan Regression Detection (§2.10) ---------- */

export interface PlanRegressionAnalysis {
  isRegression: boolean;
  severity: "info" | "warning" | "critical";
  summary: string;
  reason: string;
  remediationSql?: string;
  costDeltaPct?: number;
  oldCost?: number;
  newCost?: number;
}

export interface PlanSnapshot {
  id: string;
  queryid: number;
  capturedAt: string;
  planShapeHash: string;
  estimatedCost: number | null;
  topNodeType: string | null;
  planFlags: Record<string, unknown> | null;
  planJson: unknown;
  regression: string | null;
  regressionAnalysis?: PlanRegressionAnalysis | null;
}

export async function getTrackedPlanQueryIds(
  dbId: string,
  token?: string,
): Promise<number[]> {
  const data = await request<{ queryids: number[] }>(
    `/api/databases/${dbId}/queries/plan-tracked`,
    { token },
  );
  return data.queryids;
}

export async function getQueryPlanHistory(
  dbId: string,
  queryid: number,
  token?: string,
): Promise<{ plans: PlanSnapshot[] }> {
  return request<{ plans: PlanSnapshot[] }>(
    `/api/databases/${dbId}/queries/${queryid}/plans`,
    { token },
  );
}

/* ---------- Schema Change Markers (§2.13) ---------- */

export interface SchemaEvent {
  id: string;
  eventType: string;
  objectName: string;
  detectedAt: string;
  details: Record<string, unknown> | null;
}

export interface SchemaEvents {
  events: SchemaEvent[];
  /** All of the period, also those beyond the limit. */
  total: number;
  /** The last comparison. Null before the first. */
  checkedAt: string | null;
}

export async function getSchemaEvents(dbId: string, options: { from?: string; to?: string; limit?: string } = {}): Promise<SchemaEvents> {
  return request(`/api/databases/${dbId}/schema-events?${new URLSearchParams(options)}`);
}

/* ---------- PgBouncer ---------- */

export interface Pool {
  poolName: string;
  userName: string | null;
  clActive: number;
  clWaiting: number;
  svActive: number;
  svIdle: number;
  /** How long the first client in the queue has waited. */
  maxWaitMs: number | null;
}

export interface Pooler {
  configured: boolean;
  access: "edit" | "view";
  /** When the check last worked. */
  checkedAt: string | null;
  /** Why the latest check failed. */
  error: string | null;
  pools: Pool[];
}

export const getPooler = (dbId: string) => request<Pooler>(`/api/databases/${dbId}/pooler`);

export const getPoolerHistory = (dbId: string) =>
  request<{ history: { at: string; clActive: number; clWaiting: number; maxWaitMs: number | null }[] }>(`/api/databases/${dbId}/pooler/history`);

export const testPooler = (dbId: string, address: string) =>
  request<{ pools: number }>(`/api/databases/${dbId}/pooler/test`, { method: "POST", body: JSON.stringify({ address }) });

export const savePooler = (dbId: string, address: string) =>
  request<{ pools: number }>(`/api/databases/${dbId}/pooler`, { method: "PUT", body: JSON.stringify({ address }) });

export const removePooler = (dbId: string) => request<object>(`/api/databases/${dbId}/pooler`, { method: "DELETE" });

/* ---------- Alert Feedback (§11) ---------- */

export async function submitAlertFeedback(
  alertId: string,
  feedback: "useful" | "not_useful",
  token?: string,
): Promise<{ success: boolean }> {
  return request<{ success: boolean }>(`/api/alerts/${alertId}/feedback`, {
    method: "PATCH",
    body: JSON.stringify({ feedback }),
    token,
  });
}

/* ---------- HypoPG Index Simulation (§2.4) ---------- */

export interface IndexSimulationResult {
  indexDdl: string;
  tableName: string;
  testQuery: string;
  costBefore: number;
  costAfter: number;
  costReductionPct: number;
  planBefore: string;
  planAfter: string;
}

export async function simulateIndex(
  dbId: string,
  indexDdl: string,
  testQuery: string,
  token?: string,
): Promise<IndexSimulationResult> {
  return request<IndexSimulationResult>(
    `/api/databases/${dbId}/indexes/simulate`,
    { method: "POST", body: JSON.stringify({ indexDdl, testQuery }), token },
  );
}

/* ---------- Billing & Subscription Status ---------- */

export interface BillingStatus {
  planTier: "free" | "pro" | "team";
  effectivePlanTier: "free" | "pro" | "team";
  isTrialActive: boolean;
  trialDaysRemaining: number | null;
  trialEndsAt: string | null;
  hasStripeCustomer: boolean;
  hasSubscription: boolean;
  currentDbCount: number;
  maxDatabases: number | null;
}

export async function getBillingStatus(token?: string): Promise<BillingStatus> {
  return request<BillingStatus>("/api/billing/status", { token });
}

/* ---------- Configuration ---------- */

export interface HardwareProfile {
  totalRamGb: number;
  cpuCores: number;
  diskType: "ssd" | "hdd" | "san";
  workloadType: "web" | "oltp" | "dw" | "mixed" | "desktop";
  maxConnections: number;
}

export type SettingCategory = "memory" | "wal" | "storage" | "parallelism" | "diagnostics";
export type HostKind = "self" | "rds" | "azure" | "digitalocean" | "managed";

export interface SettingAdvice {
  name: string;
  category: SettingCategory;
  current: string;
  restartRequired: boolean;
  about: string;
  /** Null when the current value is fine, or without a profile. */
  recommended: string | null;
  /** The same in the unit of pg_settings, which managed databases ask for. */
  recommendedRaw: string | null;
  unit: string | null;
  status: "optimal" | "info" | "warning" | "critical" | "unknown";
  /** What can go wrong with it. Such a change is optional. */
  risk: string | null;
}

export interface ConfigAdvice {
  version: string;
  host: HostKind;
  known: { cpuCores: number | null; maxConnections: number };
  profile: HardwareProfile | null;
  settings: SettingAdvice[];
  checkedAt: string;
}

/** Without a profile of the server, only the settings as they are. */
export function getConfigAdvice(dbId: string, profile: HardwareProfile | null): Promise<ConfigAdvice> {
  const params = new URLSearchParams(Object.entries(profile ?? {}).map(([key, value]) => [key, String(value)]));
  return request<ConfigAdvice>(`/api/databases/${dbId}/guc-advice?${params}`);
}

/* ---------- Advice for one query, from an AI or from built-in rules ---------- */

export type AiProvider = "gemini" | "openai";

export interface QueryAdvice {
  summary: string;
  bottlenecks: { title: string; severity: "info" | "warning" | "critical"; explanation: string; suggestion: string }[];
  /** Null when there is nothing to rewrite. */
  rewrittenSql: string | null;
  recommendedIndexes: { tableName: string; indexDdl: string; reason: string }[];
  provider: AiProvider | "rules";
}

export interface AdviceRequest {
  queryText: string;
  planJson?: unknown;
  meanLatencyMs?: number;
  calls?: number;
  /** Don't send it to an AI. */
  rulesOnly?: boolean;
}

/** Who would receive the query. Null when no AI is set up. */
export const getAiProvider = (dbId: string) => request<{ provider: AiProvider | null }>(`/api/databases/${dbId}/queries/ai-provider`);

export const getQueryAdvice = (dbId: string, query: AdviceRequest) =>
  request<QueryAdvice>(`/api/databases/${dbId}/queries/ai-optimize`, { method: "POST", body: JSON.stringify(query) });
