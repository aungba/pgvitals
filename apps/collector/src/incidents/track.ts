import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, incidents, monitoredDatabases } from "@pgvitals/db";
import type { AlertSource } from "../alerting/fingerprint.js";
import type { GeneratedHint } from "../collector/rules-engine.js";
import { groupOf, identityOf, joinsOnly, sourceOf } from "./groups.js";
import { titleOf } from "./titles.js";
import type { Activity, IncidentProblem, IncidentProblems } from "./types.js";

/* ===================================================================
   Tracking — turns the problems of each check into incidents
   =================================================================== */

export type IncidentRow = typeof incidents.$inferSelect;
type Severity = "warning" | "critical";

/** Problems of the 10-second checks come and go, so they have to stay away this long. */
export const QUIET_MS = 5 * 60_000;
const MAX_ACTIVITY = 200;
const MAX_CURRENT = 200;

export interface Tracked {
  /** Incidents that these problems belong to, by group. */
  open: Map<string, IncidentRow>;
  /** Their cause should be looked for again. */
  changed: Set<string>;
  ended: IncidentRow[];
}

const worst = (a: Severity, b: Severity): Severity => (a === "critical" || b === "critical" ? "critical" : "warning");
const problemsOf = (row: IncidentRow) => row.problems as IncidentProblems;

export const withActivity = (row: Pick<IncidentRow, "activity">, ...entries: Activity[]) =>
  [...(row.activity as Activity[]), ...entries].slice(-MAX_ACTIVITY);

/** What counts for an incident: what lasts, or raised an alert. */
const counts = (p: IncidentProblem) => p.confirmed || !joinsOnly(p.ruleType);

function severityOf(problems: IncidentProblems, before: Severity): Severity {
  return Object.values(problems).filter(counts).reduce((s, p) => worst(s, p.severity), before);
}

/**
 * Adds what a check found to the incidents of a database.
 * @param alerted rule types that raise an alert now. They open an incident at once.
 * @param completed set when the check really ran. Only then can its problems be over.
 */
