import type { FindingStep } from "../components/ui/Finding";
import type { Problem, Session } from "./api";
import { formatBytes, formatDuration, formatMs, formatNumber, plural } from "./format";
import { countStates, isOpenTransaction } from "./sessions";

/* ===================================================================
   Problems — puts what the collector found into words: what was seen,
   where, why, and what to do. Problems of one kind become one finding.
   =================================================================== */

export interface ProblemView {
  /** Stays the same while the problem lasts, so a chosen one stays chosen. */
  key: string;
  severity: "warning" | "critical";
  title: string;
  steps: FindingStep[];
  fix?: { sql: string; note: string };
  /** A page of the database with more about it. */
  more?: { label: string; segment: string };
  /** The full description, for problems without a text of their own. */
  text?: string;
  /** When its alert fired. */
  since: string | null;
  incidentId: string | null;
}

type Text = Omit<ProblemView, "key" | "severity" | "since" | "incidentId">;

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;
const terminate = (pids: number[]) =>
  pids.length === 1
    ? `SELECT pg_terminate_backend(${pids[0]});`
    : `SELECT pg_terminate_backend(pid)\nFROM unnest(ARRAY[${pids.join(", ")}]) AS pid;`;
const short = (sql: string, length = 60) => (sql.length > length ? `${sql.slice(0, length).trimEnd()}…` : sql);
const byMost = (counts: Map<string, number>) => [...counts].sort((a, b) => b[1] - a[1]);

function countBy<T>(items: T[], key: (item: T) => string): [string, number][] {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return byMost(counts);
}

/** Problems of the same kind, which one text covers. */
const GROUP: Record<string, string> = { blocking_chain: "locks", lock_queue_storm: "locks" };

function locks(problems: Problem[], sessions: Session[]): Text {
  const storms = problems.filter((p) => p.type === "lock_queue_storm");
  const chains = problems.filter((p) => p.type === "blocking_chain");

  const blocked = new Map<number, number>();
  for (const { details } of storms) blocked.set(num(details.root_pid), num(details.blocked_count));
  for (const [pid, count] of countBy(chains, (p) => String(p.details.blocking_pid))) {
    blocked.set(Number(pid), Math.max(count, blocked.get(Number(pid)) ?? 0));
  }
  // The cause is the session that doesn't wait itself, even if another one blocks more
  const waits = (pid: number) =>
    chains.some((p) => p.details.blocked_pid === pid) || sessions.some((s) => s.pid === pid && s.blockingPid !== null);
  // Those that wait directly, and those that wait for them
  const waitsFor = new Map<number, number>();
  for (const { details: d } of chains) waitsFor.set(num(d.blocked_pid), num(d.blocking_pid));
  for (const s of sessions) if (s.blockingPid !== null) waitsFor.set(s.pid, s.blockingPid);
  const leadsTo = (pid: number, target: number) => {
    const seen = new Set<number>();
    for (let next = waitsFor.get(pid); next !== undefined && !seen.has(next); next = waitsFor.get(next)) {
      if (next === target) return true;
      seen.add(next);
    }
    return false;
  };
  for (const [pid, count] of blocked) {
    blocked.set(pid, Math.max(count, [...waitsFor.keys()].filter((waiting) => waiting !== pid && leadsTo(waiting, pid)).length));
  }
  const [[root, count]] = [...blocked].sort((a, b) => Number(waits(a[0])) - Number(waits(b[0])) || b[1] - a[1]);

  const session = sessions.find((s) => s.pid === root);
  const storm = storms.find((p) => p.details.root_pid === root);
  const statement = session?.queryText || str(storm?.details.root_query);
  const longest = Math.max(0, ...chains.map((p) => num(p.details.duration_seconds)));
  const idle = session && isOpenTransaction(session);
  const roots = [...blocked.keys()].filter((pid) => !waits(pid)).length;

  return {
    title: `Session ${root} is blocking ${plural(count, "other", "others")}`,
    steps: [
      {
        label: "What we saw",
        value: `${plural(count, "session")} waiting`,
        note: longest ? `The longest for ${formatDuration(longest)}` : roots > 1 ? `${roots} sessions block others` : undefined,
      },
      {
        label: "Where",
        value: session?.applicationName || `Session ${root}`,
        note: session ? `User ${session.usename || "unknown"}, session ${root}` : undefined,
      },
      {
        label: "Why",
        value: storm?.details.is_ddl
          ? "It is changing a table"
          : idle
            ? "Its transaction was left open"
            : "It holds a lock and is still running",
        note: statement ? short(statement) : undefined,
      },
    ],
    fix: { sql: terminate([root]), note: "Ends the session and undoes what it hasn't committed." },
  };
}

