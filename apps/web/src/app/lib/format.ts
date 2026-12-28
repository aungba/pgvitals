/* Numbers as text, the same on every page. */

export const NONE = "–";

/** 42 → "42s", 372 → "6m 12s", 7300 → "2h 1m" */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return s % 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s / 60}m`;
  const [big, unit, rest, smaller] =
    s < 86_400
      ? [Math.floor(s / 3600), "h", Math.floor((s % 3600) / 60), "m"]
      : [Math.floor(s / 86_400), "d", Math.floor((s % 86_400) / 3600), "h"];
  return rest ? `${big}${unit} ${rest}${smaller}` : `${big}${unit}`;
}

/** Without the smaller unit: "6 min", "3 hr", "2 days" */
export function formatAge(ms: number): string {
  const minutes = Math.max(0, ms) / 60_000;
  if (minutes < 1) return "under 1 min";
  if (minutes < 60) return `${Math.floor(minutes)} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} hr`;
  return `${Math.floor(minutes / 1440)} days`;
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let value = Math.abs(bytes);
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  const digits = i === 0 || value >= 100 ? 0 : 1;
  return `${bytes < 0 ? "−" : ""}${value.toFixed(digits)} ${units[i]}`;
}

/** Never smaller than ms, so numbers in a column compare: 0.45 → "0.45 ms", 12.3 → "12.3 ms", 2500 → "2.50 s", 9000000 → "2.5 h" */
export function formatMs(ms: number): string {
  if (ms > 0 && ms < 0.01) return "<0.01 ms";
  if (ms > 0 && ms < 0.995) return `${ms.toFixed(2)} ms`;
  if (ms < 1000) return `${ms.toFixed(ms < 100 ? 1 : 0)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)} min`;
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

/** Fewer digits for bigger numbers: 0.42, 8.3, 1,840 */
export function formatNumber(n: number): string {
  const digits = Math.abs(n) >= 100 || Number.isInteger(n) ? 0 : Math.abs(n) >= 1 ? 1 : 2;
  return n.toLocaleString(undefined, { maximumFractionDigits: digits });
}

export const plural = (n: number, word: string, many = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : many}`;

export const formatTime = (at: number | string) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export const formatDay = (at: number | string) =>
  new Date(at).toLocaleDateString([], { month: "short", day: "numeric" });

export const formatDate = (at: number | string) =>
  new Date(at).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
