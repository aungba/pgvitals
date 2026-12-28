import type { HealthOverview, Session, Trends } from "../../lib/api";
import { NONE, formatBytes, formatDuration, formatNumber } from "../../lib/format";
import { isOpenTransaction, serviceOf } from "../../lib/sessions";
import type { Stat } from "../ui/StatStrip";

type Point = Trends["points"][number];

/** The newest value of a trend at a moment. Null when the last ones before it are missing. */
export function valueAt(points: Point[], key: Exclude<keyof Point, "at">, moment: number): number | null {
  // A point stands for the time before it, so the moment can fall into the next one
  const next = points.findIndex((p) => Date.parse(p.at) >= moment);
  const end = next === -1 ? points.length : next + 1;
  return points.slice(Math.max(0, end - 3), end).findLast((p) => p[key] !== null)?.[key] ?? null;
}

/** The tiles with key numbers. Deadlocks and temporary files count the whole period. */
export function toStats({
  dbId,
  sessions,
  health,
  trends,
  moment,
  range,
}: {
  dbId: string;
  sessions: Session[];
  health: HealthOverview | null;
  trends: Trends | undefined;
  moment: number;
  /** "24h", or "custom". */
  range: string;
}): Stat[] {
  const points = trends?.points ?? [];
  const trend = (key: Exclude<keyof Point, "at">) => points.map((p) => p[key]);
  const longest = sessions
    .filter(isOpenTransaction)
    .reduce<Session | null>((a, b) => (a && (a.stateDurationSeconds ?? 0) >= (b.stateDurationSeconds ?? 0) ? a : b), null);
  const idle = longest?.stateDurationSeconds ?? 0;
  const commits = valueAt(points, "commitsPerSecond", moment);
  const lag = valueAt(points, "replicaLagSeconds", moment);
  const inPeriod = range === "custom" ? "in this period" : `in ${range}`;
  const { deadlocks = null, tempFileBytes = null, sizeChangeBytes = null } = trends?.totals ?? {};
  const hit = health?.cacheHitRatio ?? null;

  return [
    {
      label: "Idle transaction",
      value: longest ? formatDuration(idle) : "None",
      note: longest ? serviceOf(longest) : undefined,
      tone: idle >= 300 ? "critical" : idle >= 60 ? "warning" : undefined,
    },
    {
      label: "Cache hit",
      value: hit === null ? NONE : `${hit.toFixed(1)}%`,
      tone: hit !== null && hit < 90 ? "warning" : undefined,
      trend: trend("cacheHitRatio"),
    },
    { label: "Commits", value: commits === null ? NONE : formatNumber(commits), note: "/s", trend: trend("commitsPerSecond") },
    ...(points.some((p) => p.replicaLagSeconds !== null)
      ? [{
          label: "Replica lag",
          value: lag === null ? NONE : lag < 10 ? `${lag.toFixed(1)}s` : formatDuration(lag),
          tone: lag !== null && lag >= 30 ? ("warning" as const) : undefined,
          trend: trend("replicaLagSeconds"),
        }]
      : []),
    {
      label: "Database size",
      value: health?.dbSizeBytes == null ? NONE : formatBytes(health.dbSizeBytes),
      note: sizeChangeBytes ? `${sizeChangeBytes > 0 ? "+" : ""}${formatBytes(sizeChangeBytes)}` : undefined,
      trend: trend("dbSizeBytes"),
    },
    {
      label: "Deadlocks",
      value: deadlocks === null ? NONE : deadlocks.toLocaleString(),
      note: inPeriod,
      tone: deadlocks ? "warning" : undefined,
      href: deadlocks ? `/databases/${dbId}/logs?filter=deadlock` : undefined,
    },
    { label: "Temp files", value: tempFileBytes === null ? NONE : formatBytes(tempFileBytes), note: inPeriod },
  ];
}
