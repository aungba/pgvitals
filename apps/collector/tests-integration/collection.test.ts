import { desc, eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  alertRules, alerts, db, logInsights, queryPlanSnapshots, queryStats, rootCauseHints, sessionsSnapshot,
} from "@pgvitals/db";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { evaluateAlerts, evaluateHintsForDb } from "../src/alerting/engine.js";
import { collectSnapshot } from "../src/collector/connection-collector.js";
import { collectLogInsights } from "../src/collector/log-insights-collector.js";
import { collectPlanSnapshots } from "../src/collector/plan-regression-collector.js";
import { collectPoolerStats } from "../src/collector/pooler-collector.js";
import { collectQueryStats } from "../src/collector/query-stats-collector.js";
import { collectReplicationLag } from "../src/collector/replication-collector.js";
import { collectReplicationSlots } from "../src/collector/replication-slot-collector.js";
import { evaluateRules } from "../src/collector/rules-engine.js";
import { globalClientPool } from "../src/lib/client-pool.js";
import { addMonitoredDb, createOrg, log, orgIds, removeCreatedOrgs } from "./helpers.js";

const target = postgres(TARGET_DB_URL, { max: 1, onnotice: () => {} });
let before: Set<string>;
let orgId: string;
let dbId: string;

beforeAll(async () => {
  before = await orgIds();
  orgId = (await createOrg("Collection")).id;
});

beforeEach(async () => {
  dbId = await addMonitoredDb(orgId, TARGET_DB_URL);
  await target`SELECT pg_stat_statements_reset()`;
});

afterAll(async () => {
  await removeCreatedOrgs(before);
  await target.end();
  await globalClientPool.closeAll();
});

const storedQueries = async () =>
  (await db.select({ q: queryStats.queryText }).from(queryStats).where(eq(queryStats.monitoredDbId, dbId))).map((r) => r.q);

describe("query stats", () => {
  it("only include the monitored database", async () => {
    const url = new URL(TARGET_DB_URL);
    url.pathname = "/postgres";
    const other = postgres(url.href, { max: 1 });
    await other`SELECT 1 AS from_another_database`;
    await other.end();
    await target`SELECT 1 AS from_this_database`;

    await collectQueryStats(dbId, log);
    const queries = (await storedQueries()).join("\n");
    expect(queries).toContain("from_this_database");
    expect(queries).not.toContain("from_another_database");
  });

  it("mask passwords in utility statements", async () => {
    await target.unsafe("CREATE ROLE masked_role PASSWORD 'hunter2secret'");
    await target.unsafe("DROP ROLE masked_role");
    await collectQueryStats(dbId, log);
    const queries = (await storedQueries()).join("\n");
    expect(queries).toContain("CREATE ROLE masked_role PASSWORD $1");
    expect(queries).not.toContain("hunter2secret");
  });
});

it("hints, alerts and log insights never contain query values", async () => {
  await target.unsafe(`
    DROP TABLE IF EXISTS mask_test;
    CREATE TABLE mask_test (id int PRIMARY KEY, email text);
    INSERT INTO mask_test VALUES (1, 'x')`);
  await db.insert(alertRules).values({ monitoredDbId: dbId, alertType: "lock_queue_storm", thresholdValue: 1 });
  const clients = Array.from({ length: 5 }, () => postgres(TARGET_DB_URL, { max: 1 }));
  const [blocker, ...blocked] = clients;
  try {
    await blocker.unsafe("BEGIN");
    await blocker.unsafe("UPDATE mask_test SET email = 'jane.secret@example.com' WHERE id = 1");
    const waiting = blocked.map((c) =>
      c.unsafe("UPDATE mask_test SET email = 'jane.secret@example.com' WHERE id = 1").execute()
    );
    await expect
      .poll(async () => (await target`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'`).length)
      .toBe(4);

    const result = await collectSnapshot(dbId, log);
    await evaluateAlerts(result, await evaluateRules(result, log), log);
    await collectLogInsights(dbId, log);
    await blocker.unsafe("ROLLBACK");
    await Promise.all(waiting);

    const hints = await db.select().from(rootCauseHints).where(eq(rootCauseHints.monitoredDbId, dbId));
    expect(hints.map((h) => h.ruleType)).toEqual(
      expect.arrayContaining(["lock_queue_storm", "micro_query_lock_storm"])
    );
    const fired = await db.select().from(alerts).where(eq(alerts.monitoredDbId, dbId));
    expect(fired).not.toHaveLength(0);
    expect(hints.find((h) => h.ruleType === "micro_query_lock_storm")).toMatchObject({ severity: "warning", metadata: { lock_waiting_sessions: 4 } });
    const insights = await db.select().from(logInsights).where(eq(logInsights.monitoredDbId, dbId));
    expect(insights.map((i) => i.sampleQuery).join()).toContain("UPDATE mask_test SET email = $1");
    const sessions = await db.select().from(sessionsSnapshot).where(eq(sessionsSnapshot.monitoredDbId, dbId));

    const stored = JSON.stringify([hints, fired, insights, sessions]);
    expect(stored).toContain("UPDATE mask_test SET email = $1");
    expect(stored).not.toContain("jane.secret");
  } finally {
    await Promise.all(clients.map((c) => c.end()));
    await target`DROP TABLE mask_test`;
  }
});

