import type { LogInsight } from "./api";
import { plural } from "./format";

/* ===================================================================
   Server Events — deadlocks, rollbacks and other things PostgreSQL
   counts. A check every 5 minutes notes them; checks in a row that saw
   the same become one event.
   =================================================================== */

export const EVENT_TYPES = [
  "deadlock", "high_rollback_rate", "lock_contention", "aborted_transaction", "checkpoint_pressure", "replication_conflict",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export interface ServerEvent {
  /** The id of its first check, which stays the same while it goes on. */
  id: string;
  type: string;
  severity: "critical" | "warning" | "neutral";
  /** How often it happened. For states, the most seen at once. */
  count: number;
  /** For rollbacks: percent of all transactions, in the checks that know it. */
  share: number | null;
  from: string;
  to: string;
  checks: number;
  message: string;
  sampleQuery: string | null;
  userName: string | null;
}

/** Checks are 5 minutes apart. One may be missing in between. */
const MAX_GAP_MS = 11 * 60_000;
/** These count what is there at the moment, so adding them up would count a session again at every check. */
const STATES = new Set(["lock_contention", "aborted_transaction"]);
const SEVERITY = { error: "critical", warning: "warning", info: "neutral" } as const;
const RANK = { critical: 2, warning: 1, neutral: 0 };

/** Rollbacks were once judged by their number alone, which says little about a busy service. */
const severityOf = (i: LogInsight): ServerEvent["severity"] =>
  i.errorType === "high_rollback_rate" && i.share === null ? "warning" : (SEVERITY[i.severity] ?? "neutral");

/** Newest first. */
export function toEvents(insights: LogInsight[]): ServerEvent[] {
  const latest = new Map<string, ServerEvent>();
  const events: ServerEvent[] = [];
  // Rollbacks and transactions of the checks with a share. Older ones have none, and don't hide it for the rest.
  const known = new Map<ServerEvent, { count: number; transactions: number }>();
  const measure = (event: ServerEvent, { errorCount, share }: LogInsight) => {
    if (!share) return;
    const { count, transactions } = known.get(event) ?? { count: 0, transactions: 0 };
    const sum = { count: count + errorCount, transactions: transactions + errorCount / share };
    known.set(event, sum);
    event.share = sum.count / sum.transactions;
  };
  for (const i of [...insights].sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt))) {
    const severity = severityOf(i);
    const last = latest.get(i.errorType);
    if (last && Date.parse(i.capturedAt) - Date.parse(last.to) <= MAX_GAP_MS) {
      last.to = i.capturedAt;
      last.checks++;
      measure(last, i);
      last.count = STATES.has(i.errorType) ? Math.max(last.count, i.errorCount) : last.count + i.errorCount;
      if (RANK[severity] > RANK[last.severity]) last.severity = severity;
      last.message = i.errorMessage;
      last.sampleQuery = i.sampleQuery ?? last.sampleQuery;
      last.userName = i.userName ?? last.userName;
      continue;
    }
    const event: ServerEvent = {
      id: i.id, type: i.errorType, severity, count: i.errorCount, share: i.share, from: i.capturedAt, to: i.capturedAt, checks: 1,
      message: i.errorMessage, sampleQuery: i.sampleQuery, userName: i.userName,
    };
    measure(event, i);
    latest.set(i.errorType, event);
    events.push(event);
  }
  return events.sort((a, b) => Date.parse(b.to) - Date.parse(a.to));
}

interface EventText {
  name: string;
  title: (count: number, share: number | null) => string;
  why: string;
  todo: string[];
  /** Settings or SQL that help. */
  code?: { text: string; note: string };
  links?: { label: string; path: string }[];
}

export const EVENT_TEXTS: Record<EventType, EventText> = {
  deadlock: {
    name: "Deadlocks",
    title: (n) => plural(n, "deadlock"),
    why: "Two transactions each waited for a row the other one had locked. PostgreSQL ended one of them so that the other could go on. The service got an error.",
    todo: [
      "Change rows in the same order everywhere, for example by ID.",
      "Keep transactions short, and don't call other services inside them.",
      "For job queues, use SELECT … FOR UPDATE SKIP LOCKED.",
      "In the service, try the transaction again after a deadlock.",
    ],
    code: {
      text: "log_lock_waits = on",
      note: "PostgreSQL writes the statements of every deadlock to its own log. PG Vitals can't read it: open it on the server, or in the console of your hosting provider. This setting also logs long waits for locks.",
    },
    links: [
      { label: "Queries that write", path: "/queries?filter=dml" },
      { label: "Missing indexes", path: "/indexes" },
    ],
  },
  high_rollback_rate: {
    name: "Rollbacks",
    title: (n, share) => (share === null ? `${plural(n, "transaction")} rolled back` : `${Math.round(share)}% of transactions rolled back`),
    why: "A transaction is undone when a statement in it fails or the service cancels it. Common causes are values that break a rule such as UNIQUE, timeouts and deadlocks. Some services roll back on purpose, for example after reading. A share that stays the same for days is often normal.",
    todo: ["Look for database errors in the log of your service from this time.", "Use INSERT … ON CONFLICT where duplicates are normal."],
    links: [{ label: "Queries", path: "/queries" }],
  },
  lock_contention: {
    name: "Waits for locks",
    title: (n) => `${plural(n, "session")} waited for locks`,
    why: "Other sessions had locked the rows or tables they needed. Now shows which session was in the way.",
    todo: ["Find the session that blocks the others, and what it was doing.", "Commit earlier, so locks are held for a shorter time."],
  },
  aborted_transaction: {
    name: "Failed transactions left open",
    title: (n) => `${plural(n, "failed transaction")} left open`,
    why: "A statement failed, and the service neither rolled back nor closed the connection. The session can't do anything else until it does, and keeps its connection.",
    todo: ["Make the service roll back after every error, for example in a finally block."],
    code: { text: "idle_in_transaction_session_timeout = '5min'", note: "Ends such sessions on their own. It also ends other transactions that stay idle for that long." },
  },
  checkpoint_pressure: {
    name: "Early checkpoints",
    title: (n) => `${plural(n, "checkpoint")} started early`,
    why: "So much was written that the WAL reached max_wal_size before the next planned checkpoint. Early checkpoints write a lot at once, which slows down queries.",
    todo: ["Raise max_wal_size, if the disk has room for it.", "Load large amounts of data in smaller parts."],
    code: { text: "SHOW max_wal_size;", note: "Shows the current limit. On a managed database, change it in the parameters of the server." },
    links: [{ label: "Config", path: "/config" }],
  },
  replication_conflict: {
    name: "Canceled on a replica",
    title: (n) => `${plural(n, "query", "queries")} canceled on this replica`,
    why: "The query still needed rows that the primary had already removed. The replica canceled it to keep up.",
    todo: ["Run long reports on a replica of their own.", "Let the replica wait longer, or tell the primary to keep the rows."],
    code: { text: "max_standby_streaming_delay = '5min'\nhot_standby_feedback = on", note: "The first lets the replica fall behind for longer. The second can make tables on the primary grow." },
  },
};

export const isEventType = (type: string | null): type is EventType => EVENT_TYPES.includes(type as EventType);
export const eventName = (type: string) => (isEventType(type) ? EVENT_TEXTS[type].name : type.replace(/_/g, " "));
export const eventTitle = (e: ServerEvent) => (isEventType(e.type) ? EVENT_TEXTS[e.type].title(e.count, e.share) : e.message);
