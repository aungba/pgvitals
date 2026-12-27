import { describe, expect, it } from "vitest";
import { busiest, diffReadings, type Counters, type Reading } from "../src/collector/query-counters.js";
import { describeChange } from "../src/collector/query-windows.js";

const counters = (calls: number, timeMs: number): Counters => ({
  calls, timeMs, rows: calls, blksHit: calls, blksRead: 0, tempBlksWritten: 0,
});
const reading = (at: number, entries: Record<string, Counters>): Reading => ({ at, counters: entries });
const GAP = 1000;

describe("diffReadings", () => {
  const before = reading(100, { a: counters(1000, 5000) });

  it("subtracts the earlier totals", () => {
    const period = diffReadings(before, reading(200, { a: counters(1010, 7000) }), GAP);
    expect(period?.get("a")).toEqual(counters(10, 2000));
  });
  it("counts a new statement from zero", () => {
    expect(diffReadings(before, reading(200, { b: counters(3, 30) }), GAP)?.get("b")).toEqual(counters(3, 30));
  });
  it("counts from zero after a reset", () => {
    expect(diffReadings(before, reading(200, { a: counters(4, 40) }), GAP)?.get("a")).toEqual(counters(4, 40));
  });
  it("says nothing without an earlier reading, after a long gap, or for a late reading", () => {
    const now = { a: counters(1010, 7000) };
    expect(diffReadings(null, reading(200, now), GAP)).toBeNull();
    expect(diffReadings(before, reading(100 + GAP + 1, now), GAP)).toBeNull();
    expect(diffReadings(before, reading(50, now), GAP)).toBeNull();
    expect(diffReadings(before, reading(100, now), GAP)).toBeNull();
  });
  it("lists the busiest statements, without the idle ones", () => {
    const period = new Map([["idle", counters(0, 0)], ["small", counters(9, 1)], ["big", counters(1, 9)]]);
    expect(busiest(period, 5)).toEqual(["big", "small"]);
    expect(busiest(period, 1)).toEqual(["big"]);
  });
});

describe("describeChange", () => {
  it("is slower from 30% on, and only with 5 calls on both sides", () => {
    const status = (calls: number, mean: number, prevCalls: number) =>
      describeChange(counters(calls, calls * mean), 10, counters(prevCalls, prevCalls * 100), 10).status;
    expect(status(10, 130, 10)).toBe("slower");
    expect(status(10, 129, 10)).toBeNull();
    expect(status(4, 500, 10)).toBeNull();
    expect(status(8, 500, 4)).not.toBe("slower");
  });
  it("compares rates, so periods with different amounts of data still match", () => {
    expect(describeChange(counters(100, 100), 60, counters(50, 50), 30).status).toBeNull();
    expect(describeChange(counters(100, 100), 60, counters(50, 50), 60).status).toBe("more_calls");
    expect(describeChange(counters(100, 600), 60, counters(50, 100), 50)).toMatchObject({ extraMsPerMin: 8, status: "slower" });
  });
  it("falls back to earlier calls before calling a query new", () => {
    expect(describeChange(counters(10, 1000), 10, undefined, 10, { calls: 20, timeMs: 20 })).toMatchObject({
      status: "slower", previousMeanTimeMs: 1, previousCallsPerMin: null, comparedWith: "history",
    });
    expect(describeChange(counters(10, 1000), 10, undefined, 10, { calls: 0, timeMs: 0 }).status).toBe("new");
  });
});
