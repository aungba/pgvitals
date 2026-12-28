import { RANGES, choiceToSearch, parseChoice, type PeriodChoice } from "./queryPeriod";

/* ===================================================================
   Time View — the range the time bar covers and the moment it shows.
   Kept in the page address, on top of the period in queryPeriod.ts.
   =================================================================== */

export interface TimeView extends PeriodChoice {
  /** The moment to show, as an ISO date. Without it: the end of the range, which is now unless `to` is set. */
  at?: string;
}

export interface TimePoint {
  at: number;
  /** 0 to 100 */
  percent: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MAX_SLOTS = 120;

export function parseTimeView(params: URLSearchParams): TimeView {
  const choice = parseChoice(params);
  const at = params.get("at");
  return {
    ...choice,
    // The time bar has no totals "since reset"
    range: choice.range === "reset" ? "24h" : choice.range,
    ...(at !== null && !Number.isNaN(Date.parse(at)) && { at }),
  };
}

export function timeViewToSearch(view: TimeView): string {
  const params = new URLSearchParams(choiceToSearch(view));
  if (view.at) params.set("at", view.at);
  return params.toString();
}

/** Nothing chosen but the range: the page follows the clock. */
export const isLive = (view: TimeView) => !view.at && !view.to;

/** The dates the bar covers. An old shared link moves the range back to the moment it shows. */
export function windowOf(view: TimeView, now: number): { from: number; to: number } {
  if (view.range === "custom") return { from: Date.parse(view.from!), to: view.to ? Date.parse(view.to) : now };
  const length = RANGES.find((r) => r.key === view.range)?.ms ?? DAY;
  const at = view.at ? Date.parse(view.at) : now;
  const to = at < now - length ? at + length / 2 : now;
  return { from: to - length, to };
}

/** A database that is younger than the period starts at its first check. A few minutes stay, or there is no chart. */
export function sinceFirst(window: { from: number; to: number }, first: string | null | undefined): { from: number; to: number } {
  const start = first ? Math.min(Date.parse(first), window.to - 10 * MINUTE) : 0;
  return first && Date.parse(first) < window.to && start > window.from ? { from: start, to: window.to } : window;
}

/** How many bars fit without empty ones between points. The API groups longer ranges into bigger steps. */
export function slotCount({ from, to }: { from: number; to: number }): number {
  const length = to - from;
  const step =
    length <= HOUR ? MINUTE / 2
    : length <= 6 * HOUR ? MINUTE
    : length <= DAY ? 5 * MINUTE
    : length <= 7 * DAY ? 30 * MINUTE
    : 2 * HOUR;
  return Math.max(1, Math.min(MAX_SLOTS, Math.floor(length / step)));
}

/** The highest value in each bar. null where nothing was measured, which is not the same as zero. */
export function toSlots(points: TimePoint[], window: { from: number; to: number }): (number | null)[] {
  const count = slotCount(window);
  const slots: (number | null)[] = Array(count).fill(null);
  for (const { at, percent } of points) {
    if (at < window.from || at > window.to) continue;
    const i = Math.min(count - 1, Math.floor(((at - window.from) * count) / (window.to - window.from)));
    slots[i] = Math.max(slots[i] ?? 0, percent);
  }
  return slots;
}

/** Each bar stands for the moment it ends. */
export function slotToTime(slot: number, window: { from: number; to: number }): number {
  return window.from + ((slot + 1) / slotCount(window)) * (window.to - window.from);
}

export function timeToSlot(time: number, window: { from: number; to: number }): number {
  const count = slotCount(window);
  const slot = Math.round(((time - window.from) / (window.to - window.from)) * count) - 1;
  return Math.max(0, Math.min(count - 1, slot));
}
