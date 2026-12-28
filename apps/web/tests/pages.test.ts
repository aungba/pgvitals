import { describe, expect, it } from "vitest";
import { toStats, valueAt } from "../src/app/components/now/stats";
import type { Alert, DatabaseSummary, Session, Snapshot, Trends } from "../src/app/lib/api";
import { busiest, isFarBelow, toConnectionPoints, toTimePoints } from "../src/app/lib/connectionHistory";
import { sortRows, statusOf, toRows } from "../src/app/lib/fleet";
import { formatAge, formatBytes, formatDuration, formatMs, formatNumber } from "../src/app/lib/format";
import { toMarks } from "../src/app/lib/timeMarks";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const MINUTE = 60_000;
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * MINUTE).toISOString();

describe("numbers as text", () => {
  it("formats durations, ages, sizes and times", () => {
    expect([42, 60, 372, 7200, 7300, 90_000].map(formatDuration)).toEqual(["42s", "1m", "6m 12s", "2h", "2h 1m", "1d 1h"]);
    expect([5_000, 6 * MINUTE, 200 * MINUTE, 3 * 1440 * MINUTE].map(formatAge)).toEqual(["under 1 min", "6 min", "3 hr", "3 days"]);
    expect([0, 512, 1536, 200 * 1024 ** 2, -2048].map(formatBytes)).toEqual(["0 B", "512 B", "1.5 KB", "200 MB", "−2.0 KB"]);
    expect([0, 0.004, 0.45, 0.977, 0.999, 10, 250, 2500, 90_000, 9_000_000].map(formatMs)).toEqual(["0.0 ms", "<0.01 ms", "0.45 ms", "0.98 ms", "1.0 ms", "10.0 ms", "250 ms", "2.50 s", "1.5 min", "2.5 h"]);
    expect([0, 0.423, 8.34, 184].map(formatNumber)).toEqual(["0", "0.42", "8.3", "184"]);
  });
});

const summary = (name: string, more: Partial<DatabaseSummary> = {}): DatabaseSummary => ({
  id: name, name, environment: "production", updatedAt: iso(0), stale: false, connections: { used: 10, max: 100, percent: 10 },
  history: [], cacheHitRatio: 99, dbSizeBytes: 1, replicaLagSeconds: null, since: null, problems: [], ...more,
});
const issue = (severity: "warning" | "critical", slot: string) => ({
  id: slot, type: "wal_retention_risk", severity, title: null, description: null, details: { slot_name: slot }, since: null,
});

describe("all databases", () => {
  const rows = toRows([
    summary("healthy"), summary("busy", { connections: { used: 70, max: 100, percent: 70 } }),
    summary("warned", { problems: [issue("warning", "a"), issue("warning", "b")] }),
    summary("broken", { problems: [issue("critical", "a"), issue("warning", "b")] }),
    summary("silent", { stale: true, updatedAt: iso(12) }),
    summary("new", { updatedAt: null, connections: null, cacheHitRatio: null }),
  ]);
  const names = (list: typeof rows) => list.map((r) => r.name);

  it("puts the ones to look at first", () => {
    expect(names(sortRows(rows, "status", true))).toEqual(["silent", "broken", "warned", "busy", "healthy", "new"]);
  });

  it("says what is wrong", () => {
    expect(Object.fromEntries(rows.map((r) => [r.name, statusOf(r, NOW).label]))).toEqual({
      healthy: "Healthy", busy: "Healthy", warned: "2 warning", broken: "1 critical, 1 warning", silent: "No data for 12 min", new: "Waiting for data",
    });
  });

  it("keeps databases without a value last in both directions", () => {
    expect(names(sortRows(rows, "connections", true))[0]).toBe("busy");
    expect(names(sortRows(rows, "connections", true)).at(-1)).toBe("new");
    expect(names(sortRows(rows, "connections", false)).at(-1)).toBe("new");
    expect(names(sortRows(rows, "name", false))[0]).toBe("broken");
  });
});

const snapshot = (minutesAgo: number, more: Partial<Snapshot> = {}): Snapshot => ({
  id: String(minutesAgo), databaseId: "db", connectionCount: 20, activeCount: 5, idleCount: 10, idleInTxnCount: 3, idleInTxnAbortedCount: 2,
  maxConnections: 100, timestamp: iso(minutesAgo), serverConnectionCount: 50, peakConnectionCount: 60, ...more,
});

