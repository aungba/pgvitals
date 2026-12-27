import { describe, expect, it } from "vitest";
import type { Autovacuum } from "../src/app/lib/api";
import { attention, formatGrowth, replicaTone, slotTone, toLines, vacuumSql, vacuumTone, xidTone, type HealthData } from "../src/app/lib/health";
import { autovacuum, health, healthTables, replicas, slots } from "../e2e/helpers/health-data";

describe("vacuum", () => {
  it.each([
    [0, 0, null], // never vacuumed, and nothing to do
    [900, 90, null], // few rows
    [500_000, 10, null], // many, but a small part
    [5000, 25, "warning"],
    [5000, 90, "warning"], // a small table is never critical
    [50_000, 45, "critical"],
  ])("%s dead rows, %s%%", (nDeadTup, deadTupRatio, tone) => {
    expect(vacuumTone({ nDeadTup, deadTupRatio })).toBe(tone);
  });
  it("quotes names in SQL", () => {
    expect(vacuumSql({ schemaName: "Shop", tableName: 'a"b' })).toBe('VACUUM (ANALYZE) "Shop"."a""b";');
  });
});

it.each([
  [190e6, 200e6, null], // normal: autovacuum hasn't started yet
  [600e6, 200e6, "warning"],
  [1.1e9, 1e9, null], // a higher setting makes higher ages normal
  [1.6e9, 1.5e9, "critical"],
  [null, null, null],
])("transaction ID age %s with autovacuum at %s", (age, freeze, tone) => {
  expect(xidTone(age, freeze)).toBe(tone);
});

it("replicas and slots", () => {
  expect(replicaTone({ replicationState: "catchup", timeLagSeconds: null })).toBe("critical");
  expect(replicaTone({ replicationState: "streaming", timeLagSeconds: 30 })).toBe("warning");
  expect(replicaTone({ replicationState: "streaming", timeLagSeconds: null })).toBeNull();
  const slot = { active: true, walStatus: "reserved", retainedBytes: 0, conflicting: false };
  expect(slotTone(slot)).toBeNull();
  expect(slotTone({ ...slot, active: false })).toBe("warning");
  expect(slotTone({ ...slot, walStatus: "lost" })).toBe("critical");
});

describe("what needs attention", () => {
  const good = (): HealthData => ({
    health: { ...health(), day: { ...health().day, deadlocks: 0 } }, tables: [], autovacuum: { ...autovacuum(), waiting: [] }, replicas: [], slots: [],
  });
  const keys = (change: Partial<HealthData>) => attention({ ...good(), ...change }).map((i) => i.key);
  const withCurrent = (values: object, day: object = {}) => {
    const { health: h } = good();
    return { health: { ...h!, current: { ...h!.current!, ...values }, day: { ...h!.day, ...day } } };
  };

  it("is nothing when all is well, or nothing is known", () => {
    expect(keys({})).toEqual([]);
    expect(attention({})).toEqual([]);
  });

  it("puts critical problems first, and links to them", () => {
    const items = attention({ health: health(), tables: healthTables().tables, autovacuum: autovacuum(), replicas: replicas().replicas, slots: slots().slots });
    expect(items.map((i) => `${i.tone} ${i.key}`)).toEqual([
      "critical dead", "critical slot old_warehouse", "warning bloat", "warning replica r2", "warning deadlocks",
    ]);
    expect(items[0]).toMatchObject({ title: "orders needs a vacuum", link: { path: "/health?tab=vacuum&table=public.orders" } });
  });

  it.each<[string, Partial<HealthData>]>([
    ["old", withCurrent({ capturedAt: "2026-01-01T00:00:00Z" })],
    ["archive", withCurrent({ archiveFailing: true })],
    ["cache", withCurrent({ cacheHitRatio: 82 })],
    ["xid", withCurrent({ xidAge: 1.6e9, xidPercentUsed: 74.5 })],
    ["checkpoints", withCurrent({}, { checkpointsRequested: 20, checkpointsTimed: 10 })],
    ["autovacuum", { autovacuum: { ...autovacuum(), enabled: false } }],
    ["workers", { autovacuum: { ...autovacuum(), maxWorkers: 1 } }],
  ])("%s", (key, change) => {
    expect(keys(change)).toEqual([key]);
  });

  it("doesn't call a few early checkpoints, or hidden workers, a problem", () => {
    expect(keys(withCurrent({}, { checkpointsRequested: 3, checkpointsTimed: 0 }))).toEqual([]);
    expect(keys({ autovacuum: { ...autovacuum(), running: null } as Autovacuum })).toEqual([]);
  });
});

it("shows growth per day", () => {
  expect(formatGrowth(1536)).toBe("+1.5 KB/day");
  expect(formatGrowth(-2048)).toBe("−2.0 KB/day");
  expect(formatGrowth(0.2)).toBe("0 B/day");
});

it("draws one line per replica, the slowest first", () => {
  const at = (minute: number, replicaName: string, timeLagSeconds: number | null, byteLag = 0) =>
    ({ capturedAt: new Date(minute * 60_000).toISOString(), replicaName, timeLagSeconds, byteLag });
  const { names, points } = toLines([at(1, "a", 1), at(1, "b", 9), at(2, "a", null), at(2, "b", null, 500)]);
  expect(names).toEqual(["b", "a"]);
  expect(points.map((p) => p.lags)).toEqual([{ a: 1, b: 9 }, { a: 0, b: null }]);
});
