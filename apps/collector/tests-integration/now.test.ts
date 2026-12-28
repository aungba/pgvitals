import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  alerts, db, dbHealthSnapshots, queryStats, replicationSnapshots, rootCauseHints, sessionsSnapshot, snapshots,
  type organizations,
} from "@pgvitals/db";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { closeRedis } from "../src/lib/redis.js";
import routes from "../src/routes/index.js";
import { addMonitoredDb, as, buildApp, createOrg, createUser, orgIds, removeCreatedOrgs } from "./helpers.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const ago = (ms: number) => new Date(Date.now() - ms);

let before: Set<string>;
let app: FastifyInstance;
let dbId: string;
let headers: Record<string, string>;

async function signUp(values: Partial<typeof organizations.$inferInsert> = {}) {
  const org = await createOrg("Now", values);
  await createUser({ orgId: org.id, email: `${org.id}@example.com`, clerkUserId: `user_${org.id}`, role: "owner" });
  dbId = await addMonitoredDb(org.id, TARGET_DB_URL);
  headers = as(`user_${org.id}`);
}
beforeAll(async () => {
  before = await orgIds();
  app = await buildApp(routes);
});
beforeEach(() => signUp());
afterAll(async () => {
  await app.close();
  await removeCreatedOrgs(before);
  await closeRedis();
});

const get = async (path: string, params: Record<string, string | Date> = {}) => {
  const text = Object.entries(params).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]);
  const res = await app.inject({ url: `/api/databases/${dbId}/${path}?${new URLSearchParams(text)}`, headers });
  return { status: res.statusCode, ...res.json() };
};
async function addSnapshot(timestamp: Date, values: Partial<typeof snapshots.$inferInsert> = {}, pids: number[] = []) {
  const [row] = await db
    .insert(snapshots)
    .values({
      monitoredDbId: dbId, timestamp, connectionCount: 20, activeCount: 5, idleCount: 15, idleInTxnCount: 0,
      maxConnections: 100, ...values,
    })
    .returning();
  if (pids.length) {
    await db.insert(sessionsSnapshot).values(
      pids.map((pid) => ({ snapshotId: row.id, monitoredDbId: dbId, timestamp, pid, state: "active", stateDurationSeconds: 1 }))
    );
  }
  return row;
}
const addHint = (snapshotId: string, ruleType: string, metadata: object, severity = "warning") =>
  db.insert(rootCauseHints).values({ snapshotId, monitoredDbId: dbId, ruleType, severity, title: ruleType, description: "d", metadata });

describe("a past moment", () => {
  it("shows the nearest snapshot, the same in the overview and the sessions", async () => {
    await addSnapshot(ago(62 * MINUTE), { connectionCount: 11 }, [11]);
    const nearest = await addSnapshot(ago(59 * MINUTE), { connectionCount: 12, serverConnectionCount: 50 }, [12]);
    await addSnapshot(ago(5000), {}, [99]);
    const at = ago(60 * MINUTE);

    const overview = await get("overview", { at });
    expect(overview.snapshot).toMatchObject({ id: nearest.id, connectionCount: 12 });
    expect(overview.utilization).toEqual({ percent: 50, connectionCount: 50, maxConnections: 100 });
    const sessions = await get("sessions", { timestamp: at });
    expect(sessions).toMatchObject({ snapshotId: nearest.id, sessions: [{ pid: 12 }] });
  });

  it("without data nearby has none, instead of today's", async () => {
    await addSnapshot(ago(5000), {}, [99]);
    const at = ago(60 * MINUTE);
    expect(await get("overview", { at })).toMatchObject({ snapshot: null, utilization: null, stale: false, problems: [] });
    expect(await get("sessions", { timestamp: at })).toMatchObject({ snapshotId: null, sessions: [] });
  });

  it("without connections has no sessions, instead of a neighbour's", async () => {
    await addSnapshot(ago(61 * MINUTE), {}, [1]);
    const empty = await addSnapshot(ago(60 * MINUTE), { connectionCount: 0 });
    expect(await get("sessions", { snapshotId: empty.id })).toMatchObject({ snapshotId: empty.id, sessions: [] });
  });

  it("refuses something that isn't a date", async () => {
    expect((await get("overview", { at: "soon" })).status).toBe(400);
    expect((await get("sessions", { timestamp: "soon" })).status).toBe(400);
    expect((await get("trends")).status).toBe(400);
    expect((await get("alerts", { from: "soon" })).status).toBe(400);
  });
});

