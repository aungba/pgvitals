import type { BlockedSession } from "../components/ui/BlockingTree";

/* The made-up incident on the landing page: a transaction left open at 14:06
   stops every update of orders, and those who wait use up the connections. */

const MINUTE = 60_000;
// In the time zone of the reader, so that the times in the text and on the chart agree
const start = new Date(2026, 0, 13, 13, 30).getTime();
export const EXAMPLE_LIMIT = 100;
export const EXAMPLE_PERIOD = { from: start, to: start + 42 * MINUTE };
const LEFT_OPEN = 36; // 14:06

export const examplePoints = Array.from({ length: 85 }, (_, i) => {
  const minute = i / 2;
  const wave = Math.sin(i / 3) * 1.6 + Math.sin(i / 1.3);
  const stuck = Math.max(0, minute - LEFT_OPEN);
  return {
    at: start + minute * MINUTE,
    idle: Math.round(24 + wave - Math.min(6, stuck)),
    active: Math.round(9 - wave / 2 + stuck * 8.6),
    open: Math.round(3 + Math.abs(wave) / 2 + Math.min(2, stuck)),
  };
});
const last = examplePoints[examplePoints.length - 1];
export const exampleUsed = last.idle + last.active + last.open;

const WAITING: [string, string][] = [
  ["checkout-api", "6m 3s"], ["checkout-api", "5m 58s"], ["order-worker", "5m 41s"], ["admin", "5m 20s"],
];
export const exampleRoot: BlockedSession = {
  pid: 4211,
  service: "report-job",
  state: "idle in transaction",
  time: "6m 12s",
  blocks: [
    ...WAITING.map(([service, time], i) => ({
      pid: 4230 + i * 7, service, time,
      ...(i === 0 && { blocks: [{ pid: 4266, service: "checkout-api", time: "4m 47s" }] }),
    })),
    ...Array.from({ length: 18 }, (_, i) => ({ pid: 4300 + i, service: "checkout-api", time: `${4 - Math.floor(i / 5)}m` })),
  ],
};
const count = (s: BlockedSession): number => (s.blocks ?? []).reduce((sum, b) => sum + 1 + count(b), 0);
export const exampleWaiting = count(exampleRoot);
