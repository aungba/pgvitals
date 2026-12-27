import type { IncidentAnalysis, IncidentCause, IncidentLane, IncidentResponse, IncidentSummary } from "../../src/app/lib/api";

/* One that is open, with its cause. One that ended yesterday. And one without a clear cause. */

const MINUTE = 60_000;
const POINTS = 80;
export const OPEN = "10000000-0000-0000-0000-000000000001";
export const ENDED = "10000000-0000-0000-0000-000000000002";
export const UNCLEAR = "10000000-0000-0000-0000-000000000003";
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();

const summary = (id: string, values: Partial<IncidentSummary>): IncidentSummary => ({
  id, severity: "critical", title: "T", startedAt: ago(20), endedAt: null, lastSeenAt: ago(0), cause: null, acknowledgedAt: null, acknowledgedBy: null, kind: "sessions", problems: ["blocking_chain_long"], ...values,
});
const summaries = () => [
  summary(OPEN, { title: "4 sessions wait for a lock", cause: { title: "checkout-api leaves transactions open", why: "7 of its sessions never committed.", strength: "strong", at: ago(1) }, problems: ["idle_in_transaction_long", "blocking_chain_long"] }),
  summary(ENDED, { title: "A query got a worse plan", severity: "warning", startedAt: ago(1500), endedAt: ago(1440), lastSeenAt: ago(1440), kind: "plan", problems: ["plan_regression"] }),
  summary(UNCLEAR, { title: "Connections are running out", startedAt: ago(3000), endedAt: ago(2990), lastSeenAt: ago(2990), problems: ["connection_exhaustion"] }),
];
export const incidentList = (params: URLSearchParams) => ({
  complete: true,
  incidents: summaries().filter((i) => !i.endedAt || Date.parse(i.endedAt) >= Date.parse(params.get("from")!)),
});

/** Normal for 60 points, and another value from then on. */
const lane = (key: string, label: string, source: string, before: number, after: number, unit: IncidentLane["unit"] = ""): IncidentLane => ({
  key, label, source, unit, before, changedAt: before === after ? null : 60, points: Array.from({ length: POINTS }, (_, i) => (i === 10 ? null : i < 60 ? before : after)),
});

const causes = (): IncidentCause[] => [
  {
    id: "open", title: "checkout-api leaves transactions open", verdict: "likely", why: "7 of its sessions never committed. One of them, 4101, holds a lock.",
    evidence: [{ kind: "for", text: `They began at {{${ago(20)}}}.` }, { kind: "unknown", text: "Why it began then." }],
    now: { title: "End the stuck transactions", text: "Their work is undone.", sql: "SELECT pg_terminate_backend(4101);" },
    later: { title: "Stop it from coming back", text: "Commit before slow calls.", sql: "ALTER ROLE app SET idle_in_transaction_session_timeout = '1min';" },
  },
  { id: "traffic", title: "More traffic than usual", verdict: "ruled_out", why: "It would need more connections.", evidence: [{ kind: "against", text: "As many queries ran as before." }] },
];

function analysisOf(i: IncidentSummary): IncidentAnalysis {
  const end = i.endedAt ? Date.parse(i.endedAt) : Date.now();
  const start = Date.parse(i.startedAt);
  // The incident is the last quarter of the chart
  const from = start - 3 * (end - start);
  const all = i.id === UNCLEAR ? causes().slice(1) : causes();
  return {
    from: new Date(from).toISOString(), to: new Date(end).toISOString(), start: 60, end: POINTS - 1,
    cause: i.id === UNCLEAR ? null : all[0], strength: i.id === UNCLEAR ? null : "strong", causes: all,
    steps: [
      { at: i.startedAt, role: "first", text: "checkout-api leaves transactions open" },
      { at: i.startedAt, role: "effect", text: "Average time goes up" },
      { at: new Date(start + (end - start) / 2).toISOString(), role: "effect", text: "Sessions wait for a lock" },
      ...(i.endedAt ? [{ at: i.endedAt, role: "ended" as const, text: "It was over" }] : []),
    ],
    lanes: [lane("open", "Open, idle transactions", "checkout-api", 0, 7), lane("time", "Average time", "Orders", 12, 480, "ms"), lane("connections", "Connections", "Whole server", 40, 40)],
    gaps: [{ name: "Releases", text: "Would show whether a new version started it." }],
  };
}

export function incidentDetail(id: string): IncidentResponse | null {
  const found = summaries().find((i) => i.id === id);
  if (!found) return null;
  return {
    incident: {
      ...found,
      problems: found.problems.map((ruleType) => ({ ruleType, severity: "critical", title: "4 sessions wait for a lock", description: "", firstSeen: found.startedAt, lastSeen: found.lastSeenAt, count: 1, most: 4, over: !!found.endedAt })),
      activity: [
        { at: found.startedAt, kind: "opened" },
        { at: found.startedAt, kind: "sent", text: "Slack" },
        ...(found.endedAt ? [{ at: found.endedAt, kind: "ended" as const }] : []),
      ],
    },
    alerts: [{ id: "a1", alertType: "blocking_chain", severity: "critical", firedAt: found.startedAt, resolvedAt: found.endedAt }],
    notes: [{ id: "n1", author: "jo@example.com", body: "Checkout was deployed\njust before.", createdAt: found.startedAt, canDelete: false }],
    analysis: analysisOf(found),
  };
}