describe("the history of connections", () => {
  // The API sends the newest first
  const list = [snapshot(0), snapshot(1), snapshot(2, { peakConnectionCount: 90 }), snapshot(30), snapshot(31)];

  it("uses the peak for the time bar, in the order of time", () => {
    const points = toTimePoints(list);
    expect(points.map((p) => p.percent)).toEqual([60, 60, 90, 60, 60]);
    expect(points[0].at).toBeLessThan(points[4].at);
    expect(toTimePoints([snapshot(0, { maxConnections: 0 })])[0].percent).toBe(0);
  });

  it("splits the chart into layers and leaves a gap where checks are missing", () => {
    const points = toConnectionPoints(list);
    expect(points).toHaveLength(6);
    expect(points[0]).toMatchObject({ active: 5, open: 5, idle: 10, elsewhere: 30 });
    expect(points[2]).toMatchObject({ active: null, elsewhere: null });
  });

  it("finds the busiest moment", () => {
    expect(busiest(list)!.id).toBe("2");
    expect(busiest([])).toBeNull();
  });
});

describe("marks on the time bar", () => {
  const alert = (id: string, alertType: string, minutesAgo: number, details = {}) =>
    ({ id, alertType, severity: "warning", rootCauseHint: null, details, firedAt: iso(minutesAgo) }) as unknown as Alert;

  it("makes one mark of alerts of a kind that fired together", () => {
    const window = { from: NOW - 60 * MINUTE, to: NOW };
    const marks = toMarks(
      [...Array(47)].map((_, i) => alert(`i${i}`, "idle_in_transaction", 10, { pid: i, application_name: "api" })).concat(alert("p", "pool_exhaustion", 10), alert("q", "idle_in_transaction", 40)),
      window
    );
    expect(marks.map((m) => m.label)).toEqual(["api leaves transactions open", "A connection pool is full", "Unknown application left a transaction open"]);
  });
});

describe("tiles", () => {
  const point = (minutesAgo: number, more: Partial<Trends["points"][number]> = {}) => ({
    at: iso(minutesAgo), cacheHitRatio: 99, commitsPerSecond: 10, dbSizeBytes: 1, replicaLagSeconds: null, ...more,
  });
  const stats = (trends?: Trends, sessions: Session[] = []) =>
    Object.fromEntries(toStats({ dbId: "db", sessions, health: null, trends, moment: NOW, range: "24h" }).map((s) => [s.label, s]));

  it("takes a value of the moment, not of the end of the range", () => {
    const points = [point(30, { commitsPerSecond: 1 }), point(20, { commitsPerSecond: 2 }), point(10, { commitsPerSecond: null }), point(0, { commitsPerSecond: 4 })];
    expect(valueAt(points, "commitsPerSecond", NOW - 20 * MINUTE)).toBe(2);
    expect(valueAt(points, "commitsPerSecond", NOW - 10 * MINUTE)).toBe(2);
    expect(valueAt(points, "commitsPerSecond", NOW)).toBe(4);
    expect(valueAt([], "commitsPerSecond", NOW)).toBeNull();
  });

  it("shows replica lag only with replicas, and deadlocks as a link only when there are any", () => {
    const none = stats({ points: [point(0)], totals: { deadlocks: 0, tempFileBytes: 0, sizeChangeBytes: 0 } });
    expect(none["Replica lag"]).toBeUndefined();
    expect(none.Deadlocks).toMatchObject({ value: "0", tone: undefined, href: undefined });
    const some = stats({ points: [point(0, { replicaLagSeconds: 45 })], totals: { deadlocks: 2, tempFileBytes: 0, sizeChangeBytes: 2048 } });
    expect(some["Replica lag"]).toMatchObject({ value: "45s", tone: "warning" });
    expect(some.Deadlocks).toMatchObject({ value: "2", tone: "warning", href: "/databases/db/logs?filter=deadlock" });
    expect(some["Database size"].note).toBe("+2.0 KB");
  });

  it("shows a dash, not zero, for what isn't known", () => {
    expect(stats().Deadlocks.value).toBe("–");
    expect(stats()["Cache hit"].value).toBe("–");
    expect(stats()["Idle transaction"].value).toBe("None");
  });
});

it("a chart keeps its limit from a quarter of it on", () => {
  expect([isFarBelow(24, 100), isFarBelow(25, 100), isFarBelow(21, 3421), isFarBelow(0, 100)]).toEqual([true, false, true, false]);
});
