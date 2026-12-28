import type { FastifyBaseLogger } from "fastify";
import { alerts, db, incidents, queryStats, queryPlanSnapshots, monitoredDatabases } from "@pgvitals/db";
import { compareWindows, describeChange, queryWindow, type QueryWindow } from "./query-windows.js";
import { eq, and, desc, inArray, isNull, like, sql } from "drizzle-orm";
import { decrypt } from "../lib/encryption.js";
import { config } from "../config.js";
import { generateFingerprint } from "../alerting/fingerprint.js";
import { rootOf } from "./ai-query-optimizer.js";
import type { IncidentProblems } from "../incidents/types.js";
import type { GeneratedHint } from "./rules-engine.js";
import {
  executeRobustExplain,
  extractNodeTypes,
  hashPlanShape,
  detectPlanFlags,
  isQueryTruncated,
  isDmlStatement,
  type PlanNode,
} from "../lib/explain-executor.js";

/* ===================================================================
   Plan Regression Collector — spec §2.10, Phase 9
   
   Periodically captures EXPLAIN plans for top queries and detects
   plan shape changes (e.g. index scan → seq scan).
   =================================================================== */

export { extractNodeTypes, hashPlanShape, detectPlanFlags, type PlanNode };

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

interface PlanFacts {
  topNodeType?: string | null;
  planShapeHash?: string | null;
  estimatedCost?: number | null;
  planFlags?: Record<string, unknown> | null;
  /** From stepsOf. Null for plans saved without their JSON. */
  steps?: string | null;
}

const visit = (node: PlanNode, each: (n: PlanNode) => void) => {
  each(node);
  node.Plans?.forEach((child) => visit(child, each));
};

/** What a plan does, without its estimates: its steps with their tables and indexes. */
export function stepsOf(planJson: unknown): string | null {
  const root = rootOf(planJson);
  if (!root) return null;
  const steps: string[] = [];
  visit(root, (n) => steps.push([n["Node Type"], n["Relation Name"] ?? "", n["Index Name"] ?? ""].join(" ")));
  return hashPlanShape(steps);
}

const isSamePlan = (a: PlanFacts, b: PlanFacts) =>
  a.steps && b.steps ? a.steps === b.steps : !!a.planShapeHash && a.planShapeHash === b.planShapeHash;

const plainName = /^[a-z_][a-z0-9_]*$/;

export interface TableWork {
  /** How the plan reads it: the step types and indexes. */
  steps: string;
  /** Cost of these steps, without the steps below them. */
  cost: number;
  rows: number;
}

/** What a plan expects to do with each table. */
export function tableWork(planJson: unknown): Map<string, TableWork> {
  const work = new Map<string, TableWork>();
  const root = rootOf(planJson);
  if (root) visit(root, (node) => {
    const table = node["Relation Name"];
    if (!table) return;
    const below = (node.Plans ?? []).reduce((sum, child) => sum + (child["Total Cost"] ?? 0), 0);
    const w = work.get(table) ?? { steps: "", cost: 0, rows: 0 };
    // A bitmap scan names its index in the step below it
    const indexes = [node, ...(node["Node Type"] === "Bitmap Heap Scan" ? node.Plans ?? [] : [])].flatMap((n) => n["Index Name"] ?? []);
    work.set(table, {
      steps: `${w.steps}${node["Node Type"]} ${indexes.join(",")};`,
      cost: w.cost + Math.max(0, (node["Total Cost"] ?? 0) - below),
      rows: w.rows + (node["Plan Rows"] ?? 0),
    });
  });
  return work;
}

/**
 * The table whose part of the plan got the most expensive, or the most expensive one if the plan
 * before isn't known. Its statistics are the first thing to renew.
 */
export function costliestTable(planJson: unknown, oldPlanJson?: unknown): string | null {
  const before = tableWork(oldPlanJson);
  let worst: { table: string; cost: number } | null = null;
  for (const [table, { cost }] of tableWork(planJson)) {
    const more = cost - (before.get(table)?.cost ?? 0);
    if (!worst || more > worst.cost) worst = { table, cost: more };
  }
  return worst?.table ?? null;
}

