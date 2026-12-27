import { changeOf, find, timeOf, type Facts, type QueryFact } from "../facts.js";
import { highest } from "../series.js";
import { time, type Cause, type Evidence } from "../types.js";
import { duration, ident, literal, ms, num, plural, service, shortSql } from "../words.js";

/* ===================================================================
   Causes of problems with sessions, connections and CPU
   =================================================================== */

/** Same slot or the next: checks that far apart can't tell which came first. */
const SAME_TIME = 1;
const has = (facts: Facts, ...rules: string[]) => rules.some((r) => facts.problems[r]);
/** Those of the server. A full pool of PgBouncer says nothing about them. */
const connectionsMatter = (facts: Facts) => has(facts, "connection_exhaustion", "connection_hog", "connection_spike");
const key = (app: string | null) => app ?? "";

/** How many connections were added. Some services can grow while others shrink, so the total alone isn't enough. */
function growth(facts: Facts): number {
  const added = (series: string) => {
    const change = changeOf(facts, series);
    return change?.direction === "up" ? change.peak - change.before : 0;
  };
  return Math.max(added("connections"), facts.services.reduce((sum, s) => sum + added(`connections ${key(s.app)}`), 0));
}

interface Effect { series: string; index: number; text: string }

/** What suffered. A cause has to begin before these, or with them. */
function effects(facts: Facts): Effect[] {
  const at = (series: string, text: (peak: number) => string) => {
    const change = changeOf(facts, series);
    return change?.direction === "up" ? [{ series, index: change.index, text: text(change.peak) }] : [];
  };
  return [
    ...at("connections", () => "connections started to climb"),
    ...at("waiting", () => "sessions started to wait"),
    ...at("cpu", () => "more queries needed CPU"),
  ].sort((a, b) => a.index - b.index);
}

const locked = (facts: Facts) => has(facts, "blocking_chain_long", "lock_queue_storm") || !!facts.blocker;

function openTransactions(facts: Facts): Cause[] {
  const { openTransactions: found, blocker, slots } = facts;
  const relevant = found.filter((o) => o.sessions >= 3 || o.longestSeconds >= 60 || (blocker?.openTransaction && blocker.app === o.app));
  if (relevant.length === 0) {
    return [{ id: "open_transactions", title: "Transactions left open", verdict: "ruled_out", why: "", evidence: [{ kind: "against", text: "No session stayed idle in a transaction." }] }];
  }
  return relevant.map((o): Cause => {
    const name = service(o.app);
    const change = changeOf(facts, `open ${key(o.app)}`);
    const evidence: Evidence[] = [{
      kind: "for",
      text: `${plural(o.sessions, "session")} of ${name} ${o.sessions === 1 ? "was" : "were"} idle in an open transaction, the longest for ${duration(o.longestSeconds)}.`,
    }];
    const mine = !!blocker && (o.pids.includes(blocker.pid) || (blocker.openTransaction && blocker.app === o.app));
    if (mine) evidence.push({ kind: "for", text: `Session ${blocker!.pid}, which ${plural(blocker!.waiting, "other session waits", "other sessions wait")} for, is one of them.` });

    // How much of the growth in connections these sessions explain
    const own = changeOf(facts, `connections ${key(o.app)}`);
    const grown = growth(facts);
    const share = connectionsMatter(facts) && grown > 0 && change ? (change.peak - change.before) / grown : 0;
    if (share >= 0.5) {
      evidence.push({ kind: "for", text: `They keep their connections. ${name} went from ${num(own?.before ?? 0)} to ${num(own?.peak ?? o.sessions)}, which is most of the increase.` });
    }

    // Who holds the lock is known. Then it only has to come before the waiting, not before everything else
    const effect = effects(facts).find((e) => !mine || e.series === "waiting");
    let inTime = true;
    if (change && effect) {
      inTime = change.index <= effect.index + SAME_TIME;
      evidence.push(inTime
        ? { kind: "for", text: `They began at ${time(timeOf(slots, change.index))}, ${change.index < effect.index - SAME_TIME ? "before" : "at the same time as"} ${effect.text}.` }
        : { kind: "against", text: `They only began at ${time(timeOf(slots, change.index))}, after ${effect.text}.` });
    } else if (change) {
      evidence.push({ kind: "for", text: `They began at ${time(timeOf(slots, change.index))}.` });
    }
    const others = facts.openTransactions.filter((x) => x !== o && x.sessions > 0);
    if (others.length === 0 && o.sessions > 1) evidence.push({ kind: "for", text: `All of them belong to ${name}.` });
    evidence.push({ kind: "unknown", text: change ? `Why it began then. A new release would explain it, but PG Vitals doesn't know about releases.` : "Why the transaction wasn't finished." });

    const onlyThis = !locked(facts) && !connectionsMatter(facts) && !has(facts, "cpu_pressure");
    const likely = inTime && (mine || share >= 0.5 || onlyThis);
    const holds = mine && `holds a lock that ${plural(blocker!.waiting, "other session needs", "other sessions need")}.`;
    return {
      id: `open_transactions ${key(o.app)}`,
      title: `${name} leaves transactions open`,
      verdict: likely ? "likely" : inTime ? "possible" : "ruled_out",
      why: o.sessions === 1
        ? `One of its sessions ran a query and never committed. ${holds ? `It ${holds}` : "It keeps its connection and its locks, and VACUUM can't clean up behind it."}`
        : `${o.sessions} of its sessions ran a query and never committed. ${holds ? `${share >= 0.5 ? "They keep their connections, and one" : "One"} of them, ${blocker!.pid}, ${holds}` : "They keep their connections and locks."}`,
      evidence,
      now: {
        title: o.sessions === 1 ? "End the stuck transaction" : "End the stuck transactions",
        text: "Their uncommitted work is undone, and the sessions that wait for them continue.",
        sql: `SELECT pid, pg_terminate_backend(pid)\nFROM pg_stat_activity\nWHERE application_name = ${literal(o.app ?? "")}\n  AND state LIKE 'idle in transaction%'\n  AND state_change < now() - interval '1 minute';`,
      },
      later: {
        title: "Stop it from coming back",
        text: `Commit or roll back in ${name} before slow calls, also when an error happens. As a safety net, PostgreSQL can end such sessions by itself. It applies to new connections:`,
        ...(o.user && { sql: `ALTER ROLE ${ident(o.user)}\n  SET idle_in_transaction_session_timeout = '1min';` }),
      },
    };
  });
}

