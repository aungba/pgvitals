import { changeOf, find, timeOf, type Facts } from "../facts.js";
import { time, type Cause } from "../types.js";
import { ident, num } from "../words.js";
import { concurrently } from "./sessions.js";

/* ===================================================================
   Causes of a worse plan
   =================================================================== */

const DAY = 24 * 60 * 60_000;
const DEAD_PCT = 20;
const GROWN = 1.2;

export function planCauses(facts: Facts): Cause[] {
  const { plan, schema, slots, startedAt } = facts;
  if (!plan) return [];
  const causes: Cause[] = [];
  const tables = new Set(plan.tables.map((t) => t.name));

  // An index that the old plan used and that is gone is as direct as evidence gets
  const lost = plan.oldIndexes.filter((i) => !plan.newIndexes.includes(i));
  const gone = schema.filter((s) => (s.type === "drop_index" || s.type === "alter_index") && (lost.includes(s.object) || (s.table && tables.has(s.table))));
  const used = gone.find((s) => lost.includes(s.object));
  const change = used ?? gone[0];
  if (change) {
    const what = change.type === "drop_index" ? "dropped" : "changed";
    causes.push({
      id: "index",
      title: used ? `Its index was ${what}` : `An index of its table was ${what}`,
      verdict: used ? "likely" : "possible",
      why: `The query ${used ? "used" : "may have used"} ${change.object}. Without it, PostgreSQL has to read ${change.table ? `more of ${change.table}` : "more rows"}.`,
      evidence: [
        { kind: "for", text: `${change.object} was ${what} ${change.since ? `between ${time(change.since)} and ${time(change.at)}` : `before ${time(change.at)}`}.` },
        ...(used ? [{ kind: "for" as const, text: "The plan from before used this index. The new one doesn't." }] : [{ kind: "unknown" as const, text: "Whether this query used it. The plan from before isn't known." }]),
        { kind: "unknown", text: "Who did it. PostgreSQL doesn't record that unless log_statement is on." },
      ],
      ...(change.definition && { now: { title: "Create the index again", text: "CONCURRENTLY doesn't block writes. It takes longer, and first waits for transactions that are already open.", sql: concurrently(change.definition) } }),
      later: { title: "Find out what changed it", text: "Check the migrations that ran at that time. This records the next schema change in the server's log. Managed databases have it in their settings page instead:", sql: "ALTER SYSTEM SET log_statement = 'ddl';\nSELECT pg_reload_conf();" },
    });
  } else {
    causes.push({
      id: "index", title: "An index was dropped or changed", verdict: lost.length ? "possible" : "ruled_out",
      why: lost.length ? `The plan no longer uses ${lost.join(", ")}, but the index is still there.` : "",
      evidence: [
        ...(lost.length ? [{ kind: "for" as const, text: `The plan from before used ${lost.join(", ")}. The new one doesn't.` }] : []),
        { kind: "against", text: "The schema checks saw no change to the indexes of its tables." },
      ],
    });
  }

  for (const t of plan.tables) {
    const grown = t.liveBefore !== null && t.liveBefore > 0 ? t.live / t.liveBefore : null;
    const old = !t.analyzedAt || startedAt.getTime() - t.analyzedAt.getTime() > 7 * DAY;
    const dead = t.deadPct >= DEAD_PCT;
    if (!dead && !(grown && grown >= GROWN) && !old) continue;
    const line = changeOf(facts, `dead ${t.name}`);
    causes.push({
      id: `statistics ${t.name}`,
      title: dead ? `${t.name} has many dead rows` : `The statistics of ${t.name} are old`,
      verdict: "possible",
      why: "PostgreSQL chooses a plan by its statistics about the table. When they don't fit any more, it can choose a bad one.",
      evidence: [
        ...(dead ? [{ kind: "for" as const, text: `${num(t.deadPct)}% of its rows are dead${line ? `, up from ${num(line.before)}% at ${time(timeOf(slots, line.index))}` : ""}.` }] : [{ kind: "against" as const, text: `Only ${num(t.deadPct)}% of its rows are dead.` }]),
        ...(grown && grown >= GROWN ? [{ kind: "for" as const, text: `It grew from ${num(t.liveBefore!)} to ${num(t.live)} rows.` }] : []),
        old ? { kind: "for", text: t.analyzedAt ? `It was last analyzed at ${time(t.analyzedAt)}.` : "It was never analyzed." } : { kind: "against", text: `It was analyzed at ${time(t.analyzedAt!)}.` },
      ],
      now: { title: "Renew its statistics", text: "Safe while the database is in use.", sql: `${dead ? "VACUUM ANALYZE" : "ANALYZE"} ${ident(t.name)};` },
      later: { title: "Stop it from coming back", text: "Let autovacuum look at this table more often:", sql: `ALTER TABLE ${ident(t.name)} SET (\n  autovacuum_vacuum_scale_factor = 0.05,\n  autovacuum_analyze_scale_factor = 0.02\n);` },
    });
  }
  if (!causes.some((c) => c.id.startsWith("statistics")) && plan.tables.length) {
    causes.push({
      id: "statistics", title: "Dead rows or old statistics", verdict: "ruled_out", why: "",
      evidence: plan.tables.map((t) => ({ kind: "against" as const, text: `${t.name}: ${num(t.deadPct)}% dead rows, analyzed at ${time(t.analyzedAt!)}.` })),
    });
  }

  const calls = find(facts, `calls ${facts.subject}`);
  if (calls && calls.result.state !== "unknown") {
    const steady = calls.result.state === "steady";
    causes.push({
      id: "calls", title: "It runs more often", verdict: "ruled_out", why: "",
      evidence: [{ kind: "against", text: steady ? `It ran about ${num((calls.result as { before: number }).before)} times a minute the whole time.` : "How often a query runs doesn't change its plan." }],
    });
  }
  return causes;
}