/**
 * Whether a plan is worse than the one before: an index that isn't used any more, a join that
 * doesn't fit, or a clearly higher cost. A different plan that isn't more expensive is no regression.
 * Nor is the same plan with a higher estimate, unless the query really got slower: the estimate of a
 * small, busy table jumps with each ANALYZE.
 */
export function analyzePlanRegression(
  oldPlan: PlanFacts,
  newPlan: PlanFacts & { table?: string | null },
  slower = false
): PlanRegressionAnalysis | null {
  const same = isSamePlan(oldPlan, newPlan);
  if (same && !slower) return null;
  const oldCost = oldPlan.estimatedCost ?? 0;
  const newCost = newPlan.estimatedCost ?? 0;
  const costDeltaPct = oldCost > 0 ? ((newCost - oldCost) / oldCost) * 100 : 0;
  if (oldCost > 0 && newCost <= oldCost) return null;

  const oldTop = oldPlan.topNodeType ?? "Unknown";
  const newTop = newPlan.topNodeType ?? "Unknown";
  const table = (newPlan.planFlags?.seq_scan_table as string | undefined) ?? newPlan.table;
  const found = (severity: PlanRegressionAnalysis["severity"], summary: string, reason: string): PlanRegressionAnalysis => ({
    isRegression: true, severity, summary, reason, costDeltaPct, oldCost, newCost,
    ...(table && { remediationSql: `ANALYZE ${plainName.test(table) ? table : `"${table.replace(/"/g, '""')}"`};` }),
  });

  if (oldTop.includes("Index") && newTop.includes("Seq Scan")) {
    return found("critical", `${oldTop} → ${newTop}`, "It used an index before. Now it reads the whole table.");
  }
  if (oldTop.includes("Hash Join") && newTop.includes("Nested Loop") && (newPlan.planFlags?.nested_loop_high_rows || costDeltaPct > 20)) {
    return found("warning", "Hash Join → Nested Loop", "A nested loop repeats its inner step for every row, which is slow for many rows.");
  }
  if (costDeltaPct >= 30) {
    return found(costDeltaPct >= 100 ? "critical" : "warning", costDeltaPct >= 900 ? `The cost is ${Math.round(newCost / oldCost)} times as high` : `Cost +${costDeltaPct.toFixed(0)}%`,
      same
        ? "The plan is the same, but the query got slower and PostgreSQL expects more work: more data, or older statistics."
        : "PostgreSQL expects more work than before: more data, older statistics, or an index that is gone.");
  }
  return null;
}

/**
 * Generates a root-cause hint for a plan regression.
 */
function buildRegressionHint(analysis: PlanRegressionAnalysis): string {
  return `${analysis.reason}${analysis.remediationSql ? ` Recommended: ${analysis.remediationSql}` : ""}`;
}

/** A regression that lasts this long is accepted as the query's normal plan. */
const REGRESSION_ACCEPTED_AFTER_MS = 24 * 60 * 60 * 1000;

export interface PlanCheckResult {
  hints: GeneratedHint[];
  /** Fingerprints of open regressions whose plan couldn't be captured this time. */
  unchecked: Set<string>;
}

const regressionFingerprint = (monitoredDbId: string, queryid: number) =>
  generateFingerprint(monitoredDbId, {
    ruleType: "plan_regression",
    metadata: { queryid },
  } as unknown as GeneratedHint);

/**
 * The plans that queries had before they regressed, for regressions that go on, with or without an alert.
 * Comparing with the previous capture would only notice the change itself, and
 * say 5 minutes later that it is over while the plan is still bad.
 */