function lockHolder(facts: Facts): Cause[] {
  const { blocker: b, slots } = facts;
  if (!b) {
    return [{
      id: "lock", title: "A session that blocks others", verdict: locked(facts) ? "unknown" : "ruled_out", why: "",
      evidence: [locked(facts) ? { kind: "unknown", text: "The session that held the lock wasn't seen." } : { kind: "against", text: "No session waited for another." }],
    }];
  }
  // Then the open transaction is the cause, and has its own entry
  if (b.openTransaction) return [];
  const name = service(b.app);
  const waiting = changeOf(facts, "waiting");
  const evidence: Evidence[] = [
    { kind: "for", text: `${plural(b.waiting, "session waits", "sessions wait")} for session ${b.pid} of ${name}, directly or through each other.` },
    ...(b.query ? [{ kind: "for" as const, text: `It runs: ${shortSql(b.query)}` }] : []),
    ...(waiting ? [{ kind: "for" as const, text: `The waiting began at ${time(timeOf(slots, waiting.index))}.` }] : []),
  ];
  // Many short locks after each other, instead of one that is held
  if (b.roots >= 4 && !b.isDdl) {
    return [{
      id: "hot_rows", title: "Many sessions change the same rows", verdict: "possible",
      why: `${b.roots} different sessions took turns at blocking the others, so no single one is stuck. They probably change the same rows at the same time.`,
      evidence: [
        { kind: "for", text: `${b.roots} sessions held the lock one after another.` },
        { kind: "for", text: `At most ${plural(b.waiting, "session")} waited at once.` },
        ...(b.query ? [{ kind: "for" as const, text: `One of them ran: ${shortSql(b.query)}` }] : []),
        { kind: "unknown", text: "Which rows. PostgreSQL doesn't tell." },
      ],
      later: { title: "Stop it from coming back", text: "Change these rows in fewer, shorter transactions: write in batches, or let fewer workers do it at once." },
    }];
  }
  if (!b.query) evidence.push({ kind: "unknown", text: "What it runs. The monitoring user may not see it." });
  return [{
    id: "lock",
    title: b.isDdl ? `A schema change in ${name} locks a table` : `A long statement of ${name} holds a lock`,
    verdict: b.isDdl || (b.seconds ?? 0) >= 5 || b.waiting >= 2 ? "likely" : "possible",
    why: b.isDdl
      ? `Session ${b.pid} changes the structure of a table. Until it is done, ${plural(b.waiting, "other session has", "other sessions have")} to wait, and each new query on that table joins the queue.`
      : `Session ${b.pid} still runs${b.seconds ? ` after ${duration(b.seconds)}` : ""} and holds a lock that ${plural(b.waiting, "other session needs", "other sessions need")}.`,
    evidence,
    now: {
      title: `End session ${b.pid}, or let it finish`,
      text: "Ending it undoes its work so far, and the others continue. The statement only matches that same session.",
      sql: `SELECT pg_terminate_backend(pid)\nFROM pg_stat_activity\nWHERE pid = ${b.pid}\n  AND application_name = ${literal(b.app ?? "")}\n  AND backend_start < ${literal(b.at.toISOString())};`,
    },
    later: b.isDdl
      ? { title: "Stop it from coming back", text: "Let schema changes give up quickly instead of making everyone wait, and try again later. Create indexes with CONCURRENTLY.", sql: "SET lock_timeout = '3s';" }
      : { title: "Stop it from coming back", text: "Split the statement into smaller transactions, so that it holds each lock for a short time." },
  }];
}

