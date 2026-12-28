import type { IncidentActivity, IncidentCause, IncidentLane, IncidentResponse, IncidentStep, IncidentSummary } from "./api";
import { alertName } from "./alerts";
import { NONE, formatAge, formatBytes, formatDay, formatDuration, formatMs, formatNumber, formatTime, plural } from "./format";
import { RULES } from "./hints";

/* ===================================================================
   Incidents — times and numbers of an incident as text, and the whole
   incident as a report
   =================================================================== */

export const SEVERITY = { critical: "Critical", warning: "Warning" };
export const VERDICTS: Record<IncidentCause["verdict"], { label: string; tone: "good" | "warning" | "neutral" }> = {
  likely: { label: "Likely", tone: "good" },
  possible: { label: "Possible", tone: "warning" },
  unknown: { label: "Can't tell", tone: "neutral" },
  ruled_out: { label: "Ruled out", tone: "neutral" },
};
export const EVIDENCE = { for: "Supports", against: "Against", unknown: "Unknown" };
export const STRENGTH = { strong: "Strong evidence", partial: "Some evidence" };
export const ROLES: Record<IncidentStep["role"], string> = { first: "First change", effect: "Then", noticed: "PG Vitals noticed", ended: "Over" };

type Moment = string | number;

/** Times in one incident. The day only shows when it isn't the day that the incident started. */
export function clock(startedAt: Moment) {
  const day = new Date(startedAt).toDateString();
  return (at: Moment) => (new Date(at).toDateString() === day ? formatTime(at) : `${formatDay(at)}, ${formatTime(at)}`);
}

/** Texts from the API have times as {{ISO}}, because only the browser knows the time zone. */
export const fillTimes = (text: string, time: (at: string) => string) => text.replace(/\{\{([^}]+)\}\}/g, (_, at: string) => time(at));

export const howLong = ({ startedAt, endedAt }: Pick<IncidentSummary, "startedAt" | "endedAt">, now: number) =>
  endedAt === startedAt ? "Seen in one check"
  : endedAt ? `Lasted ${formatAge(Date.parse(endedAt) - Date.parse(startedAt))}`
  : `Open for ${formatAge(now - Date.parse(startedAt))}`;

export function formatValue(value: number | null | undefined, unit: IncidentLane["unit"]): string {
  if (value === null || value === undefined) return NONE;
  switch (unit) {
    case "ms": return formatMs(value);
    case "bytes": return formatBytes(value);
    case "s": return value > 0 && value < 10 ? `${value.toFixed(1)}s` : formatDuration(value);
    case "%": return `${formatNumber(value)}%`;
    case "": return formatNumber(value);
    default: return `${formatNumber(value)} ${unit}`;
  }
}

/** Far enough from the normal value to stand out. */
export const differs = (value: number | null, before: number | null) =>
  value !== null && before !== null && Math.abs(value - before) > 0.08 * Math.max(Math.abs(before), 1);

/* ---- The points of the chart ---- */

type Span = { from: string; to: string };

export function pointAt({ from, to }: Span, count: number, at: Moment): number {
  const start = Date.parse(from);
  const share = (new Date(at).getTime() - start) / (Date.parse(to) - start);
  // A step's time is the start of its point, cut to milliseconds. It must not fall into the point before
  return Math.max(0, Math.min(count - 1, Math.floor(share * count + 0.001)));
}

/** The middle of a point. The last one stands for the end. */
export function timeAt({ from, to }: Span, count: number, point: number): number {
  const [start, end] = [Date.parse(from), Date.parse(to)];
  return point >= count - 1 ? end : start + ((point + 0.5) / count) * (end - start);
}

/* ---- Activity ---- */

export const problemName = (rule: string) => RULES[rule] ?? alertName(rule);