async function getOpenRegressions(monitoredDbId: string) {
  const [alerted, open] = await Promise.all([
    db.select({ details: alerts.details, since: alerts.firedAt }).from(alerts).where(
      and(eq(alerts.monitoredDbId, monitoredDbId), isNull(alerts.resolvedAt), like(alerts.fingerprint, "plan\\_regress:%"))
    ),
    db.select({ problems: incidents.problems, since: incidents.startedAt }).from(incidents).where(
      and(eq(incidents.monitoredDbId, monitoredDbId), isNull(incidents.endedAt), like(incidents.groupKey, "plan:%"))
    ),
  ]);

  const baselines = new Map<number, PlanFacts & { since: Date; table: string | null }>();
  const all = [
    ...open.map(({ problems, since }) => ({ details: (problems as IncidentProblems).plan_regression?.details, since })),
    ...alerted,
  ];
  const accepted = new Set<number>();
  for (const { details, since } of all) {
    if (!details) continue;
    const d = details as Record<string, unknown>;
    if (Date.now() - since.getTime() > REGRESSION_ACCEPTED_AFTER_MS) accepted.add(Number(d.queryid));
    baselines.set(Number(d.queryid), {
      planShapeHash: d.old_plan_shape as string,
      topNodeType: d.old_top_node as string,
      estimatedCost: d.old_cost as number,
      steps: (d.old_plan_steps as string | undefined) ?? null,
      table: (d.table as string | undefined) ?? null,
      since,
    });
  }
  for (const queryid of accepted) baselines.delete(queryid);
  return baselines;
}

/**
 * Captures EXPLAIN plans for top queries and detects plan regressions.
 * Uses EXPLAIN (FORMAT JSON) — NOT EXPLAIN ANALYZE — to minimize overhead.
 * Returns null if there was nothing to check.
 */