function moreConnections(facts: Facts, explained: Set<string>): Cause[] {
  if (!connectionsMatter(facts)) return [];
  const grown = growth(facts);
  const causes: Cause[] = [];
  for (const s of facts.services) {
    const change = changeOf(facts, `connections ${key(s.app)}`);
    const share = grown > 0 && change?.direction === "up" ? (change.peak - change.before) / grown : 0;
    const most = !!facts.maxConnections && s.connections / facts.maxConnections >= 0.5;
    if ((share < 0.4 && !most) || explained.has(key(s.app))) continue;
    const name = service(s.app);
    const idle = s.connections > 0 && s.idle / s.connections >= 0.5;
    const evidence: Evidence[] = [];
    if (share >= 0.4) {
      evidence.push({ kind: "for", text: `${name} went from ${num(change!.before)} to ${plural(change!.peak, "connection")} at ${time(timeOf(facts.slots, change!.index))}. That is ${Math.min(100, Math.round(share * 100))}% of the increase.` });
    } else {
      evidence.push({ kind: "for", text: `${name} has ${s.connections} of the ${facts.maxConnections} connections that the server allows.` });
      if (find(facts, "connections")?.result.state === "steady") evidence.push({ kind: "against", text: "It had about as many before. Something else must have changed, or it was already close to the limit." });
    }
    evidence.push(idle
      ? { kind: "for", text: `${s.idle} of them do nothing, so its connection pool is larger than it needs.` }
      : { kind: "unknown", text: "Whether it is more traffic, or a pool without a limit." });
    // Waiting sessions pile up: then the lock is the cause and this its effect
    const waiting = changeOf(facts, "waiting");
    const effect = !!waiting && !!change && waiting.index <= change.index + SAME_TIME && !!facts.blocker;
    if (effect) evidence.push({ kind: "against", text: `Sessions started to wait for a lock at ${time(timeOf(facts.slots, waiting!.index))}. A service opens more connections when the old ones are stuck.` });
    causes.push({
      id: `connections ${key(s.app)}`,
      title: share >= 0.4 ? `${name} opened many more connections` : `${name} uses most of the connections`,
      verdict: effect || share < 0.4 ? "possible" : share >= 0.6 ? "likely" : "possible",
      why: `${name} holds ${s.connections}${facts.maxConnections ? ` of ${facts.maxConnections}` : ""} connections${idle ? `, and ${s.idle} of them do nothing` : ""}.`,
      evidence,
      now: {
        title: "Free the ones that do nothing",
        text: "Ends connections that did nothing for 10 minutes. The service opens new ones when it needs them.",
        sql: `SELECT pid, pg_terminate_backend(pid)\nFROM pg_stat_activity\nWHERE application_name = ${literal(s.app ?? "")}\n  AND state = 'idle'\n  AND state_change < now() - interval '10 minutes';`,
      },
      later: { title: "Stop it from coming back", text: `Set a smaller pool size in ${name}. Its pool size times its number of instances has to fit in max_connections. PgBouncer lets many clients share few connections.` },
    });
  }
  return causes;
}

