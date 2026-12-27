import type { QueryComparison, QueryPeriod } from "./api";

/* ===================================================================
   Query Period — which period the Queries page shows. It is kept in the
   page address, so a period can be shared and linked.
   =================================================================== */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export const RANGES = [
  { key: "1h", label: "1h", ms: HOUR },
  { key: "6h", label: "6h", ms: 6 * HOUR },
  { key: "24h", label: "24h", ms: DAY },
  { key: "7d", label: "7d", ms: 7 * DAY },
  { key: "30d", label: "30d", ms: 30 * DAY },
] as const;

export interface PeriodChoice {
  range: (typeof RANGES)[number]["key"] | "custom" | "reset";
  /** Only for "custom". */
  from?: string;
  to?: string;
  compare: QueryComparison;
}

const isDate = (value: string | null): value is string => value !== null && !Number.isNaN(Date.parse(value));

const lengthOf = ({ range, from, to }: PeriodChoice) =>
  range === "custom"
    ? (to ? Date.parse(to) : Date.now()) - Date.parse(from!)
    : (RANGES.find((r) => r.key === range)?.ms ?? 0);

/** The comparisons that don't overlap the period itself. */
export function comparisonsFor(choice: PeriodChoice): QueryComparison[] {
  const length = lengthOf(choice);
  return ["previous", ...(length <= DAY ? (["day"] as const) : []), ...(length <= 7 * DAY ? (["week"] as const) : [])];
}

const withValidComparison = (choice: PeriodChoice): PeriodChoice =>
  comparisonsFor(choice).includes(choice.compare) ? choice : { ...choice, compare: "previous" };

export function parseChoice(params: URLSearchParams): PeriodChoice {
  const compare = (params.get("compare") ?? "previous") as QueryComparison;
  const from = params.get("from");
  const to = params.get("to");
  if (isDate(from)) return withValidComparison({ range: "custom", from, to: isDate(to) ? to : undefined, compare });
  const range = params.get("range");
  const known = range === "reset" || RANGES.some((r) => r.key === range);
  return withValidComparison({ range: known ? (range as PeriodChoice["range"]) : "24h", compare });
}

export function choiceToSearch(choice: PeriodChoice): string {
  const { range, from, to, compare } = withValidComparison(choice);
  const params = new URLSearchParams(range === "custom" ? { from: from!, ...(to && { to }) } : { range });
  if (compare !== "previous") params.set("compare", compare);
  return params.toString();
}

/** The dates to ask the API for. Undefined for totals since the last reset. */
export function toPeriod(choice: PeriodChoice): QueryPeriod | undefined {
  if (choice.range === "reset") return undefined;
  if (choice.range === "custom") return { from: choice.from!, ...(choice.to && { to: choice.to }) };
  return { from: new Date(Date.now() - lengthOf(choice)).toISOString() };
}

/** The Queries page around a moment: 30 minutes either side, or until now. */
export function queriesAround(dbId: string, moment: string): string {
  const at = Date.parse(moment);
  const from = new Date(at - HOUR / 2).toISOString();
  const to = new Date(Math.min(at + HOUR / 2, Date.now())).toISOString();
  return `/databases/${dbId}/queries?${choiceToSearch({ range: "custom", from, to, compare: "previous" })}`;
}

/** The format of <input type="datetime-local">, in the browser's time zone. */
export function toLocalInput(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function formatPeriod({ from, to }: { from: string; to: string }): string {
  const time: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hour12: false };
  const full: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", ...time };
  const [start, end] = [new Date(from), new Date(to)];
  const sameDay = start.toDateString() === end.toDateString();
  return `${start.toLocaleString([], full)} – ${sameDay ? end.toLocaleTimeString([], time) : end.toLocaleString([], full)}`;
}

export function formatMinutes(minutes: number): string {
  if (minutes < 120) return `${Math.round(minutes)} minutes`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} hours`;
  return `${Math.round(minutes / 1440)} days`;
}