export async function collectPlanSnapshots(
  monitoredDbId: string,
  log: FastifyBaseLogger
): Promise<PlanCheckResult | null> {
  const hints: GeneratedHint[] = [];

  const [monitoredDb] = await db
    .select()
    .from(monitoredDatabases)
    .where(eq(monitoredDatabases.id, monitoredDbId))
    .limit(1);

  if (!monitoredDb) {
    log.warn({ monitoredDbId }, "DB not found for plan regression collection");
    return null;
  }

  const connectionString = decrypt(
    monitoredDb.connectionStringEncrypted,
    config.encryptionKey
  );

  // Get top 20 queries by total_time from latest query_stats snapshot
  const [latestCapture] = await db
    .select({ capturedAt: queryStats.capturedAt })
    .from(queryStats)
    .where(eq(queryStats.monitoredDbId, monitoredDbId))
    .orderBy(desc(queryStats.capturedAt))
    .limit(1);

  if (!latestCapture) {
    log.debug({ monitoredDbId }, "No query stats available for plan regression");
    return null;
  }

  const topByTime = await db
    .select({
      queryid: queryStats.queryid,
      queryText: queryStats.queryText,
    })
    .from(queryStats)
    .where(
      and(
        eq(queryStats.monitoredDbId, monitoredDbId),
        eq(queryStats.capturedAt, latestCapture.capturedAt)
      )
    )
    .orderBy(desc(queryStats.totalTimeMs))
    .limit(20);

  // ── Auto-trigger: queries that recently became slower ──
  const { queries: autoTriggerQueries, isSlower } = await findRegressionTriggerQueries(
    monitoredDbId,
    latestCapture.capturedAt,
    log
  );

  // Also auto-trigger for queries with known seq_scan flags from prior snapshots
  const seqScanFlaggedQueries = await findSeqScanFlaggedQueries(
    monitoredDbId,
    latestCapture.capturedAt,
    log
  );

  // Keep checking queries with an open regression, even after they leave the top 20
  const openRegressions = await getOpenRegressions(monitoredDbId);
  const alertedQueries = openRegressions.size
    ? await db
        .select({ queryid: queryStats.queryid, queryText: queryStats.queryText })
        .from(queryStats)
        .where(
          and(
            eq(queryStats.monitoredDbId, monitoredDbId),
            eq(queryStats.capturedAt, latestCapture.capturedAt),
            inArray(queryStats.queryid, [...openRegressions.keys()])
          )
        )
    : [];

  // Each query once: the stats have a row per database user, and capturing a plan
  // twice would compare it with itself
  const queriesById = new Map<number, { queryid: number; queryText: string }>();
  for (const q of [...topByTime, ...alertedQueries, ...autoTriggerQueries, ...seqScanFlaggedQueries]) {
    if (!queriesById.has(q.queryid)) queriesById.set(q.queryid, q);
  }

  // An alerted query that isn't in the stats at all no longer runs, so it isn't listed
  const unchecked = new Set(
    alertedQueries.map((q) => regressionFingerprint(monitoredDbId, q.queryid))
  );

  const now = new Date();
  let capturedCount = 0;

  for (const query of queriesById.values()) {
    try {
      if (!query.queryText) continue;

      if (isQueryTruncated(query.queryText)) {
        log.debug({ queryid: query.queryid }, "Skipping truncated query for plan regression capture");
        continue;
      }

      if (isDmlStatement(query.queryText)) {
        log.debug(
          { queryid: query.queryid },
          "Skipping DML query for automated plan regression capture (read-only monitoring role)"
        );
        continue;
      }

      const explainOutput = await executeRobustExplain(connectionString, query.queryText, {
        log,
        timeoutMs: 10000,
      });

      if (!explainOutput.planJson || explainOutput.planJson.length === 0) continue;

      const planArray = explainOutput.planJson;
      const planShapeHash = explainOutput.planShapeHash;
      const topNodeType = explainOutput.topNodeType;
      const estimatedCost = explainOutput.estimatedCost;
      const planFlags = explainOutput.planFlags;

      // Store the plan snapshot
      await db.insert(queryPlanSnapshots).values({
        monitoredDbId,
        queryid: query.queryid,
        capturedAt: now,
        planJson: planArray,
        planShapeHash,
        estimatedCost,
        topNodeType,
        planFlags: Object.keys(planFlags).length > 0 ? planFlags : null,
      });

      capturedCount++;
      unchecked.delete(regressionFingerprint(monitoredDbId, query.queryid));

      // Check for plan regression — get last 2 snapshots for this query
      const prevPlans = await db
        .select({
          planShapeHash: queryPlanSnapshots.planShapeHash,
          topNodeType: queryPlanSnapshots.topNodeType,
          estimatedCost: queryPlanSnapshots.estimatedCost,
          planFlags: queryPlanSnapshots.planFlags,
          planJson: queryPlanSnapshots.planJson,
        })
        .from(queryPlanSnapshots)
        .where(
          and(
            eq(queryPlanSnapshots.monitoredDbId, monitoredDbId),
            eq(queryPlanSnapshots.queryid, query.queryid)
          )
        )
        .orderBy(desc(queryPlanSnapshots.capturedAt))
        .limit(2);

      const open = openRegressions.get(query.queryid);
      const oldPlan = open ?? (prevPlans[1] && { ...prevPlans[1], steps: stepsOf(prevPlans[1].planJson) });
      if (oldPlan) {
        const steps = stepsOf(planArray);
        const table = open ? open.table ?? costliestTable(planArray) : costliestTable(planArray, prevPlans[1]?.planJson);
        const analysis = analyzePlanRegression(
          {
            ...oldPlan,
            planFlags: oldPlan.planFlags as Record<string, unknown> | null,
          },
          {
            planShapeHash,
            topNodeType,
            estimatedCost,
            planFlags,
            steps,
            table,
          },
          // An open one is compared with the time before it began
          await isSlower(query.queryid, open?.since)
        );

        if (analysis?.isRegression) {
          const hintText = buildRegressionHint(analysis);

          hints.push({
            ruleType: "plan_regression",
            severity: analysis.severity,
            title: `Plan regression detected for query #${query.queryid}: ${analysis.summary}`,
            description: hintText,
            metadata: {
              queryid: query.queryid,
              summary: analysis.summary,
              severity: analysis.severity,
              reason: analysis.reason,
              remediation_sql: analysis.remediationSql,
              cost_delta_pct: analysis.costDeltaPct,
              old_cost: analysis.oldCost,
              new_cost: analysis.newCost,
              old_plan_shape: oldPlan.planShapeHash,
              new_plan_shape: planShapeHash,
              old_plan_steps: oldPlan.steps,
              same_plan: isSamePlan(oldPlan as PlanFacts, { planShapeHash, steps } as PlanFacts),
              table,
              old_top_node: oldPlan.topNodeType,
              new_top_node: topNodeType,
              plan_flags: planFlags,
            },
          });

          log.warn(
            { monitoredDbId, queryid: query.queryid, summary: analysis.summary, severity: analysis.severity },
            "Plan regression detected"
          );
        }
      }
    } catch (err) {
      // EXPLAIN may fail for some queries (e.g. utility statements)
      log.debug({ err, queryid: query.queryid }, "Failed to capture EXPLAIN plan");
    }
  }

  log.info({ monitoredDbId, capturedCount }, "Plan snapshots collected");
  return { hints, unchecked };
}