function otherDatabases(facts: Facts): Cause[] {
  const line = find(facts, "elsewhere");
  if (!line || line.result.state === "unknown") return [];
  const base = { id: "other_databases", title: "Another database on this server" };
  const total = changeOf(facts, "connections");
  if (line.result.state === "steady" || line.result.change.direction === "down") {
    const n = line.result.state === "steady" ? line.result.before : line.result.change.before;
    return [{ ...base, verdict: "ruled_out", why: "", evidence: [{ kind: "against", text: n < 1 ? "They have no connections." : `Together they stayed at about ${plural(n, "connection")}.` }] }];
  }
  const { change } = line.result;
  const share = total?.direction === "up" ? (change.peak - change.before) / Math.max(1, total.peak - total.before) : 0;
  return [{
    ...base, title: "Another database on this server opened more connections",
    verdict: share >= 0.6 && connectionsMatter(facts) ? "likely" : "possible",
    why: `All databases of a server share its connections. The others went from ${num(change.before)} to ${num(change.peak)}.`,
    evidence: [
      { kind: "for", text: `Their connections rose at ${time(timeOf(facts.slots, change.index))}, from ${num(change.before)} to ${num(change.peak)}.` },
      { kind: "unknown", text: "Which service it is. PG Vitals only sees the sessions of this database." },
    ],
    now: { title: "See who it is", text: "Shows the connections of every database on the server.", sql: "SELECT datname, application_name, count(*)\nFROM pg_stat_activity\nWHERE datname IS NOT NULL\nGROUP BY 1, 2\nORDER BY 3 DESC;" },
    later: { title: "Stop it from coming back", text: "Give each database a limit, so that one can't take the connections of all. Example:", sql: "ALTER DATABASE other_database CONNECTION LIMIT 50;" },
  }];
}

const UNKNOWN_QUERIES = {
  plan: "Your plan doesn't include query history.",
  waiting: "Queries are checked every 5 minutes, and there was no check yet since it began.",
  new: "There are no numbers about queries from before it began.",
  none: "There are no numbers about queries for this time. They need pg_stat_statements.",
};

function moreTraffic(facts: Facts): Cause[] {
  const base = { id: "traffic", title: "More traffic than usual", why: "" };
  if (facts.queries.state !== "known") return [{ ...base, verdict: "unknown", evidence: [{ kind: "unknown", text: UNKNOWN_QUERIES[facts.queries.state] }] }];
  const line = find(facts, "calls");
  if (!line || line.result.state === "unknown") return [{ ...base, verdict: "unknown", evidence: [{ kind: "unknown", text: "There is too little data from before it began." }] }];
  if (line.result.state === "steady") return [{ ...base, verdict: "ruled_out", evidence: [{ kind: "against", text: `About ${num(line.result.before)} queries a minute ran the whole time.` }] }];
  const { change } = line.result;
  if (change.direction === "down") return [{ ...base, verdict: "ruled_out", evidence: [{ kind: "against", text: `Fewer queries ran: ${num(change.peak)} a minute instead of ${num(change.before)}.` }] }];
  const top = facts.queries.changed.filter((q) => q.status === "more_calls" || q.status === "new").sort((a, b) => b.extraMsPerMin - a.extraMsPerMin)[0];
  const matters = has(facts, "cpu_pressure") || (connectionsMatter(facts) && !locked(facts));
  return [{
    ...base,
    title: top?.status === "more_calls" ? "One query runs much more often" : "More traffic than usual",
    verdict: matters && change.peak >= change.before * 1.5 ? (has(facts, "cpu_pressure") && !locked(facts) ? "likely" : "possible") : "possible",
    why: `The database went from ${num(change.before)} to ${num(change.peak)} queries a minute.${top ? ` Most of the extra time goes to: ${shortSql(top.text)}` : ""}`,
    evidence: [
      { kind: "for", text: `Queries rose from ${num(change.before)} to ${num(change.peak)} a minute at ${time(timeOf(facts.slots, change.index))}.` },
      ...(top?.beforeCallsPerMin ? [{ kind: "for" as const, text: `This one ran ${num(top.callsPerMin)} times a minute instead of ${num(top.beforeCallsPerMin)}: ${shortSql(top.text)}` }] : []),
      { kind: "unknown", text: "Who sends it: more users, a retry loop or a new job." },
    ],
    later: { title: "Reduce it", text: "Look for a loop or retries that send the same query again and again, and cache results that rarely change." },
  }];
}

