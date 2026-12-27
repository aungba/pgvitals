import type { ConfigAdvice, Incident, IndexAdvice, IndexRecommendation, PlanSnapshot, SettingAdvice } from "../../src/app/lib/api";

const HOUR = 60 * 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/* ---- Plans ---- */

const node = (type: string, cost: number, rows: number, rest: object = {}, ...Plans: object[]) => ({ "Node Type": type, "Total Cost": cost, "Plan Rows": rows, "Plan Width": 48, ...rest, ...(Plans.length && { Plans }) });
const good = node("Limit", 42, 20, {}, node("Index Scan", 118, 56, { "Relation Name": "orders", Alias: "orders", "Index Name": "orders_customer_created", "Index Cond": "(customer_id = 42)" }));
export const badPlan = node("Limit", 9840, 20, {}, node("Sort", 9840, 60, { "Sort Key": ["created_at DESC"] }, node("Seq Scan", 8856, 60, { "Relation Name": "orders", Alias: "orders", Filter: "(customer_id = 42)" })));

const snapshot = (id: string, hours: number, plan: ReturnType<typeof node>, values: Partial<PlanSnapshot> = {}): PlanSnapshot => ({
  id, queryid: 1001, capturedAt: ago(hours * HOUR), planShapeHash: plan === good ? "good" : "bad", estimatedCost: plan["Total Cost"], topNodeType: "Limit", planFlags: null, planJson: [{ Plan: plan }], regression: null, ...values,
});
/** It got worse 5 hours ago, and was saved again since. */
export const planHistory = () => ({
  plans: [
    snapshot("p4", 1, badPlan),
    snapshot("p3", 5, badPlan, {
      regression: "x",
      regressionAnalysis: { isRegression: true, severity: "critical", summary: "The cost is 234 times as high", reason: "PostgreSQL expects more work than before.", remediationSql: "ANALYZE orders;" },
    }),
    snapshot("p2", 12, good),
    snapshot("p1", 24, good),
  ],
});

/* ---- Hints ---- */

const incident = (values: Partial<Incident>): Incident => ({
  id: "h", problem: "p", type: "cpu_pressure", ruleType: "cpu_pressure", severity: "warning", title: "T", description: "D", details: {}, firstSeen: ago(3 * HOUR), lastSeen: ago(2 * HOUR), checks: 360, ongoing: false, ...values,
});
export const incidents = () => ({
  complete: true,
  checkedAt: ago(4000),
  incidents: [
    incident({
      id: "h1", problem: "p1", type: "idle_in_transaction", ruleType: "idle_in_transaction_long", firstSeen: ago(1.5 * HOUR), lastSeen: ago(4000), checks: 540, ongoing: true, title: "=Idle",
      description: "Session 4412 is idle in a transaction.", details: { pid: 4412, application_name: "report-job", duration_seconds: 5400, query_text: "SELECT * FROM orders WHERE id = $1" },
    }),
    incident({ id: "h2", problem: "p2", severity: "critical", details: { average_on_cpu: 9.5, cpu_cores: 4, percent: 238, top_queries: "6x metabase: SELECT count(*) FROM orders" } }),
    incident({ id: "h3", problem: "p3", type: "connection_spike", ruleType: "connection_spike", checks: 1, firstSeen: ago(9 * HOUR), lastSeen: ago(9 * HOUR), details: { previous_count: 8, current_count: 15, increase_percent: 88 } }),
  ],
});

/* ---- Indexes ---- */

const MB = 1024 ** 2;
const advice = (id: string, values: Partial<IndexRecommendation>): IndexRecommendation => ({
  id, tableName: "orders", indexName: id, recommendationType: "unused", suggestedDdl: `DROP INDEX CONCURRENTLY "public"."${id}";`, reason: "No query used it.", impact: "low",
  detectedAt: ago(60_000), dismissed: false, dismissedAt: null, ...values, metadata: { schemaname: "public", first_seen: ago(48 * HOUR), index_size_bytes: 80 * MB, indexdef: `CREATE INDEX ${id} ON public.orders USING btree (a)`, ...values.metadata },
});
export const indexAdvice = (): IndexAdvice => ({
  checkedAt: ago(120_000), error: null, access: "edit",
  recommendations: [
    advice("orders_legacy", { impact: "high", metadata: { stats_since: ago(90 * 24 * HOUR), has_replicas: true } }),
    advice("orders_a", { recommendationType: "redundant", impact: "medium", metadata: { index_size_bytes: 20 * MB, covering_index_name: "orders_a_b", covering_indexdef: "CREATE INDEX orders_a_b ON public.orders USING btree (a, b)" } }),
    advice("orders_new", {
      tableName: "orders", indexName: null, recommendationType: "missing", impact: "high", reason: "Read in full 1,200 times.", suggestedDdl: "CREATE INDEX CONCURRENTLY idx_orders_customer ON orders (customer_id);",
      metadata: { index_size_bytes: undefined, indexdef: undefined, seq_scan: 1200, n_live_tup: 500_000, queryid: 1001 },
    }),
    advice("events_new", { tableName: "events", indexName: null, recommendationType: "missing", impact: "medium", suggestedDdl: null, metadata: { schemaname: "audit", index_size_bytes: undefined, indexdef: undefined, queryid: null } }),
    advice("events_old", { tableName: "events", dismissed: true, dismissedAt: ago(HOUR) }),
  ],
});

/* ---- Config ---- */

const setting = (name: string, values: Partial<SettingAdvice>): SettingAdvice => ({
  name, category: "memory", current: "4MB", restartRequired: false, about: `About ${name}.`, recommended: null, recommendedRaw: null, unit: null, status: "optimal", risk: null, ...values,
});
/** With twice the memory, twice the cache. */
export function configAdvice(params: URLSearchParams): ConfigAdvice {
  const ram = Number(params.get("totalRamGb"));
  const settings = [
    setting("shared_buffers", { current: "128MB", restartRequired: true, recommended: `${ram / 4}GB`, recommendedRaw: String(ram * 32768), unit: "8kB", status: "critical" }),
    setting("random_page_cost", { category: "storage", current: "4", recommended: "1.1", recommendedRaw: "1.1", status: "warning" }),
    setting("max_wal_size", { category: "wal", current: "1GB", recommended: "3GB", recommendedRaw: "3072", unit: "MB", status: "info", risk: "Needs up to 3GB of disk space for WAL." }),
    setting("work_mem", {}),
  ];
  return {
    version: "16.4", host: "self", known: { cpuCores: 4, maxConnections: 200 }, checkedAt: ago(1000),
    profile: ram ? { totalRamGb: ram, cpuCores: Number(params.get("cpuCores")), maxConnections: 200, diskType: "ssd", workloadType: "web" } : null,
    settings: ram ? settings : settings.map((s) => ({ ...s, recommended: null, recommendedRaw: null, risk: null, status: "unknown" })),
  };
}

export const queryAdvice = (provider: "gemini" | "rules") => ({
  summary: "The query reads the whole orders table.",
  bottlenecks: [{ title: "Sequential scan on orders", severity: "critical", explanation: "No index has customer_id.", suggestion: "Add an index." }],
  rewrittenSql: provider === "gemini" ? "SELECT id FROM orders WHERE customer_id = $1" : null,
  recommendedIndexes: [{ tableName: "orders", indexDdl: "CREATE INDEX CONCURRENTLY idx_orders_customer ON orders (customer_id);", reason: "For the condition." }],
  provider,
});