/* ===================================================================
   Auto-EXPLAIN Trigger Functions — spec §2.3
   
   These identify queries that should get an EXPLAIN capture even if
   they're not in the top 20 by total time.
   =================================================================== */

/** Find queries that were slower in the last 15 minutes than in the hour before, and a way to ask it for one query. */
async function findRegressionTriggerQueries(
  monitoredDbId: string,
  latestCapturedAt: Date,
  log: FastifyBaseLogger
): Promise<{
  queries: Array<{ queryid: number; queryText: string }>;
  /** Than in the hour before the last 15 minutes, or in the hour before a problem began. False if there is no data to tell. */
  isSlower: (queryid: number, since?: Date) => Promise<boolean>;
}> {
  try {
    const hourTo = (to: Date) => queryWindow(monitoredDbId, new Date(to.getTime() - 60 * 60_000), to);
    // A problem is noticed at most 15 minutes after it began
    const quarterBefore = (at: Date) => new Date(at.getTime() - 15 * 60_000);
    const [recent, hourBefore] = await Promise.all([
      queryWindow(monitoredDbId, quarterBefore(latestCapturedAt), latestCapturedAt),
      hourTo(quarterBefore(latestCapturedAt)),
    ]);
    const before = new Map<number, Promise<QueryWindow>>();
    const isSlower = async (queryid: number, since?: Date) => {
      let window = hourBefore;
      if (since) {
        const hour = before.get(since.getTime()) ?? hourTo(quarterBefore(since));
        before.set(since.getTime(), hour);
        window = await hour;
      }
      const now = recent.queries.get(queryid);
      if (!now || recent.coveredMinutes <= 0 || window.coveredMinutes <= 0) return false;
      return describeChange(now, recent.coveredMinutes, window.queries.get(queryid), window.coveredMinutes).status === "slower";
    };
    const slower = (await compareWindows(monitoredDbId, recent, hourBefore, { sort: "change", limit: 100 }))
      .filter((q) => q.change?.status === "slower")
      .slice(0, 20);

    if (slower.length > 0) {
      log.info({ monitoredDbId, count: slower.length }, "Auto-trigger: queries slower than in the hour before");
    }
    return { queries: slower.map(({ queryid, queryText }) => ({ queryid, queryText })), isSlower };
  } catch (err) {
    log.warn({ err }, "Failed to find regression trigger queries");
    return { queries: [], isSlower: async () => false };
  }
}

/**
 * Find queries that have prior plan snapshots flagged with seq_scan_large_table.
 * These should be re-captured to check if the seq scan persists.
 */
async function findSeqScanFlaggedQueries(
  monitoredDbId: string,
  latestCapturedAt: Date,
  log: FastifyBaseLogger
): Promise<Array<{ queryid: number; queryText: string }>> {
  try {
    // Find queryids that had seq_scan_large_table in their latest plan snapshot
    const flaggedRows = await db.execute(sql`
      SELECT latest.queryid, qs.query_text
      FROM (
        SELECT DISTINCT ON (queryid) queryid, plan_flags
        FROM query_plan_snapshots
        WHERE monitored_db_id = ${monitoredDbId}
        ORDER BY queryid, captured_at DESC
      ) latest
      JOIN query_stats qs
        ON qs.queryid = latest.queryid
        AND qs.monitored_db_id = ${monitoredDbId}
        AND qs.captured_at = ${latestCapturedAt.toISOString()}::timestamptz
      WHERE latest.plan_flags->>'seq_scan_large_table' = 'true'
      LIMIT 20
    `);

    const results = flaggedRows as unknown as Array<{
      queryid: string | number;
      query_text: string;
    }>;

    if (results.length > 0) {
      log.info(
        { monitoredDbId, count: results.length },
        "Auto-trigger: queries with seq_scan_large_table flag"
      );
    }

    return results.map((r) => ({
      queryid: typeof r.queryid === "string" ? parseInt(r.queryid, 10) : r.queryid,
      queryText: r.query_text,
    }));
  } catch (err) {
    log.warn({ err }, "Failed to find seq scan flagged queries");
    return [];
  }
}