describe("a high share of rollbacks", () => {
  /** A check every 5 minutes, from `start` minutes ago. */
  const checks = (start: number, count: number, commits: number, rollbacks: number) =>
    db.insert(dbHealthSnapshots).values(Array.from({ length: count }, (_, i) => ({
      monitoredDbId: dbId, capturedAt: ago((start - i * 5) * MINUTE), xactCommit: 1000 + i * commits, xactRollback: 1000 + i * rollbacks,
    })));

  it("is noted for the hour before the moment", async () => {
    await checks(299, 12, 850, 150);
    expect((await get("overview")).rollbacks).toBeNull();
    expect((await get("overview", { at: ago(240 * MINUTE) })).rollbacks).toEqual({ percent: 15, count: 11 * 150 });
    expect((await get("overview", { at: ago(400 * MINUTE) })).rollbacks).toBeNull();
  });

  it("isn't noted when it is small, or only a few in total", async () => {
    await checks(55, 11, 950, 50);
    expect((await get("overview")).rollbacks).toBeNull();
    await signUp();
    await checks(55, 11, 10, 40);
    expect((await get("overview")).rollbacks).toBeNull();
  });
});

describe("problems", () => {
  const alert = (values: object) =>
    db.insert(alerts).values({
      monitoredDbId: dbId, alertType: "idle_in_transaction", severity: "warning", fingerprint: `idle_in_txn:${dbId}:7`,
      details: { pid: 7, duration_seconds: 300 }, rootCauseHint: "when it fired", firedAt: ago(20 * MINUTE), ...values,
    });

  it("are open alerts with the newest measurements, and hints without an alert", async () => {
    await alert({});
    const { id } = await addSnapshot(ago(5000));
    await addHint(id, "idle_in_transaction_long", { pid: 7, duration_seconds: 1500 });
    await addHint(id, "micro_query_lock_storm", { concurrent_sessions: 5 }, "critical");
    const { problems } = await get("overview");
    expect(problems).toMatchObject([
      { type: "micro_query_lock_storm", severity: "critical", since: null },
      { type: "idle_in_transaction", details: { duration_seconds: 1500 }, since: expect.any(String) },
    ]);
  });

  it("follow the chosen moment", async () => {
    await alert({ resolvedAt: ago(10 * MINUTE) });
    for (const minutes of [25, 15, 5, 0.1]) await addSnapshot(ago(minutes * MINUTE));
    const count = async (minutes: number) => (await get("overview", { at: ago(minutes * MINUTE) })).problems.length;
    expect([await count(25), await count(15), await count(5)]).toEqual([0, 1, 0]);
    expect((await get("overview")).problems).toEqual([]);
  });

  it("don't come from old snapshots once collection stops, but its alert stays", async () => {
    const { id } = await addSnapshot(ago(12 * MINUTE));
    await addHint(id, "connection_hog", { application_name: "api" });
    await alert({ alertType: "monitoring_failure", severity: "critical", fingerprint: `monitor_fail:${dbId}` });
    const overview = await get("overview");
    expect(overview).toMatchObject({ stale: true, problems: [{ type: "monitoring_failure" }] });
  });

  it("alerts can be listed for a period", async () => {
    await alert({});
    await alert({ firedAt: ago(3 * DAY), resolvedAt: ago(2 * DAY), fingerprint: "old" });
    expect((await get("alerts", { from: ago(DAY) })).alerts).toHaveLength(1);
    expect((await get("alerts", { from: ago(4 * DAY), to: ago(DAY) })).alerts).toMatchObject([{ fingerprint: "old" }]);
    expect((await get("alerts", { status: "resolved" })).alerts).toHaveLength(1);
  });
});

