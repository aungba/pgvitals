/* ===================================================================
   Page Period — which period a list of events covers. It is kept in the
   page address, so it can be shared.
   =================================================================== */

const HOUR = 60 * 60_000;

export const PERIODS = [
  { key: "1h", label: "1h", ms: HOUR },
  { key: "24h", label: "24h", ms: 24 * HOUR },
  { key: "7d", label: "7d", ms: 7 * 24 * HOUR },
  { key: "30d", label: "30d", ms: 30 * 24 * HOUR },
  { key: "90d", label: "90d", ms: 90 * 24 * HOUR },
] as const;

export type PagePeriod = { range: (typeof PERIODS)[number]["key"] } | { range: "custom"; from: string; to: string };

const isDate = (value: string | null): value is string => value !== null && !Number.isNaN(Date.parse(value));

export function parsePagePeriod(params: URLSearchParams, fallback: (typeof PERIODS)[number]["key"]): PagePeriod {
  const [from, to] = [params.get("from"), params.get("to")];
  if (isDate(from) && isDate(to) && Date.parse(from) < Date.parse(to)) return { range: "custom", from, to };
  const range = params.get("range");
  return { range: PERIODS.find((p) => p.key === range)?.key ?? fallback };
}

/** The dates to ask the API for. Without `to`, the period ends now. */
export function periodDates(period: PagePeriod, now = Date.now()): { from: string; to?: string } {
  if (period.range === "custom") return { from: period.from, to: period.to };
  return { from: new Date(now - PERIODS.find((p) => p.key === period.range)!.ms).toISOString() };
}

/** Changes some parts of an address and keeps the others. Null and "" remove a part. */
export function withParams(params: URLSearchParams, changes: Record<string, string | null>): string {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) {
    if (value) next.set(key, value);
    else next.delete(key);
  }
  return next.toString();
}

export const periodParams = (period: PagePeriod) =>
  period.range === "custom" ? { range: null, from: period.from, to: period.to } : { range: period.range, from: null, to: null };
