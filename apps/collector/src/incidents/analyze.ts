import type { FastifyBaseLogger } from "fastify";
import { eq } from "drizzle-orm";
import { db, incidents, monitoredDatabases, organizations } from "@pgvitals/db";
import { computeEffectivePlan } from "../middleware/auth.js";
import { getLimits } from "../middleware/plan-limits.js";
import { planCauses } from "./causes/plan.js";
import { replicaCauses, slotCauses } from "./causes/replication.js";
import { sessionCauses } from "./causes/sessions.js";
import { unreachableCauses } from "./causes/unreachable.js";
import { timeOf, type Facts, type Series } from "./facts.js";
import { SESSIONS, UNREACHABLE } from "./groups.js";
import { measure, type MeasureOptions } from "./measure.js";
import { titleOfProblem } from "./titles.js";
import { highest } from "./series.js";
import { openIncidents, type IncidentRow } from "./track.js";
import { type Cause, type SavedCause, type Verdict } from "./types.js";

/* ===================================================================
   Analyze — the likely cause of an incident, what else was checked,
   and what changed in which order
   =================================================================== */

export interface Step {
  at: string;
  /** It happened between then and `at`. */
  since?: string;
  role: "first" | "effect" | "noticed" | "ended";
  text: string;
}
export interface Lane {
  key: string;
  label: string;
  source: string;
  unit: Series["unit"];
  points: Series["points"];
  /** The normal value, or null when there is too little data to know it. */
  before: number | null;
  /** Where it left its normal range. */
  changedAt: number | null;
}
export interface Analysis {
  from: string;
  to: string;
  /** Indexes of the points where the incident starts and ends. */
  start: number;
  end: number;
  cause: Cause | null;
  strength: "strong" | "partial" | null;
  causes: Cause[];
  steps: Step[];
  lanes: Lane[];
  /** What PG Vitals can't see, and what it would show. */
  gaps: { name: string; text: string }[];
}

const MAX_LANES = 9;
const MAX_STEPS = 6;
const RANK: Record<Verdict, number> = { likely: 0, possible: 1, unknown: 2, ruled_out: 3 };
const supports = (c: Cause) => c.evidence.filter((e) => e.kind === "for").length;

const CAUSES: Record<string, (facts: Facts) => Cause[]> = {
  plan: planCauses,
  slot: slotCauses,
  replica: replicaCauses,
  [SESSIONS]: sessionCauses,
  [UNREACHABLE]: unreachableCauses,
};

const RELEASES = { name: "Releases", text: "Would show whether a new version of a service started it. Write it down as a note if you know." };
const MACHINE = { name: "Server CPU, memory and disk", text: "Look at your provider's graphs for the same time." };
const LOGS = { name: "PostgreSQL logs", text: "Would show errors and who changed the schema." };
const GAPS: Record<string, Analysis["gaps"]> = {
  [SESSIONS]: [RELEASES, MACHINE],
  plan: [{ ...RELEASES, name: "Releases and migrations" }, LOGS],
  slot: [{ name: "Free disk space", text: "Would show how long you have until the disk is full." }, { name: "The reader", text: "Its own logs say why it stopped or got slow." }],
  replica: [{ name: "The replica itself", text: "PG Vitals only sees it from this server. Add it as a database to see its queries." }],
  [UNREACHABLE]: [MACHINE, LOGS],
};

function stepText(s: Series, peak: number, up: boolean): string | null {
  const [key] = s.key.split(" ");
  const n = Math.round(peak).toLocaleString("en-US");
  if (key === "open") return up ? `${s.source} leaves transactions open` : null;
  if (s.key === "connections") return up ? `Connections climb to ${n}` : null;
  if (key === "waiting") return up ? "Sessions wait for a lock" : null;
  if (key === "cpu") return up ? "More queries need CPU" : null;
  if (s.key === "calls") return up ? `Queries rise to ${n} a minute` : null;
  if (key === "elsewhere") return up ? "Other databases open connections" : null;
  if (key === "mean") return up ? "A query gets slower" : null;
  if (key === "active") return up ? "The reader connects" : "The reader disconnects";
  if (key === "retained") return up ? "WAL starts to pile up" : null;
  if (key === "wal") return up ? "The server writes more WAL" : null;
  if (key === "lag") return up ? "The replica falls behind" : null;
  if (key === "cost") return up ? "The plan gets more expensive" : null;
  if (key === "dead") return up ? `${s.source} collects dead rows` : null;
  return null;
}

/** Which of two changes at the same check is more likely to have led to the other. */
const CAUSAL = ["schema", "open", "elsewhere", "active", "calls", "wal", "dead", "mean", "cost", "waiting", "connections"];
const causal = (key: string) => (CAUSAL.indexOf(key) + CAUSAL.length + 1) % (CAUSAL.length + 1);

