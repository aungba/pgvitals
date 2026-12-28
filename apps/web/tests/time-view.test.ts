import { describe, expect, it } from "vitest";
import {
  isLive,
  parseTimeView,
  slotCount,
  slotToTime,
  sinceFirst,
  timeToSlot,
  timeViewToSearch,
  toSlots,
  windowOf,
} from "../src/app/lib/timeView";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const parse = (search: string) => parseTimeView(new URLSearchParams(search));

describe("time view in the address", () => {
  it("is live over 24 hours when nothing is chosen", () => {
    expect(parse("")).toEqual({ range: "24h", compare: "previous" });
    expect(isLive(parse(""))).toBe(true);
    expect(windowOf(parse(""), NOW)).toEqual({ from: NOW - DAY, to: NOW });
  });

  it.each(["range=1h", "range=7d&compare=week", "range=6h&at=2026-12-27T09%3A00%3A00.000Z"])("keeps %s", (search) => {
    expect(timeViewToSearch(parse(search))).toBe(search);
  });

  it("ignores a moment that isn't a date, and totals since the last reset", () => {
    expect(parse("range=6h&at=yesterday").at).toBeUndefined();
    expect(parse("range=reset").range).toBe("24h");
  });

  it("is not live at a chosen moment or in a period that ended", () => {
    expect(isLive(parse("range=6h&at=2026-12-27T09:00:00Z"))).toBe(false);
    expect(isLive(parse("from=2026-12-27T01:00:00Z&to=2026-12-27T02:00:00Z"))).toBe(false);
  });

  it("moves the range back to a moment from an old link", () => {
    const at = NOW - 3 * DAY;
    const window = windowOf(parse(`range=6h&at=${new Date(at).toISOString()}`), NOW);
    expect(window).toEqual({ from: at - 3 * HOUR, to: at + 3 * HOUR });
  });
});

describe("bars of the time bar", () => {
  const window = { from: NOW - HOUR, to: NOW };

  it("shows the highest value of each bar, and a gap where nothing was measured", () => {
    const slots = toSlots(
      [
        { at: window.from + 1_000, percent: 40 },
        { at: window.from + 2_000, percent: 90 },
        { at: window.from + 3_000, percent: 10 },
        { at: window.from + 61_000, percent: 0 },
        { at: NOW, percent: 55 },
        { at: NOW + 1, percent: 99 },
        { at: window.from - 1, percent: 99 },
      ],
      window,
    );
    expect(slots).toHaveLength(120);
    expect(slots.slice(0, 4)).toEqual([90, null, 0, null]);
    expect(slots.at(-1)).toBe(55);
    expect(slots.filter((s) => s !== null)).toHaveLength(3);
  });

  // The steps the API uses for each length, in minutes
  it.each([
    [1.1 * HOUR, 1],
    [6 * HOUR, 1],
    [6.5 * HOUR, 5],
    [DAY, 5],
    [1.1 * DAY, 30],
    [7 * DAY, 30],
    [8 * DAY, 120],
    [30 * DAY, 120],
  ])("has no false gaps over %d ms", (length, stepMinutes) => {
    const step = stepMinutes * 60_000;
    const w = { from: NOW - length, to: NOW };
    const points = [];
    for (let at = Math.ceil(w.from / step) * step; at <= NOW; at += step) points.push({ at, percent: 50 });
    expect(toSlots(points, w)).not.toContain(null);
  });

  it("goes from a bar to its time and back", () => {
    for (const w of [window, { from: NOW - 5 * 60_000, to: NOW }, { from: NOW - 30 * DAY, to: NOW }]) {
      for (let slot = 0; slot < slotCount(w); slot++) expect(timeToSlot(slotToTime(slot, w), w)).toBe(slot);
      expect(slotToTime(slotCount(w) - 1, w)).toBe(w.to);
    }
  });
});

it("a young database's period starts at its first check, but keeps a few minutes", () => {
  const day = { from: NOW - DAY, to: NOW };
  const first = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
  expect(sinceFirst(day, first(60))).toEqual({ from: NOW - 60 * 60_000, to: NOW });
  expect(sinceFirst(day, first(1))).toEqual({ from: NOW - 10 * 60_000, to: NOW });
  // Older than the period, never checked, or checked only after it: the period stays
  for (const at of [first(3000), null, first(-5)]) expect(sinceFirst(day, at)).toBe(day);
});