function idleInTransaction(problems: Problem[]): Text {
  const longestFirst = [...problems].sort((a, b) => num(b.details.duration_seconds) - num(a.details.duration_seconds));
  const [worst] = longestFirst;
  const apps = countBy(problems, (p) => str(p.details.application_name) || "Unknown application");
  const [app, count] = apps[0];
  const many = problems.length > 1;
  const query = str(worst.details.query_text);
  return {
    title: many ? `${app} leaves transactions open` : `${app} left a transaction open`,
    steps: [
      {
        label: "What we saw",
        value: `${plural(problems.length, "session")} idle in a transaction`,
        note: `${many ? "The longest for" : "For"} ${formatDuration(num(worst.details.duration_seconds))}`,
      },
      {
        label: "Where",
        value: many && apps.length > 1 ? `${app} has ${count}` : app,
        note: many ? undefined : `Session ${worst.details.pid}`,
      },
      {
        label: "Why",
        value: "No COMMIT or ROLLBACK",
        note: query ? `Last statement: ${short(query, 44)}` : "Often an error path that skips it",
      },
    ],
    fix: {
      sql: terminate(longestFirst.map((p) => num(p.details.pid))),
      note: `Ends ${many ? "these sessions" : "the session"} and undoes what isn't committed. Then make the service always commit or roll back.`,
    },
  };
}

function connectionsUsed(problem: Problem, sessions: Session[]): Text {
  const { details: d } = problem;
  if (!d.max_connections) {
    return {
      title: "The server has no free connections",
      steps: [
        { label: "What we saw", value: "Connection refused", note: "To PG Vitals, and probably to your services" },
        { label: "Why", value: "Every slot is taken", note: "max_connections is reached" },
      ],
      text: "Close idle connections, or restart the service that holds the most.",
    };
  }
  const [top] = countBy(sessions, (s) => s.applicationName || "Unknown application");
  const [, open, , idle] = countStates(sessions.filter((s) => (s.applicationName || "Unknown application") === top?.[0]));
  const used = num(d.connection_count);
  const max = num(d.max_connections);
  return {
    title: `${num(d.percent)}% of your connections are in use`,
    steps: [
      { label: "What we saw", value: `${used} of ${max} taken`, note: `${Math.max(0, max - used)} left for new requests` },
      top
        ? { label: "Where", value: `${top[0]} has ${top[1]}`, note: `Of ${sessions.length} in this database` }
        : { label: "Where", value: "Other databases", note: str(d.by_database) },
      open > idle
        ? { label: "Why", value: `${open} open transactions`, note: "Started, never closed" }
        : idle > 0
          ? { label: "Why", value: `${idle} do nothing`, note: "Its connection pool is larger than it needs" }
          : { label: "Why", value: "All are busy", note: d.pooler_detected ? undefined : "No connection pooler was found" },
    ],
    ...(top && idle > 0 && { fix: endIdle(top[0]) }),
  };
}

const endIdle = (app: string) => ({
  sql:
    `SELECT pg_terminate_backend(pid)\nFROM pg_stat_activity\n` +
    `WHERE application_name = ${quote(app === "Unknown application" || app === "unknown" ? "" : app)}\n` +
    `  AND state = 'idle' AND state_change < now() - interval '10 minutes';`,
  note: "Frees connections that did nothing for 10 minutes. Then set a smaller pool size in the service.",
});

function connectionHog({ details: d }: Problem, sessions: Session[]): Text {
  const app = str(d.application_name) || "unknown";
  const [, open, , idle] = countStates(sessions.filter((s) => (s.applicationName || "unknown") === app));
  return {
    title: `${app} is using up your connections`,
    steps: [
      { label: "What we saw", value: `${num(d.connection_count)} of ${num(d.max_connections)} taken`, note: `${num(d.percent)}% by one service` },
      { label: "Where", value: app },
      open > idle
        ? { label: "Why", value: `${open} open transactions`, note: "Started, never closed" }
        : { label: "Why", value: idle > 0 ? `${idle} do nothing` : "Its pool is too large", note: "Check its pool size" },
    ],
    fix: endIdle(app),
  };
}

