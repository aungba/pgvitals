import { changeOf, find, timeOf, type Facts, type TableFact } from "../facts.js";
import { time, type Cause } from "../types.js";
import { ident, num } from "../words.js";
import { concurrently } from "./sessions.js";

/* ===================================================================
   Causes of a worse plan
   =================================================================== */

const DEAD_PCT = 20;
const GROWN = 1.2;
/** Autovacuum analyzes a table when 10% of its rows changed, so this many means that it doesn't keep up. */
const CHANGED_PCT = 20;
/** The numbers of a smaller table jump all the time. */
const MIN_ROWS = 1000;
/** Named one by one in the text. */
const LISTED = 3;

export function planCauses(facts: Facts): Cause[] {
  const { plan, schema } = facts;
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

  causes.push(...tableCauses(facts, plan.tables));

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

interface Suspect {
  table: TableFact;
  dead: boolean;
  stale: boolean;
  grown: boolean;
}

const changedPct = (t: TableFact) => (t.changedRows === null ? null : (t.changedRows / Math.max(t.live, 1)) * 100);
const analyzed = (t: TableFact) => (t.analyzedAt ? `last analyzed at ${time(t.analyzedAt)}` : "never analyzed");

function suspect(t: TableFact): Suspect | null {
  const rows = t.deadPct < 100 ? t.live / (1 - t.deadPct / 100) : Infinity;
  if (t.planChanged === false || rows < MIN_ROWS) return null;
  const found = {
    table: t,
    dead: t.deadPct >= DEAD_PCT,
    // By its changes, not its age: a table that nobody writes to keeps the right statistics for ever
    stale: (t.changedRows ?? 0) >= MIN_ROWS && changedPct(t)! >= CHANGED_PCT,
    grown: !!t.liveBefore && t.live >= t.liveBefore * GROWN,
  };
  return found.dead || found.stale || found.grown ? found : null;
}

/** Tables with many dead rows, old statistics or more rows. Partitions of one table are one cause. */
function tableCauses(facts: Facts, tables: TableFact[]): Cause[] {
  const groups = new Map<string, Suspect[]>();
  for (const t of tables) {
    const s = suspect(t);
    const key = t.partitionOf ? `partitions of ${t.partitionOf}` : t.name;
    if (s) groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  if (!groups.size) {
    if (!tables.length) return [];
    const rest = tables.length - LISTED;
    return [{
      id: "statistics", title: "Dead rows or old statistics", verdict: "ruled_out", why: "",
      evidence: [
        // Those whose part of the plan changed say the most
        ...[...tables].sort((a, b) => Number(a.planChanged === false) - Number(b.planChanged === false)).slice(0, LISTED).map((t) => ({
          kind: "against" as const,
          text: t.planChanged === false
            ? `${t.name}: its part of the plan is the same as before.`
            : `${t.name}: ${num(t.deadPct)}% dead rows, ${t.changedRows === null ? "" : `${num(t.changedRows)} rows changed since it was `}${analyzed(t)}.`,
        })),
        ...(rest > 0 ? [{ kind: "against" as const, text: `${rest} more ${rest === 1 ? "table was" : "tables were"} checked.` }] : []),
      ],
    }];
  }
  return [...groups].map(([key, all]) => tableCause(facts, key, all));
}

function tableCause(facts: Facts, key: string, all: Suspect[]): Cause {
  const [dead, stale] = [all.some((s) => s.dead), all.some((s) => s.stale)];
  const first = all[0].table.name;
  const others = all.length - 1;
  const whose = others ? `${first} and ${others} more ${others === 1 ? "partition" : "partitions"}` : first;
  // A single table is named in the title
  const of = (t: TableFact) => (others ? `${t.name}: ` : "");
  const evidence = all.slice(0, LISTED).flatMap((s): Cause["evidence"] => {
    const t = s.table;
    const line = changeOf(facts, `dead ${t.name}`);
    return [
      s.dead
        ? { kind: "for", text: `${of(t)}${num(t.deadPct)}% of ${others ? "the" : "its"} rows are dead${line ? `, up from ${num(line.before)}% at ${time(timeOf(facts.slots, line.index))}` : ""}.` }
        : { kind: "against", text: `${of(t)}only ${num(t.deadPct)}% of ${others ? "the" : "its"} rows are dead.` },
      ...(s.grown ? [{ kind: "for" as const, text: `${of(t)}it grew from ${num(t.liveBefore!)} to ${num(t.live)} rows.` }] : []),
      t.changedRows === null
        ? { kind: "unknown", text: `${of(t)}how many rows changed since it was ${analyzed(t)}.` }
        : { kind: s.stale ? "for" : "against", text: `${of(t)}${num(t.changedRows)} rows changed since it was ${analyzed(t)}.` },
    ];
  }).map((e) => ({ ...e, text: others ? e.text : e.text[0].toUpperCase() + e.text.slice(1) }));
  const sql = (each: (s: Suspect) => string) => all.map(each).join("\n");

  return {
    id: `statistics ${key}`,
    title: dead ? `${whose} ${others ? "have" : "has"} many dead rows` : stale ? `The statistics of ${whose} are old` : `${whose} grew`,
    verdict: "possible",
    why: dead || stale
      ? "PostgreSQL chooses a plan by its statistics about the table. When they don't fit any more, it can choose a bad one."
      : "With more rows there is more to read, also with a good plan.",
    evidence: [...evidence, ...(all.length > LISTED ? [{ kind: "for" as const, text: `${all.length - LISTED} more partitions look the same.` }] : [])],
    // Statistics that are up to date don't get better
    ...((dead || stale) && {
      now: { title: "Renew its statistics", text: "Safe while the database is in use.", sql: sql((s) => `${s.dead ? "VACUUM ANALYZE" : "ANALYZE"} ${ident(s.table.name)};`) },
      later: {
        title: "Stop it from coming back", text: `Let autovacuum look at ${others ? "these tables" : "this table"} more often:`,
        sql: sql((s) => `ALTER TABLE ${ident(s.table.name)} SET (\n  autovacuum_vacuum_scale_factor = 0.05,\n  autovacuum_analyze_scale_factor = 0.02\n);`),
      },
    }),
  };
}