function stepsOf(facts: Facts, causes: Cause[]): Step[] {
  const { slots, series, schema, startedAt, endedAt, problems } = facts;
  const changes: (Omit<Step, "role"> & { key: string })[] = series.flatMap((s) => {
    if (s.result.state !== "changed") return [];
    // Only the transactions that matter, not each one that was open at the time
    if (s.key.startsWith("open ") && !causes.some((c) => c.id === `open_transactions ${s.key.slice(5)}` && c.verdict !== "ruled_out")) return [];
    const { index, peak, direction } = s.result.change;
    const text = stepText(s, peak, direction === "up");
    return text ? [{ key: s.key.split(" ")[0], at: timeOf(slots, index).toISOString(), text }] : [];
  });
  const named = causes.filter((c) => c.verdict === "likely" || c.verdict === "possible").flatMap((c) => c.evidence.map((e) => e.text)).join("\n");
  for (const s of schema) {
    if (!named.includes(s.object)) continue;
    const [verb] = s.type.split("_");
    // It came before what the same check found
    const slot = timeOf(slots, Math.floor((s.at.getTime() - slots.from.getTime()) / slots.stepMs));
    changes.push({ key: "schema", at: slot.toISOString(), ...(s.since && { since: s.since.toISOString() }), text: `${s.object} was ${verb === "drop" ? "dropped" : verb === "create" ? "created" : "changed"}` });
  }
  // Two series can say the same, such as one slower query of each table
  const seen = new Set<string>();
  const ordered = changes.sort((a, b) => a.at.localeCompare(b.at) || causal(a.key) - causal(b.key)).filter((c) => !seen.has(c.text) && seen.add(c.text));
  const first = Object.values(problems).filter((p) => p.confirmed).sort((a, b) => a.firstSeen.localeCompare(b.firstSeen))[0];
  return [
    ...ordered.slice(0, MAX_STEPS).map(({ key: _, ...s }, i): Step => ({ ...s, role: i === 0 ? "first" : "effect" })),
    ...(first ? [{ at: startedAt.toISOString(), role: "noticed" as const, text: titleOfProblem(first, Object.values(problems)) }] : []),
    ...(endedAt ? [{ at: endedAt.toISOString(), role: "ended" as const, text: "It is over" }] : []),
  ].sort((a, b) => a.at.localeCompare(b.at));
}

function lanesOf(series: Series[]): Lane[] {
  const lanes = series
    .filter((s) => s.points.some((p) => p !== null && p !== 0))
    // One or two connections that were always there explain nothing
    .filter((s) => !(s.key.startsWith("connections ") && s.result.state === "steady" && highest(s.points) < 3))
    .map((s): Lane => ({
      key: s.key, label: s.label, source: s.source, unit: s.unit,
      points: s.points.map((p) => (p === null ? null : Math.round(p * 100) / 100)),
      before: s.result.state === "changed" ? s.result.change.before : s.result.state === "steady" ? s.result.before : null,
      changedAt: s.result.state === "changed" ? s.result.change.index : null,
    }));
  // What changed first comes first. Those that stayed the same show what it wasn't
  return lanes.sort((a, b) => (a.changedAt ?? Infinity) - (b.changedAt ?? Infinity) || 0).slice(0, MAX_LANES);
}

/** Everything but reading the data. */
export function judge(facts: Facts): Analysis {
  const found = CAUSES[facts.kind]?.(facts) ?? [];
  const causes = found
    .sort((a, b) => RANK[a.verdict] - RANK[b.verdict] || supports(b) - supports(a))
    // What ended needs no first aid, and the sessions it names are gone
    .map((c) => (c.verdict === "ruled_out" ? { ...c, now: undefined, later: undefined } : c))
    .map((c) => (facts.endedAt && c.now?.sql?.includes("pg_terminate_backend") ? { ...c, now: undefined } : c));
  const [top] = causes;
  const cause = top && (top.verdict === "likely" || top.verdict === "possible") ? top : null;
  return {
    from: facts.slots.from.toISOString(),
    to: facts.slots.to.toISOString(),
    start: facts.slots.start,
    end: facts.slots.end,
    cause,
    strength: cause && (cause.verdict === "likely" && supports(cause) >= 2 ? "strong" : "partial"),
    causes,
    steps: stepsOf(facts, causes),
    lanes: lanesOf(facts.series),
    gaps: GAPS[facts.kind] ?? [RELEASES, MACHINE],
  };
}

export const analyze = async (incident: IncidentRow, options: MeasureOptions) => judge(await measure(incident, options));

const DAY_MS = 24 * 60 * 60_000;
export const optionsFor = (limits: { retentionDays: number; queryPerformanceEnabled: boolean }): MeasureOptions => ({
  oldest: new Date(Date.now() - limits.retentionDays * DAY_MS),
  queries: limits.queryPerformanceEnabled,
});

export const toSaved = ({ cause, strength }: Analysis): SavedCause | null =>
  cause && strength && { title: cause.title, why: cause.why, strength, at: new Date().toISOString() };

/** Looks for the cause and saves it with the incident, for the list and for messages. */
export async function updateCause(incident: IncidentRow): Promise<SavedCause | null> {
  const [org] = await db
    .select({ planTier: organizations.planTier, trialEndsAt: organizations.trialEndsAt })
    .from(monitoredDatabases)
    .innerJoin(organizations, eq(monitoredDatabases.orgId, organizations.id))
    .where(eq(monitoredDatabases.id, incident.monitoredDbId));
  if (!org) return null;
  const limits = getLimits(org.planTier, computeEffectivePlan(org).isTrialActive);
  const cause = toSaved(await analyze(incident, optionsFor(limits)));
  await db.update(incidents).set({ cause }).where(eq(incidents.id, incident.id));
  return cause;
}

export async function refreshCauses(monitoredDbId: string, log: FastifyBaseLogger): Promise<void> {
  for (const incident of await openIncidents(monitoredDbId)) {
    if (!incident.openedAt) continue;
    await updateCause(incident).catch((err) => log.warn({ err, incidentId: incident.id }, "Failed to look for the cause of an incident"));
  }
}