function connectionSpike({ details: d }: Problem, sessions: Session[]): Text {
  const [top] = countBy(sessions, (s) => s.applicationName || "Unknown application");
  return {
    title: `Connections jumped by ${num(d.increase_percent)}%`,
    steps: [
      { label: "What we saw", value: `${num(d.previous_count)} to ${num(d.current_count)}`, note: "Between two checks" },
      ...(top ? [{ label: "Where", value: `${top[0]} has ${top[1]}`, note: "The most now" }] : []),
      { label: "Why", value: "A release, traffic or a leak", note: "Compare with your deployments" },
    ],
  };
}

function cpuPressure({ details: d }: Problem): Text {
  const [, count, app, query] = str(d.top_queries).split("\n")[0].match(/^(\d+)x (.*?): ([\s\S]*)$/) ?? [];
  return {
    title: "More queries are running than your CPU can handle",
    steps: [
      { label: "What we saw", value: `About ${num(d.average_on_cpu)} for ${plural(num(d.cpu_cores), "core")}`, note: `${num(d.percent)}% of the CPU cores` },
      app
        ? { label: "Where", value: app, note: `Runs it ${count} times at once` }
        : { label: "Where", value: "Another database", note: "On the same server" },
      { label: "Why", value: query ? "This query runs most" : "None of it runs here", note: query ? short(query) : undefined },
    ],
    more: { label: "See the queries", segment: "/queries" },
    text: "This is an estimate. Confirm it with your hosting provider's CPU graph.",
  };
}

function lockStorm({ details: d }: Problem): Text {
  return {
    title: `${num(d.concurrent_sessions)} sessions write to the same rows`,
    steps: [
      { label: "What we saw", value: `${num(d.concurrent_sessions)} at the same time`, note: `${num(d.lock_waiting_sessions)} of them wait for a lock` },
      { label: "Where", value: str(d.applications) || "Unknown application" },
      { label: "Why", value: "The same statement", note: short(str(d.query_snippet)) },
    ],
    text: "Write in batches, or let fewer workers run this statement at once.",
  };
}

function replication({ details: d }: Problem): Text {
  const replica = str(d.replica_name) || "A replica";
  const stopped = d.time_lag_seconds === undefined;
  return {
    title: stopped ? `${replica} stopped copying` : `${replica} is behind`,
    steps: [
      stopped
        ? { label: "What we saw", value: `State: ${str(d.replication_state) || "unknown"}`, note: "It should be streaming" }
        : { label: "What we saw", value: `${formatDuration(num(d.time_lag_seconds))} behind`, note: "Reads there are old" },
      { label: "Where", value: replica, note: str(d.client_addr) || undefined },
      { label: "Still to copy", value: formatBytes(num(d.byte_lag)) },
    ],
    more: { label: "Open Health", segment: "/health?tab=replication" },
  };
}

function slot({ type, details: d }: Problem): Text {
  const name = str(d.slot_name);
  const active = d.active === true;
  return {
    title: type === "replication_slot_stalled" ? `Nothing reads from ${name}` : `${name} holds ${formatBytes(num(d.retained_bytes))} of WAL`,
    steps: [
      { label: "What we saw", value: `${formatBytes(num(d.retained_bytes))} kept on disk`, note: "It grows until the disk is full" },
      { label: "Where", value: name, note: `A ${str(d.slot_type) || "replication"} slot` },
      { label: "Why", value: active ? "Its reader is slow" : "Its reader is gone" },
    ],
    ...(!active && {
      fix: {
        sql: `SELECT pg_drop_replication_slot(${quote(name)});`,
        note: "Only if you don't need this replica or consumer any more. Otherwise start it again.",
      },
    }),
    more: { label: "Open Health", segment: "/health?tab=replication" },
  };
}

function planRegression({ details: d }: Problem): Text {
  const fix = str(d.remediation_sql);
  // Older alerts only have the shapes
  const isSame = d.same_plan ?? (!!d.old_plan_shape && d.old_plan_shape === d.new_plan_shape);
  return {
    title: "A query got a worse plan",
    steps: [
      { label: "What we saw", value: `Cost ${formatNumber(num(d.old_cost))} to ${formatNumber(num(d.new_cost))}`, note: str(d.summary) || undefined },
      { label: "Where", value: d.queryid ? `Query ${d.queryid}` : "One query" },
      { label: "Why", value: isSame ? "The same plan costs more now" : "PostgreSQL chose another plan", note: str(d.reason) || undefined },
    ],
    ...(fix && { fix: { sql: fix, note: "Check it on a copy of your data first." } }),
    more: { label: "Compare the plans", segment: d.queryid ? `/plans?query=${d.queryid}` : "/plans" },
  };
}