export function describeActivity({ kind, text }: IncidentActivity): string {
  switch (kind) {
    case "opened": return "The incident started";
    case "joined": return `Also seen: ${problemName(text ?? "")}`;
    case "worse": return "It became critical";
    case "sent": return text ? `Message sent to ${text}` : "An alert fired. Nobody got a message, because no channel is set up";
    case "reminded": return text ? `Reminder sent to ${text}` : "A reminder was due. Nobody got it, because no channel is set up";
    case "acknowledged": return `${text ?? "A team member"} took this incident`;
    case "unacknowledged": return `${text ?? "A team member"} gave it back`;
    case "ended": return "The incident ended";
  }
}

/* ---- Report ---- */

const code = (sql: string) => ["```sql", sql, "```"].join("\n");
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The whole incident as Markdown, for a ticket or a review. */
export function toReport({ incident, alerts, notes, analysis }: IncidentResponse, database: string, link: string, now = Date.now()): string {
  const time = clock(incident.startedAt);
  const say = (text: string) => fillTimes(text, time);
  const full = (at: string) => `${formatDay(at)}, ${formatTime(at)}`;
  const cause = analysis?.cause;
  const section = (title: string, ...lines: (string | undefined | false)[]) => {
    const kept = lines.filter((l): l is string => !!l);
    return kept.length ? `## ${title}\n\n${kept.join("\n")}` : "";
  };
  const advice = (label: string, a: IncidentCause["now"]) => a && `\n**${label}: ${a.title}.** ${say(a.text)}${a.sql ? `\n\n${code(a.sql)}` : ""}`;
  const events = [
    ...incident.activity.map((a) => ({ at: a.at, text: describeActivity(a) })),
    ...notes.map((n) => ({ at: n.createdAt, text: `${n.author} wrote: ${n.body.replace(/\n/g, "\n  ")}` })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  return [
    `# ${incident.title}`,
    [
      `- Database: ${database}`,
      `- Severity: ${SEVERITY[incident.severity]}`,
      `- Started: ${full(incident.startedAt)}`,
      incident.endedAt ? `- Ended: ${full(incident.endedAt)} (${howLong(incident, now).toLowerCase()})` : `- ${howLong(incident, now)}`,
      `- Alerts: ${alerts.length}`,
      `- Times: ${zone()}`,
      `- Link: ${link}`,
    ].join("\n"),
    cause
      ? section("Likely cause", `**${cause.title}** (${STRENGTH[analysis.strength ?? "partial"].toLowerCase()})\n`, say(cause.why), advice("Do now", cause.now), advice("Later", cause.later))
      : section("Likely cause", analysis ? "No clear cause was found." : "PG Vitals couldn't read the data to find the cause."),
    section("What changed, in order", ...(analysis?.steps ?? []).map((s) => `- ${time(s.at)} ${say(s.text)}`)),
    section("Measurements", ...(analysis?.lanes ?? []).map((l) =>
      `- ${l.label} (${l.source}): ${formatValue(l.before, l.unit)} before, ${formatValue(l.points[analysis!.end], l.unit)} at ${incident.endedAt ? "the end" : time(analysis!.to)}`)),
    section("Causes we checked", ...(analysis?.causes ?? []).flatMap((c) => [
      `- **${c.title}**: ${VERDICTS[c.verdict].label.toLowerCase()}`,
      ...c.evidence.map((e) => `  - ${EVIDENCE[e.kind]}: ${say(e.text)}`),
    ])),
    section("Problems in this incident", ...incident.problems.map((p) => `- ${problemName(p.ruleType)}: ${p.title} (${time(p.firstSeen)} to ${p.over || incident.endedAt ? time(p.lastSeen) : "now"})`)),
    section("Activity and notes", ...events.map((e) => `- ${time(e.at)} ${e.text}`)),
    section("What PG Vitals can't see", ...(analysis?.gaps ?? []).map((g) => `- ${g.name}: ${g.text}`)),
  ].filter(Boolean).join("\n\n") + "\n";
}

/** "3 problems, 11 alerts" */
export const contents = ({ incident, alerts }: IncidentResponse) =>
  [plural(incident.problems.length, "problem"), ...(alerts.length ? [plural(alerts.length, "alert")] : [])].join(", ");
