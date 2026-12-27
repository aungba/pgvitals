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
}

export interface DatabaseSummary {
  id: string;
  name: string;
  environment: Database["environment"];
  /** Null until the first check. */
  updatedAt: string | null;
  stale: boolean;
  connections: { used: number; max: number; percent: number } | null;
  /** The highest use in each half hour of the last day, in percent. */
  history: (number | null)[];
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

export interface SessionsResponse {
  sessions: Session[];
}

export interface SnapshotsResponse {
  snapshots: Snapshot[];
}

export interface Hint {
  id: string;
  ruleType: string;
  severity: "warning" | "critical";
  title: string;
  description: string;
  metadata: Record<string, unknown>;
  detectedAt: string;
}

export interface HintsResponse {
  hints: Hint[];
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

export interface ConnectionDetails {
  version: string;
  maxConnections: number;
  databaseName: string;
}

export interface DatabaseCapabilities {
  pgStatStatements: boolean;
  hypopg: boolean;
  pgbouncer: boolean;
}

/** Tests a connection string. Throws an ApiError with the database's message if it fails. */
export async function validateConnection(connectionString: string): Promise<ConnectionDetails> {
  const data = await request<{ details: ConnectionDetails }>("/api/databases/validate", {
    method: "POST",
    body: JSON.stringify({ connectionString }),
  });
  return data.details;
}

export async function detectCapabilities(connectionString: string): Promise<DatabaseCapabilities> {
  return request<DatabaseCapabilities>("/api/databases/capabilities", {
    method: "POST",
    body: JSON.stringify({ connectionString }),
  });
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

export interface MetricRollup {
  id: string;
  monitoredDbId: string;
  resolution: "5m" | "1h" | "1d";
  bucket: string;
  activeConnectionsAvg: number | null;
  activeConnectionsMax: number | null;
  connectionCountAvg: number | null;
  connectionCountMax: number | null;
  idleInTxnMax: number | null;
  avgQueryTimeMs: number | null;
  maxQueryTimeMs: number | null;
  totalCalls: number | null;
  createdAt: string;
}

export async function getRollups(
  id: string,
  resolution: "5m" | "1h" | "1d" = "5m",
  hours = 24,
  token?: string,
): Promise<MetricRollup[]> {
  const params = new URLSearchParams();
  params.set("resolution", resolution);
  params.set("hours", hours.toString());
  const data = await request<{ rollups: MetricRollup[] }>(
    `/api/databases/${id}/rollups?${params.toString()}`,
    { token },
  );
  return data.rollups ?? [];
}

export function subscribeLiveSessions(
  id: string,
  token?: string,
  onData?: (data: { snapshotId?: string; timestamp?: string; sessions: Session[] }) => void,
  onError?: (err: Event) => void,
): () => void {
  const url = `${API_URL}/api/databases/${id}/live-sessions${token ? `?token=${encodeURIComponent(token)}` : ""}`;
  const eventSource = new EventSource(url);

  eventSource.onmessage = (event) => {
    try {
      const parsed = JSON.parse(event.data);
      onData?.(parsed);
    } catch {
      // ignore parse errors
    }
  };

  eventSource.onerror = (err) => {
    onError?.(err);
  };

  return () => {
    eventSource.close();
  };
}

export interface GetHintsOptions {
  hours?: number;
  severity?: string;
  ruleType?: string;
  limit?: number;
  offset?: number;
}

export async function getHints(
  id: string,
  options?: GetHintsOptions,
  token?: string
): Promise<Hint[]> {
  const params = new URLSearchParams();
  if (options?.hours !== undefined) params.set("hours", options.hours.toString());
  if (options?.severity && options.severity !== "all") params.set("severity", options.severity);
  if (options?.ruleType && options.ruleType !== "all") params.set("ruleType", options.ruleType);
  if (options?.limit) params.set("limit", options.limit.toString());
  if (options?.offset) params.set("offset", options.offset.toString());

  const qs = params.toString();
  const url = `/api/databases/${id}/hints${qs ? `?${qs}` : ""}`;
  const data = await request<HintsResponse>(url, { token });
  return data.hints ?? [];
}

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
  resolvedAt: string | null;
  lastNotifiedAt: string | null;
  feedback: "useful" | "not_useful" | null;
  feedbackAt: string | null;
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

export async function getActiveAlerts(dbId: string, token?: string): Promise<Alert[]> {
  const data = await request<{ alerts: Alert[] }>(
    `/api/databases/${dbId}/alerts/active`,
    { token },
  );
  return data.alerts ?? [];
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

export async function updateAlertRule(
  dbId: string,
  ruleId: string,
  payload: {
    thresholdValue?: number;
    cooldownMinutes?: number;
    enabled?: boolean;
  },
  token?: string,
): Promise<AlertRule> {
  const data = await request<{ rule: AlertRule }>(
    `/api/databases/${dbId}/alert-rules/${ruleId}`,
    { method: "PUT", body: JSON.stringify(payload), token },
  );
  return data.rule;
}

export async function deleteAlertRule(
  dbId: string,
  ruleId: string,
  token?: string,
): Promise<void> {
  await request<{ success: boolean }>(
    `/api/databases/${dbId}/alert-rules/${ruleId}`,
    { method: "DELETE", token },
  );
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

export interface IndexRecommendation {
  id: string;
  monitoredDbId: string;
  tableName: string;
  indexName: string | null;
  recommendationType: "unused" | "missing" | "invalid" | "redundant" | "bloat";
  suggestedDdl: string | null;
  reason: string;
  impact: string;
  metadata: Record<string, unknown>;
  detectedAt: string;
  dismissed: boolean;
  dismissedAt: string | null;
}

/* ---------- Index Advisor API Functions ---------- */

export async function getIndexRecommendations(
  dbId: string,
  type?: "unused" | "missing",
  dismissed = false,
  token?: string,
): Promise<{ recommendations: IndexRecommendation[] }> {
  const params = new URLSearchParams();
  if (type) params.set("type", type);
  params.set("dismissed", String(dismissed));
  return request<{ recommendations: IndexRecommendation[] }>(
    `/api/databases/${dbId}/index-recommendations?${params}`,
    { token },
  );
}

export async function dismissRecommendation(
  dbId: string,
  recId: string,
  token?: string,
): Promise<void> {
  await request<{ success: boolean }>(
    `/api/databases/${dbId}/index-recommendations/${recId}/dismiss`,
    { method: "POST", token },
  );
}

export async function restoreRecommendation(
  dbId: string,
  recId: string,
  token?: string,
): Promise<void> {
  await request<{ success: boolean }>(
    `/api/databases/${dbId}/index-recommendations/${recId}/restore`,
    { method: "POST", token },
  );
}

export async function triggerIndexAnalysis(
  dbId: string,
  token?: string,
): Promise<{ unusedCount: number; missingCount: number }> {
  return request<{ unusedCount: number; missingCount: number }>(
    `/api/databases/${dbId}/index-recommendations/analyze`,
    { method: "POST", token },
  );
}

/* ---------- VACUUM & Health Types ---------- */

export interface TableBloatStat {
  id: string;
  tableName: string;
  schemaName: string;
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
  nHotUpd?: number | null;
  nUpd?: number | null;
  hotUpdateRatio?: number | null;
  capturedAt: string;
}

export interface DbHealthSnapshot {
  id: string;
  capturedAt: string;
  cacheHitRatio: number | null;
  checkpointsRequested: number | null;
  checkpointsTimed: number | null;
  checkpointWriteTime?: number | null;
  checkpointSyncTime?: number | null;
  walVelocityMbPerMin?: number | null;
  archivedWalCount?: number | null;
  failedWalCount?: number | null;
  lastArchivedWal?: string | null;
  lastFailedWal?: string | null;
  buffersCheckpoint: number | null;
  buffersBackend: number | null;
  dbSizeBytes: number | null;
  numBackends: number | null;
  xactCommit: number | null;
  xactRollback: number | null;
  conflictsCount: number | null;
  deadlocksCount: number | null;
  tempFileBytes: number | null;
  xidAge: number | null;
  autovacuumFreezeMaxAge: number | null;
  xidPercentUsed: number | null;
}

export interface TableCacheHit {
  tableName: string;
  cacheHitRatio: number | null;
  idxCacheHitRatio: number | null;
  totalSizeBytes: number;
}

export interface TableSizeEntry {
  tableName: string;
  schemaName: string;
  tableSizeBytes: number;
  indexSizeBytes: number;
  totalSizeBytes: number;
  growthRateBytesPerDay: number | null;
  projectedDaysToDiskLimit: number | null;
  capturedAt: string;
}

/* ---------- VACUUM & Health API Functions ---------- */

export async function getVacuumStats(
  dbId: string,
  token?: string,
): Promise<{ tables: TableBloatStat[]; capturedAt: string | null }> {
  return request<{ tables: TableBloatStat[]; capturedAt: string | null }>(
    `/api/databases/${dbId}/vacuum-stats`,
    { token },
  );
}

export async function getDbHealth(
  dbId: string,
  token?: string,
): Promise<{ current: DbHealthSnapshot | null; history: DbHealthSnapshot[] }> {
  return request<{ current: DbHealthSnapshot | null; history: DbHealthSnapshot[] }>(
    `/api/databases/${dbId}/health`,
    { token },
  );
}

export async function getTableCacheHit(
  dbId: string,
  token?: string,
): Promise<{ tables: TableCacheHit[]; capturedAt: string | null }> {
  return request<{ tables: TableCacheHit[]; capturedAt: string | null }>(
    `/api/databases/${dbId}/cache-hit`,
    { token },
  );
}

export async function getDiskGrowth(
  dbId: string,
  token?: string,
): Promise<{ tables: TableSizeEntry[]; history: Array<{ tableName: string; totalSizeBytes: number; capturedAt: string }>; capturedAt: string | null }> {
  return request<{ tables: TableSizeEntry[]; history: Array<{ tableName: string; totalSizeBytes: number; capturedAt: string }>; capturedAt: string | null }>(
    `/api/databases/${dbId}/disk-growth`,
    { token },
  );
}

/* ---------- Per-Table XID Ages ---------- */

export interface TableXidEntry {
  schemaName: string;
  tableName: string;
  xidAge: number;
  xidPercent: number;
  tableSize: number;
  lastVacuum: string | null;
  lastAutovacuum: string | null;
}

export async function getXidPerTable(
  dbId: string,
  token?: string,
): Promise<{ freezeMaxAge: number; tables: TableXidEntry[] }> {
  return request<{ freezeMaxAge: number; tables: TableXidEntry[] }>(
    `/api/databases/${dbId}/xid-per-table`,
    { token },
  );
}

/* ---------- Replication Lag Monitor ---------- */

export interface ReplicationSnapshot {
  id: string;
  capturedAt: string;
  replicaName: string;
  clientAddr: string | null;
  replicationState: string;
  sentLsn: string | null;
  writeLsn: string | null;
  flushLsn: string | null;
  replayLsn: string | null;
  byteLag: number;
  timeLagSeconds: number | null;
  writeLagMs: number | null;
  flushLagMs: number | null;
  replayLagMs: number | null;
}

export interface ReplicationHistoryEntry {
  capturedAt: string;
  replicaName: string;
  byteLag: number;
  timeLagSeconds: number | null;
  replicationState: string;
}

export async function getReplicationStats(
  dbId: string,
  token?: string,
): Promise<{ replicas: ReplicationSnapshot[]; capturedAt: string | null }> {
  return request<{ replicas: ReplicationSnapshot[]; capturedAt: string | null }>(
    `/api/databases/${dbId}/replication`,
    { token },
  );
}

export async function getReplicationHistory(
  dbId: string,
  hours?: number,
  replica?: string,
  token?: string,
): Promise<{ history: ReplicationHistoryEntry[] }> {
  const params = new URLSearchParams();
  if (hours) params.set("hours", hours.toString());
  if (replica) params.set("replica", replica);
  const qs = params.toString();
  return request<{ history: ReplicationHistoryEntry[] }>(
    `/api/databases/${dbId}/replication/history${qs ? `?${qs}` : ""}`,
    { token },
  );
}

export interface ReplicationSlotSnapshot {
  id: string;
  capturedAt: string;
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
  inactiveDurationSeconds: number | null;
}

export async function getReplicationSlots(
  dbId: string,
  token?: string,
): Promise<{ slots: ReplicationSlotSnapshot[]; capturedAt: string | null }> {
  return request<{ slots: ReplicationSlotSnapshot[]; capturedAt: string | null }>(
    `/api/databases/${dbId}/replication/slots`,
    { token },
  );
}

/* ---------- Log Insights ---------- */

export interface LogInsight {
  id: string;
  capturedAt: string;
  severity: "error" | "warning" | "info";
  errorType: string;
  errorMessage: string;
  errorCount: number;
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
  /** `counts` is null where nothing was measured. */
  points: { at: string; counts: EventCounts | null }[];
  totals: EventCounts | null;
  checkedAt: string | null;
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

export interface Organization {
  id: string;
  name: string;
  planTier: "free" | "pro" | "team";
  createdAt: string;
}

export interface TeamMember {
  id: string;
  email: string;
  role: "owner" | "admin" | "member";
  createdAt: string;
}

export async function getOrganization(token?: string): Promise<Organization> {
  const data = await request<{ org: Organization }>("/api/org", { token });
  return data.org;
}

export async function updateOrganization(
  name: string,
  token?: string,
): Promise<Organization> {
  const data = await request<{ org: Organization }>("/api/org", {
    method: "PUT",
    body: JSON.stringify({ name }),
    token,
  });
  return data.org;
}

export async function getTeamMembers(token?: string): Promise<TeamMember[]> {
  const data = await request<{ members: TeamMember[] }>("/api/org/members", { token });
  return data.members;
}

export async function inviteTeamMember(
  email: string,
  role?: "admin" | "member",
  token?: string,
): Promise<TeamMember> {
  const data = await request<{ member: TeamMember }>("/api/org/members", {
    method: "POST",
    body: JSON.stringify({ email, role }),
    token,
  });
  return data.member;
}

export async function updateMemberRole(
  memberId: string,
  role: "admin" | "member",
  token?: string,
): Promise<TeamMember> {
  const data = await request<{ member: TeamMember }>(`/api/org/members/${memberId}`, {
    method: "PUT",
    body: JSON.stringify({ role }),
    token,
  });
  return data.member;
}

export async function removeMember(
  memberId: string,
  token?: string,
): Promise<void> {
  await request<{ success: boolean }>(`/api/org/members/${memberId}`, {
    method: "DELETE",
    token,
  });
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
  planFlags: Record<string, any> | null;
  planJson: any;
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

/* ---------- PgBouncer Pool Stats (§2.12) ---------- */

export interface PoolerSnapshot {
  poolName: string;
  clActive: number;
  clWaiting: number;
  svActive: number;
  svIdle: number;
  avgWaitTimeMs: number | null;
  capturedAt: string;
}

export async function getPoolerStats(
  dbId: string,
  token?: string,
): Promise<{ pools: PoolerSnapshot[] }> {
  return request<{ pools: PoolerSnapshot[] }>(
    `/api/databases/${dbId}/pooler`,
    { token },
  );
}

export async function getPoolerHistory(
  dbId: string,
  token?: string,
): Promise<{ history: PoolerSnapshot[] }> {
  return request<{ history: PoolerSnapshot[] }>(
    `/api/databases/${dbId}/pooler/history`,
    { token },
  );
}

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

/* ---------- GUC Configuration Advisor (PGTune) ---------- */

export interface HardwareProfile {
  totalRamGb: number;
  cpuCores: number;
  diskType: "ssd" | "hdd" | "san";
  workloadType: "web" | "oltp" | "dw" | "mixed" | "desktop";
  maxConnections?: number;
}

export interface GucRecommendation {
  name: string;
  category: "memory" | "wal" | "storage" | "parallelism" | "diagnostics";
  currentValue: string;
  currentValueFormatted: string;
  recommendedValue: string;
  recommendedValueFormatted: string;
  status: "optimal" | "warning" | "critical" | "info";
  restartRequired: boolean;
  context: string;
  unit: string | null;
  reason: string;
}

export interface GucAdviceReport {
  profile: HardwareProfile;
  summary: {
    totalEvaluated: number;
    optimalCount: number;
    warningCount: number;
    criticalCount: number;
    restartRequiredCount: number;
  };
  recommendations: GucRecommendation[];
  alterSystemSql: string;
  postgresqlConfSnippet: string;
}

export interface GucAdviceResponse {
  databaseId: string;
  databaseName: string;
  report: GucAdviceReport;
}

export async function getGucAdvice(
  dbId: string,
  params?: {
    totalRamGb?: number;
    cpuCores?: number;
    diskType?: string;
    workloadType?: string;
    maxConnections?: number;
  },
  token?: string
): Promise<GucAdviceResponse> {
  const q = new URLSearchParams();
  if (params?.totalRamGb) q.set("totalRamGb", params.totalRamGb.toString());
  if (params?.cpuCores) q.set("cpuCores", params.cpuCores.toString());
  if (params?.diskType) q.set("diskType", params.diskType);
  if (params?.workloadType) q.set("workloadType", params.workloadType);
  if (params?.maxConnections) q.set("maxConnections", params.maxConnections.toString());

  const qs = q.toString() ? `?${q.toString()}` : "";
  return request<GucAdviceResponse>(`/api/databases/${dbId}/guc-advice${qs}`, { token });
}

/* ---------- AI Query Explainer & Rewriter ---------- */

export interface QueryBottleneck {
  title: string;
  severity: "info" | "warning" | "critical";
  explanation: string;
  suggestion: string;
}

export interface RecommendedIndex {
  tableName: string;
  indexDdl: string;
  reason: string;
}

export interface AiOptimizationResult {
  summary: string;
  bottlenecks: QueryBottleneck[];
  rewrittenSql: string;
  recommendedIndexes: RecommendedIndex[];
  estimatedSpeedup: string;
  provider: "gemini" | "openai" | "heuristic";
}

export interface AiOptimizePayload {
  queryText: string;
  planJson?: any;
  meanLatencyMs?: number;
  calls?: number;
}

export async function optimizeQueryWithAi(
  dbId: string,
  payload: AiOptimizePayload,
  token?: string
): Promise<AiOptimizationResult> {
  return request<AiOptimizationResult>(`/api/databases/${dbId}/queries/ai-optimize`, {
    method: "POST",
    body: JSON.stringify(payload),
    token,
  });
}