function poolExhaustion({ details: d }: Problem): Text {
  return {
    title: str(d.pool_name) ? `The pool ${str(d.pool_name)} is full` : "A connection pool is full",
    steps: [
      { label: "What we saw", value: `${plural(num(d.cl_waiting), "client")} waiting`, note: num(d.max_wait_ms) ? `The first one for ${formatMs(num(d.max_wait_ms))}` : "For a connection from PgBouncer" },
      { label: "Where", value: str(d.pool_name), note: str(d.user_name) ? `User ${str(d.user_name)}` : undefined },
      { label: "Why", value: `${num(d.sv_active)} of its connections are busy`, note: `${num(d.sv_idle)} free` },
    ],
    more: { label: "Open Pooler", segment: "/pooler" },
  };
}

function monitoringFailure({ details: d }: Problem): Text {
  return {
    title: "PG Vitals can't reach this database",
    steps: [
      { label: "What we saw", value: `${plural(num(d.consecutive_failures), "failed check")} in a row` },
      { label: "Why", value: "The connection failed", note: str(d.last_error) || undefined },
    ],
    text: "Check that the database runs, and that its address and password haven't changed.",
  };
}

const TEXTS: Record<string, (problems: Problem[], sessions: Session[]) => Text> = {
  locks,
  idle_in_transaction: idleInTransaction,
  connection_exhaustion: ([p], sessions) => connectionsUsed(p, sessions),
  connection_hog: ([p], sessions) => connectionHog(p, sessions),
  connection_spike: ([p], sessions) => connectionSpike(p, sessions),
  cpu_pressure: ([p]) => cpuPressure(p),
  micro_query_lock_storm: ([p]) => lockStorm(p),
  replication_lag: ([p]) => replication(p),
  wal_retention_risk: ([p]) => slot(p),
  replication_slot_stalled: ([p]) => slot(p),
  plan_regression: ([p]) => planRegression(p),
  pool_exhaustion: ([p]) => poolExhaustion(p),
  monitoring_failure: ([p]) => monitoringFailure(p),
};

/** Kinds where one text covers all problems. Others get a text each. */
const TOGETHER = new Set(["locks", "idle_in_transaction"]);
/** What to show first among problems that are equally severe: the cause before what it leads to. */
const ORDER = ["monitoring_failure", "locks", "connection_exhaustion", "connection_hog", "idle_in_transaction"];
const orderOf = (key: string) => (ORDER.indexOf(key.split(" ")[0]) + 1 || ORDER.length + 1);

const readable = (type: string) => type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, " ");

/** What tells two problems of one type apart. */
const subject = ({ id, details: d }: Problem) =>
  String(d.application_name ?? d.replica_name ?? d.slot_name ?? d.pool_name ?? d.queryid ?? id);

/** The worst first. `sessions` are those of the same moment, and make the texts more exact. */
export function describeProblems(problems: Problem[], sessions: Session[] = []): ProblemView[] {
  const groups = new Map<string, Problem[]>();
  for (const p of problems) {
    const type = GROUP[p.type] ?? p.type;
    const single = ["connection_exhaustion", "connection_spike", "cpu_pressure", "monitoring_failure"].includes(type);
    const key = TOGETHER.has(type) || single ? type : `${type} ${subject(p)}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }

  return [...groups]
    .map(([key, group]): ProblemView => {
      const [first] = group;
      const write = TEXTS[GROUP[first.type] ?? first.type];
      const text: Text = write
        ? write(group, sessions)
        : { title: first.title ?? readable(first.type), steps: [], text: first.description ?? undefined };
      const dates = group.flatMap((p) => (p.since ? [p.since] : [])).sort();
      return {
        key,
        severity: group.some((p) => p.severity === "critical") ? "critical" : "warning",
        since: dates[0] ?? null,
        incidentId: group.find((p) => p.incidentId)?.incidentId ?? null,
        ...text,
      };
    })
    .sort(
      (a, b) =>
        Number(b.severity === "critical") - Number(a.severity === "critical") || orderOf(a.key) - orderOf(b.key)
    );
}