it("the first check is known, so that charts can start there", async () => {
  expect((await get("overview")).firstCheckAt).toBeNull();
  const { timestamp } = await addSnapshot(ago(90 * MINUTE));
  await addSnapshot(ago(5000));
  expect((await get("overview")).firstCheckAt).toBe(timestamp.toISOString());
  expect((await get("overview", { at: ago(5000) })).firstCheckAt).toBe(timestamp.toISOString());
});

describe("snapshots over time", () => {
  it("have the whole server's connections and the highest value of each step", async () => {
    const minute = Math.floor(ago(2 * 60 * MINUTE).getTime() / MINUTE) * MINUTE;
    await addSnapshot(new Date(minute), { serverConnectionCount: 30 });
    await addSnapshot(new Date(minute + 10_000), { serverConnectionCount: 90 });
    await addSnapshot(ago(20_000));
    const long = await get("snapshots", { from: ago(3 * 60 * MINUTE) });
    expect(long.snapshots.at(-1)).toMatchObject({ connectionCount: 20, serverConnectionCount: 60, peakConnectionCount: 90 });
    const short = await get("snapshots", { from: ago(30 * MINUTE) });
    expect(short.snapshots).toMatchObject([{ serverConnectionCount: 20, peakConnectionCount: 20 }]);
  });

  it("keep the fine steps of a range that got a few seconds longer on the way", async () => {
    const stepOf = async (hours: number) => {
      const { snapshots: points } = await get("snapshots", { from: ago(hours * 60 * MINUTE + 5000) });
      return (Date.parse(points[0].timestamp) - Date.parse(points[1].timestamp)) / MINUTE;
    };
    await db.insert(snapshots).values(
      Array.from({ length: 180 }, (_, i) => ({
        monitoredDbId: dbId, timestamp: ago((i + 1) * MINUTE / 2), connectionCount: 1, activeCount: 1, idleCount: 0,
        idleInTxnCount: 0, maxConnections: 100,
      }))
    );
    expect(await stepOf(1)).toBeCloseTo(0.5, 2);
    expect(await stepOf(6)).toBe(1);
    expect(await stepOf(24)).toBe(5);
  });

  it("reach back to the start of 90 days", async () => {
    await db.insert(snapshots).values(
      Array.from({ length: 90 * 12 }, (_, i) => ({
        monitoredDbId: dbId, timestamp: ago(i * 2 * 60 * MINUTE), connectionCount: 1, activeCount: 1, idleCount: 0,
        idleInTxnCount: 0, maxConnections: 100,
      }))
    );
    const { snapshots: points } = await get("snapshots", { from: ago(90 * DAY) });
    expect(Date.parse(points.at(-1).timestamp)).toBeLessThan(Date.now() - 89 * DAY);
  });
});

describe("trends", () => {
  const health = (minutes: number, values: Partial<typeof dbHealthSnapshots.$inferInsert>) =>
    db.insert(dbHealthSnapshots).values({ monitoredDbId: dbId, capturedAt: ago(minutes * MINUTE), ...values });

  it("count what happened in the period, also over a statistics reset", async () => {
    await health(200, { xactCommit: 0, deadlocksCount: 90, tempFileBytes: 0, dbSizeBytes: 1 });
    await health(50, { xactCommit: 1000, deadlocksCount: 100, tempFileBytes: 500, dbSizeBytes: 1000, cacheHitRatio: 99 });
    await health(45, { xactCommit: 4000, deadlocksCount: 102, tempFileBytes: 900, dbSizeBytes: 1500, cacheHitRatio: 97 });
    await health(5, { xactCommit: 240, deadlocksCount: 1, tempFileBytes: 10, dbSizeBytes: 1400, cacheHitRatio: 98 });
    await db.insert(replicationSnapshots).values(
      [1, 9].map((timeLagSeconds) => ({
        monitoredDbId: dbId, capturedAt: ago(5 * MINUTE), replicaName: `r${timeLagSeconds}`, replicationState: "streaming", timeLagSeconds,
      }))
    );
    const { points, totals } = await get("trends", { from: ago(60 * MINUTE) });
    expect(points).toHaveLength(12);
    expect(totals).toEqual({ deadlocks: 3, tempFileBytes: 410, sizeChangeBytes: 400 });
    const rates = points.map((p: any) => p.commitsPerSecond).filter((v: number | null) => v !== null);
    expect(rates[0]).toBeCloseTo(10, 0);
    expect(rates[1]).toBeCloseTo(0.1, 1);
    expect(points.at(-2) ?? points.at(-1)).toBeDefined();
    expect(Math.max(...points.map((p: any) => p.replicaLagSeconds ?? 0))).toBe(9);
    expect(points[5].cacheHitRatio).toBeNull();
  });

  it("have nothing to add up from a single check", async () => {
    await health(5, { xactCommit: 1000, deadlocksCount: 100 });
    const { totals } = await get("trends", { from: ago(60 * MINUTE) });
    expect(totals).toEqual({ deadlocks: null, tempFileBytes: null, sizeChangeBytes: null });
  });

  it("stop at the plan's history", async () => {
    await signUp({ planTier: "free" });
    expect((await get("trends", { from: ago(5 * DAY), to: ago(3 * DAY) })).status).toBe(400);
    const { points } = await get("trends", { from: ago(5 * DAY) });
    expect(Date.parse(points[0].at)).toBeGreaterThan(Date.now() - DAY);
  });
});

