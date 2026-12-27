/* ===================================================================
   Series — a number over time, and when it left its normal range
   =================================================================== */

export type Points = (number | null)[];

export interface Change {
  /** Index of the first point outside the normal range. */
  index: number;
  /** The normal value, and the furthest one during the change. */
  before: number;
  peak: number;
  direction: "up" | "down";
}

export type ChangeResult =
  | { state: "changed"; change: Change }
  | { state: "steady"; before: number }
  /** Too little data, or it was unusual from the start. */
  | { state: "unknown" };

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const known = (points: Points) => points.filter((p): p is number => p !== null);

/** Points needed to say what is normal. */
const MIN_BEFORE = 3;
/** A short return to normal doesn't end a change. */
const MAX_DIP = 2;

/**
 * Finds when a number left its normal range and stayed outside until the incident.
 * What is normal comes from the first half of the time before the incident, because
 * a cause usually begins earlier than its effect is noticed.
 *
 * @param from the point where the incident starts; @param to where it ends
 * @param step differences smaller than this are never a change, such as 1 session
 */
export function findChange(points: Points, { from, to, step }: { from: number; to: number; step: number }): ChangeResult {
  const early = known(points.slice(0, Math.max(MIN_BEFORE, Math.ceil(from / 2))));
  if (early.length < MIN_BEFORE || from < MIN_BEFORE) return { state: "unknown" };

  const before = median(early);
  const spread = median(early.map((v) => Math.abs(v - before))) * 1.5;
  const margin = Math.max(step, Math.abs(before) * 0.25, spread * 3);
  const outside = (v: number) => Math.abs(v - before) >= margin;

  // Runs of points outside the range. Missing points neither end nor start one
  const runs: { start: number; end: number }[] = [];
  let calm = 0;
  points.slice(0, to + 1).forEach((v, i) => {
    if (v === null) return;
    const last = runs.at(-1);
    if (!outside(v)) { calm++; return; }
    if (last && calm <= MAX_DIP) last.end = i;
    else runs.push({ start: i, end: i });
    calm = 0;
  });

  const run = runs.find((r) => r.end >= from - 1);
  if (!run) return { state: "steady", before };
  const values = known(points.slice(run.start, run.end + 1));
  const peak = values.reduce((a, b) => (Math.abs(b - before) > Math.abs(a - before) ? b : a));
  return { state: "changed", change: { index: run.start, before, peak, direction: peak > before ? "up" : "down" } };
}

/** The highest value in a part of the series. */
export const highest = (points: Points, from = 0, to = points.length - 1) => Math.max(0, ...known(points.slice(from, to + 1)));
