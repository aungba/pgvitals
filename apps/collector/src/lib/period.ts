const DAY_MS = 24 * 60 * 60 * 1000;

export interface PeriodQuerystring {
  from?: string;
  to?: string;
}

/** The period asked for, no older than the plan's history. */
export function parsePeriod(
  { from, to }: PeriodQuerystring,
  retentionDays: number
): { from: Date; to: Date } | { error: string } {
  const now = Date.now();
  const start = Date.parse(from!);
  const end = to ? Math.min(Date.parse(to), now) : now;
  if (Number.isNaN(start) || Number.isNaN(end)) return { error: "from and to must be dates" };
  if (start >= end) return { error: "from must be earlier than to, and in the past" };
  const oldest = now - retentionDays * DAY_MS;
  if (end <= oldest) return { error: `Your plan keeps ${retentionDays} days of history` };
  return { from: new Date(Math.max(start, oldest)), to: new Date(end) };
}