describe("the summary of all databases", () => {
  const summary = async () => (await app.inject({ url: "/api/databases/summary", headers })).json().databases;

  it("has each database's numbers, day and problems, and nobody else's", async () => {
    const theirs = dbId;
    await signUp();
    const { id } = await addSnapshot(ago(5000), { serverConnectionCount: 45 });
    await addSnapshot(ago(10 * 60 * MINUTE), { serverConnectionCount: 80 });
    await addHint(id, "connection_hog", { application_name: "api" });
    await db.insert(dbHealthSnapshots).values({ monitoredDbId: dbId, cacheHitRatio: 98.5, dbSizeBytes: 1234 });

    const list = await summary();
    expect(list.map((d: any) => d.id)).toEqual([dbId]);
    expect(list[0]).toMatchObject({
      name: "test-db", stale: false, connections: { used: 45, max: 100, percent: 45 }, cacheHitRatio: 98.5,
      dbSizeBytes: 1234, replicaLagSeconds: null, problems: [{ type: "connection_hog" }],
    });
    const { history } = list[0];
    expect(history).toHaveLength(48);
    expect(history.at(-1)).toBe(45);
    expect(Math.max(...history)).toBe(80);
    // It starts with the first check, 10 hours ago
    expect(history[0]).toBe(80);
    expect(Date.now() - Date.parse(list[0].since)).toBeCloseTo(10 * 60 * MINUTE, -4);
    expect(history.filter((v: number | null) => v === null)).toHaveLength(46);
    expect(JSON.stringify(list)).not.toContain(theirs);
  });

  it("says when a database has stopped or never started sending data", async () => {
    expect(await summary()).toMatchObject([{ updatedAt: null, stale: false, connections: null, problems: [] }]);
    await addSnapshot(ago(12 * MINUTE));
    expect(await summary()).toMatchObject([{ stale: true, updatedAt: expect.any(String) }]);
  });
});

it("a query's trend has its average in each step, and gaps where it didn't run", async () => {
  await db.insert(queryStats).values(
    [[50, 10], [20, 40]].map(([minutes, mean]) => ({
      monitoredDbId: dbId, capturedAt: ago(minutes * MINUTE), queryid: 5, queryText: "SELECT 1", calls: 10, totalTimeMs: 1,
      meanTimeMs: 1, maxTimeMs: 1, minTimeMs: 1, rowsReturned: 1, periodStartedAt: ago((minutes + 5) * MINUTE),
      periodCalls: 10, periodTimeMs: 10 * mean, periodRows: 1, periodBlksHit: 0, periodBlksRead: 0, periodTempBlksWritten: 0,
    }))
  );
  const { queries } = await get("queries", { from: ago(60 * MINUTE) });
  expect(queries[0].trend).toHaveLength(12);
  expect(queries[0].trend.filter((v: number | null) => v !== null)).toEqual([10, 40]);
});
