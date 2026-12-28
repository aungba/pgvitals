import type { Snapshot } from "./api";
import type { TimePoint } from "./timeView";

export interface ConnectionPoint {
  at: number;
  active: number | null;
  open: number | null;
  idle: number | null;
  elsewhere: number | null;
}

/** Snapshots in the order of time, as shares of the limit for the time bar. */
export function toTimePoints(snapshots: Snapshot[]): TimePoint[] {
  return snapshots
    .map((s) => ({ at: Date.parse(s.timestamp), percent: s.maxConnections ? (s.peakConnectionCount / s.maxConnections) * 100 : 0 }))
    .reverse();
}

/** Snapshots as layers of a chart. Where checks are missing, an empty point leaves a gap. */
export function toConnectionPoints(snapshots: Snapshot[]): ConnectionPoint[] {
  const points = [...snapshots].reverse().map((s) => {
    const open = s.idleInTxnCount + s.idleInTxnAbortedCount;
    return {
      at: Date.parse(s.timestamp),
      active: s.activeCount,
      open,
      idle: s.idleCount,
      // Other databases on the server, and sessions whose state isn't visible
      elsewhere: Math.max(0, s.serverConnectionCount - s.activeCount - s.idleCount - open),
    };
  });
  const steps = points.slice(1).map((p, i) => p.at - points[i].at).sort((a, b) => a - b);
  const usual = steps[Math.floor(steps.length / 2)] ?? 0;
  return points.flatMap((p, i): ConnectionPoint[] =>
    i > 0 && p.at - points[i - 1].at > usual * 3
      ? [{ at: points[i - 1].at + 1, active: null, open: null, idle: null, elsewhere: null }, p]
      : [p]
  );
}

/** Below a quarter of the limit, the distance to it says nothing, and a chart up to it would look empty. */
export const isFarBelow = (peak: number, limit: number) => peak > 0 && peak < limit / 4;

/** The snapshot with the most connections, or null without any. */
export function busiest(snapshots: Snapshot[]): Snapshot | null {
  return snapshots.reduce<Snapshot | null>(
    (most, s) => (most === null || s.peakConnectionCount > most.peakConnectionCount ? s : most),
    null
  );
}