export async function trackProblems(
  monitoredDbId: string,
  hints: GeneratedHint[],
  alerted: Set<string>,
  completed?: { source: AlertSource; keepOpen?: Set<string> },
  now = new Date()
): Promise<Tracked> {
  const at = now.toISOString();
  const seen = new Map<string, Map<string, GeneratedHint[]>>();
  for (const hint of hints) {
    if (hint.severity === "info") continue;
    const group = groupOf(hint, hints);
    const rules = seen.get(group) ?? new Map<string, GeneratedHint[]>();
    rules.set(hint.ruleType, [...(rules.get(hint.ruleType) ?? []), hint]);
    seen.set(group, rules);
  }

  // Nothing to do for a healthy database, which is checked every 10 seconds
  if (seen.size === 0 && (await openIncidents(monitoredDbId)).length === 0) return { open: new Map(), changed: new Set(), ended: [] };

  return db.transaction(async (tx) => {
    // The two workers must not both start the same incident
    const [known] = await tx.select({ id: monitoredDatabases.id }).from(monitoredDatabases)
      .where(eq(monitoredDatabases.id, monitoredDbId)).for("no key update");
    const result: Tracked = { open: new Map(), changed: new Set(), ended: [] };
    if (!known) return result;

    const rows = await tx.select().from(incidents)
      .where(and(eq(incidents.monitoredDbId, monitoredDbId), isNull(incidents.endedAt)));
    const byGroup = new Map(rows.map((r) => [r.groupKey, r]));

    for (const group of new Set([...byGroup.keys(), ...seen.keys()])) {
      const row = byGroup.get(group);
      const problems: IncidentProblems = row ? structuredClone(problemsOf(row)) : {};
      const found = seen.get(group) ?? new Map<string, GeneratedHint[]>();
      const joined: string[] = [];

      for (const [rule, same] of found) {
        const current = [...new Set(same.map((h) => identityOf(monitoredDbId, h)))];
        const before = problems[rule];
        const top = same.reduce((a, b) =>
          (b.severity === "critical" && a.severity !== "critical") || (a.severity === b.severity && (b.value ?? 0) > (a.value ?? 0)) ? b : a);
        const severity = top.severity as Severity;
        const isWorst = !before || (severity === "critical" && before.severity === "warning") || (severity === before.severity && current.length >= before.count);
        const confirmed = alerted.has(rule) || !!before?.confirmed ||
          (!joinsOnly(rule) && !!before && !before.over && before.current.some((id) => current.includes(id)));
        problems[rule] = {
          ruleType: rule,
          severity: before ? worst(before.severity, severity) : severity,
          title: isWorst ? top.title : before.title,
          description: isWorst ? top.description : before.description,
          firstSeen: before?.firstSeen ?? at,
          lastSeen: at,
          count: current.length,
          most: Math.max(current.length, before?.most ?? 0),
          details: isWorst ? top.metadata : before.details,
          current: current.slice(0, MAX_CURRENT),
          confirmed,
          over: false,
        };
        if (confirmed && !before?.confirmed) joined.push(rule);
      }

      if (completed) {
        for (const [rule, p] of Object.entries(problems)) {
          if (found.has(rule) || p.over || sourceOf(rule) !== completed.source) continue;
          if (p.current.some((id) => completed.keepOpen?.has(id))) continue;
          // It wasn't there twice in a row, so nothing has started
          if (!row?.openedAt) { delete problems[rule]; continue; }
          p.current = [];
          p.count = 0;
          p.over = completed.source !== "connections" || now.getTime() - Date.parse(p.lastSeen) >= QUIET_MS;
        }
      }

      const all = Object.values(problems);
      const lasting = all.filter(counts);
      if (!row?.openedAt && lasting.length === 0) {
        if (row) await tx.delete(incidents).where(eq(incidents.id, row.id));
        continue;
      }

      const open = !!row?.openedAt || lasting.some((p) => p.confirmed);
      const ended = open && lasting.every((p) => p.over);
      const startedAt = new Date(Math.min(...lasting.map((p) => Date.parse(p.firstSeen)), row?.openedAt ? row.startedAt.getTime() : Infinity));
      const lastSeenAt = new Date(Math.max(...lasting.map((p) => Date.parse(p.lastSeen))));
      const severity = severityOf(problems, row?.severity ?? "warning");
      const news: Activity[] = [];
      if (open && !row?.openedAt) news.push({ at, kind: "opened" });
      else if (open) {
        news.push(...joined.map((rule): Activity => ({ at, kind: "joined", text: rule })));
        if (severity !== row!.severity) news.push({ at, kind: "worse" });
      }
      if (ended) news.push({ at: lastSeenAt.toISOString(), kind: "ended" });

      const values = {
        severity,
        title: titleOf(lasting),
        startedAt,
        lastSeenAt,
        openedAt: row?.openedAt ?? (open ? now : null),
        endedAt: ended ? lastSeenAt : null,
        problems,
        activity: withActivity({ activity: row?.activity ?? [] }, ...news),
      };
      const [saved] = row
        ? await tx.update(incidents).set(values).where(eq(incidents.id, row.id)).returning()
        : await tx.insert(incidents).values({ monitoredDbId, groupKey: group, createdAt: now, ...values }).returning();
      if (!open) continue;
      if (ended) result.ended.push(saved);
      else result.open.set(group, saved);
      if (news.length) result.changed.add(group);
    }
    return result;
  });
}

export const openIncidents = (monitoredDbId: string, groups?: string[]) =>
  db.select().from(incidents).where(and(
    eq(incidents.monitoredDbId, monitoredDbId),
    isNull(incidents.endedAt),
    groups ? inArray(incidents.groupKey, groups) : undefined
  ));