describe("plan captures", () => {
  const QUERY = "SELECT email FROM plan_test WHERE id = $1";
  const FILLER = 25;

  /** One row per query. `mean` is the average in that check; the all-time average never moves. The filler takes the whole top 20, so `queries` need another reason to be captured. */
  async function saveStats(minutesAgo: number, queries: Array<{ queryid: number; text?: string; mean?: number; user?: number }>) {
    // One time for all rows, or they'd count as several checks
    const now = Date.now();
    const row = (queryid: number, queryText: string, mean: number, totalTimeMs: number) => ({
      monitoredDbId: dbId, capturedAt: new Date(now - minutesAgo * 60_000), queryid, queryText,
      calls: 1e6, totalTimeMs, meanTimeMs: 1, maxTimeMs: 1, minTimeMs: 1, rowsReturned: 1,
      sharedBlksHit: 1, sharedBlksRead: 0, tempBlksWritten: 0, pctOfTotalTime: 1,
      periodStartedAt: new Date(now - (minutesAgo + 5) * 60_000), periodCalls: 100, periodTimeMs: mean * 100,
    });
    await db.insert(queryStats).values([
      ...Array.from({ length: FILLER }, (_, i) => row(1000 + i, `SELECT ${i}`, 1, 1e6)),
      ...queries.map((q) => row(q.queryid, q.text ?? QUERY, q.mean ?? 1, 1)),
    ]);
  }
  const captured = async (queryid: number) =>
    (await db.select().from(queryPlanSnapshots).where(eq(queryPlanSnapshots.monitoredDbId, dbId))
      .orderBy(desc(queryPlanSnapshots.capturedAt))).filter((p) => p.queryid === queryid);
  const savePlan = (queryid: number, minutesAgo: number, values = {}) =>
    db.insert(queryPlanSnapshots).values({
      monitoredDbId: dbId, queryid, capturedAt: new Date(Date.now() - minutesAgo * 60_000),
      planShapeHash: "old", topNodeType: "Index Scan", estimatedCost: 8, ...values,
    });
  const openAlerts = async () =>
    (await db.select().from(alerts).where(eq(alerts.monitoredDbId, dbId))).filter((a) => !a.resolvedAt);
  /** What the scheduler does. */
  async function runCheck() {
    const plans = await collectPlanSnapshots(dbId, log);
    if (plans) await evaluateHintsForDb(dbId, plans.hints, log, { source: "plans", keepOpen: plans.unchecked });
    return plans;
  }

  beforeAll(async () => {
    await target.unsafe(`
      DROP TABLE IF EXISTS plan_test;
      CREATE TABLE plan_test (id int, email text);
      INSERT INTO plan_test SELECT i, 'user' || i FROM generate_series(1, 20000) i;
      CREATE INDEX plan_test_id ON plan_test (id);
      ANALYZE plan_test`);
  });
  beforeEach(async () => {
    await db.insert(alertRules).values({ monitoredDbId: dbId, alertType: "plan_regression", thresholdValue: 1 });
  });
  afterAll(async () => {
    await target`DROP TABLE plan_test`;
  });

  it("happen for a query that got over 30% slower", async () => {
    await saveStats(20, [{ queryid: 1 }, { queryid: 2 }]);
    await saveStats(0, [{ queryid: 1, mean: 2 }, { queryid: 2, mean: 1.1 }]);
    await collectPlanSnapshots(dbId, log);
    expect(await captured(1)).toHaveLength(1);
    expect(await captured(2)).toHaveLength(0);
  });

  it("happen for a query whose latest plan scans a large table", async () => {
    const seqScan = { planFlags: { seq_scan_large_table: true } };
    await savePlan(1, 5, seqScan);
    await savePlan(2, 10, seqScan);
    await savePlan(2, 5); // fixed since
    await saveStats(0, [{ queryid: 1 }, { queryid: 2 }]);
    await collectPlanSnapshots(dbId, log);
    expect(await captured(1)).toHaveLength(2);
    expect(await captured(2)).toHaveLength(2);
  });

  it("keep a regression alert open until the plan recovers", async () => {
    const text = "SELECT email FROM plan_test WHERE id = $1 AND id > 0";
    await savePlan(1, 5);
    await saveStats(20, [{ queryid: 1, text }]);
    await saveStats(0, [{ queryid: 1, text, mean: 5 }]);

    await target`DROP INDEX plan_test_id`;
    try {
      await runCheck();
      expect(await openAlerts()).toHaveLength(1);

      // No longer slower than before, and the plan is the same as last time, but still bad
      await saveStats(-20, [{ queryid: 1, text }]);
      await runCheck();
      expect(await captured(1)).toHaveLength(3);
      expect(await openAlerts()).toHaveLength(1);

      // The plan can't be captured
      await saveStats(-21, [{ queryid: 1, text: "SELECT nope FROM missing_table" }]);
      await runCheck();
      expect(await openAlerts()).toHaveLength(1);
    } finally {
      await target`CREATE INDEX plan_test_id ON plan_test (id)`;
      await target`ANALYZE plan_test`;
    }
    await saveStats(-22, [{ queryid: 1, text }]);
    await runCheck();
    expect(await openAlerts()).toHaveLength(0);
  });

  it("accept a regression as normal after a day", async () => {
    await savePlan(1, 5, { planShapeHash: "x", topNodeType: "Index Scan", estimatedCost: 1 });
    await saveStats(20, [{ queryid: 1 }]);
    await saveStats(0, [{ queryid: 1, mean: 5 }]);
    await runCheck();
    expect(await openAlerts()).toHaveLength(1);
    await db.update(alerts).set({ firedAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(alerts.monitoredDbId, dbId));
    await runCheck();
    expect(await openAlerts()).toHaveLength(0);
  });

  it("the same plan with a higher estimate is no problem, unless the query got slower", async () => {
    await saveStats(20, [{ queryid: 1 }]);
    await saveStats(0, [{ queryid: 1, mean: 5 }]);
    await collectPlanSnapshots(dbId, log);
    const [{ planJson, planShapeHash, topNodeType, estimatedCost }] = await captured(1);
    await db.delete(queryPlanSnapshots).where(eq(queryPlanSnapshots.monitoredDbId, dbId));
    // The same steps, once with half the cost
    await savePlan(1, 5, { planJson, planShapeHash, topNodeType, estimatedCost: estimatedCost! / 2 });
    await runCheck();
    expect(await openAlerts()).toHaveLength(1);

    // As fast as before again: over, although the estimate stays high
    await saveStats(-20, [{ queryid: 1 }]);
    await runCheck();
    expect(await openAlerts()).toHaveLength(0);
    await db.delete(queryPlanSnapshots).where(eq(queryPlanSnapshots.monitoredDbId, dbId));
    await savePlan(1, 5, { planJson, planShapeHash, topNodeType, estimatedCost: estimatedCost! / 2 });
    await saveStats(-21, [{ queryid: 1 }]);
    expect((await collectPlanSnapshots(dbId, log))?.hints).toEqual([]);
  });

  it("capture a query run by two database users only once", async () => {
    await saveStats(20, [{ queryid: 1 }]);
    await saveStats(0, [{ queryid: 1, mean: 5 }, { queryid: 1, mean: 6 }]);
    await savePlan(1, 5, { estimatedCost: 1 });
    const plans = await collectPlanSnapshots(dbId, log);
    expect(await captured(1)).toHaveLength(2);
    expect(plans?.hints).toHaveLength(1);
  });
});

it("a check that couldn't run says so instead of reporting no problems", async () => {
  const unreachable = await addMonitoredDb(orgId, "postgresql://e2e:e2e@127.0.0.1:1/none", true);
  expect(await collectReplicationLag(unreachable, log)).toBeNull();
  expect(await collectReplicationSlots(unreachable, log)).toBeNull();
  expect(await collectPoolerStats(unreachable, log)).toBeNull();

  expect(await collectReplicationLag(dbId, log)).toEqual([]);
  expect(await collectPoolerStats(dbId, log)).toEqual([]);
});