const extraShare = (q: QueryFact) => `${ms(q.extraMsPerMin)} more database time in each minute`;

function slowerQuery(facts: Facts): Cause[] {
  const base = { id: "slow_query", title: "A query that got slower", why: "" };
  if (facts.queries.state !== "known") return [];
  const [q] = facts.queries.changed.filter((c) => c.status === "slower" && c.beforeMs !== null).sort((a, b) => b.extraMsPerMin - a.extraMsPerMin);
  if (!q) return [{ ...base, verdict: "ruled_out", evidence: [{ kind: "against", text: "No query got clearly slower." }] }];
  const text = `${shortSql(q.text)} takes ${ms(q.meanMs)} instead of ${ms(q.beforeMs!)}.`;
  const dropped = facts.schema.find((s) => s.type === "drop_index" && s.table && new RegExp(`\\b${s.table.replace(/[^\w]/g, ".")}\\b`, "i").test(q.text));
  if (locked(facts) && !dropped) {
    return [{ ...base, verdict: "ruled_out", evidence: [{ kind: "for", text }, { kind: "against", text: "Sessions wait for a lock, and that waiting counts as the query's time. So it is an effect, not the cause." }] }];
  }
  const matters = has(facts, "cpu_pressure") || (connectionsMatter(facts) && !!q.beforeMs && q.meanMs >= q.beforeMs * 2);
  return [{
    ...base,
    id: `slow_query ${q.queryid}`,
    title: dropped ? "A query got slower because its index is gone" : "A query got slower",
    verdict: matters && (dropped || q.extraMsPerMin >= 10_000) ? "likely" : "possible",
    why: `${text} That is ${extraShare(q)}.`,
    evidence: [
      { kind: "for", text },
      { kind: "for", text: `It adds ${extraShare(q)}.` },
      ...(dropped ? [{ kind: "for" as const, text: `The index ${dropped.object} was dropped ${dropped.since ? `between ${time(dropped.since)} and ${time(dropped.at)}` : `before ${time(dropped.at)}`}.` }] : []),
      ...(dropped ? [] : [{ kind: "unknown" as const, text: "Why it got slower. Compare its plans on the Plans page." }]),
    ],
    ...(dropped?.definition && { now: { title: "Create the index again", text: "CONCURRENTLY doesn't block writes. It takes longer, and first waits for transactions that are already open.", sql: concurrently(dropped.definition) } }),
  }];
}

export const concurrently = (definition: string) => `${definition.replace(/^CREATE (UNIQUE )?INDEX (?!CONCURRENTLY)/, "CREATE $1INDEX CONCURRENTLY ")};`;

export function sessionCauses(facts: Facts): Cause[] {
  const open = openTransactions(facts);
  // A service whose open transactions explain its connections isn't a second cause
  const explained = new Set(open.filter((c) => c.verdict === "likely").map((c) => c.id.replace(/^open_transactions ?/, "")));
  const pool = facts.problems.pool_exhaustion;
  return [
    ...open,
    ...lockHolder(facts),
    ...slowerQuery(facts),
    ...moreTraffic(facts),
    ...moreConnections(facts, explained),
    ...otherDatabases(facts),
    ...(pool ? [{
      id: "pool", title: `The pool ${pool.details.pool_name ?? ""} of PgBouncer is too small`, verdict: "possible" as const,
      why: `${plural(Number(pool.details.cl_waiting), "client")} waited because every connection of the pool was busy.`,
      evidence: [
        { kind: "for" as const, text: `Busy connections: ${pool.details.sv_active}. Free ones: ${pool.details.sv_idle}.` },
        { kind: "unknown" as const, text: "Whether the pool is too small, or something above keeps its connections busy. A larger pool doesn't help against locks." },
      ],
    }] : []),
  ];
}

/** Whether connections are close to the limit now, for the summary. */
export const usedPercent = (facts: Facts) =>
  facts.maxConnections ? Math.round((highest(find(facts, "connections")?.points ?? [], facts.slots.start, facts.slots.end) / facts.maxConnections) * 100) : null;
