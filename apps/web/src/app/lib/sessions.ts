import type { BlockedSession } from "../components/ui/BlockingTree";
import type { Session } from "./api";
import { formatDuration } from "./format";

/* ===================================================================
   Sessions — what each session is doing, who waits for whom, and
   which ones are worth a look
   =================================================================== */

/** Running or idle in a transaction for longer than this is worth a look. */
export const LONG_SECONDS = 30;

export type SessionState = "blocking" | "waiting" | "open" | "active" | "idle" | "unknown";

export const isOpenTransaction = (s: Session) => s.state?.startsWith("idle in transaction") ?? false;

export const serviceOf = (s: Session) => s.applicationName || "(no name)";

/** How many sessions wait directly for each session, by pid. */
export function countBlocked(sessions: Session[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const { blockingPid } of sessions) {
    if (blockingPid !== null) counts.set(blockingPid, (counts.get(blockingPid) ?? 0) + 1);
  }
  return counts;
}

export function stateOf(s: Session, blocked: Map<number, number>): SessionState {
  if (blocked.has(s.pid)) return "blocking";
  if (s.blockingPid !== null || (s.state === "active" && s.waitEventType === "Lock")) return "waiting";
  if (isOpenTransaction(s)) return "open";
  if (s.state === "active" || s.state === "fastpath function call") return "active";
  if (s.state === "idle") return "idle";
  return "unknown";
}

/** The parts of a bar or ring: active, open transaction, waiting, idle, and not known. */
export function countStates(sessions: Session[]): [number, number, number, number, number] {
  const counts: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  for (const s of sessions) {
    // A blocking session counts as what it does itself
    const state = stateOf(s, new Map());
    counts[{ active: 0, open: 1, waiting: 2, idle: 3, unknown: 4, blocking: 4 }[state]]++;
  }
  return counts;
}

const RANK: Record<SessionState, number> = { blocking: 0, waiting: 1, open: 2, active: 3, idle: 4, unknown: 5 };

/** Sessions that block, wait, or have been busy for long. The worst come first. */
export function sessionsToLookAt(sessions: Session[]): Session[] {
  const blocked = countBlocked(sessions);
  return sessions
    .map((s) => ({ s, state: stateOf(s, blocked) }))
    .filter(
      ({ s, state }) =>
        state === "blocking" ||
        state === "waiting" ||
        ((state === "open" || state === "active") && (s.stateDurationSeconds ?? 0) >= LONG_SECONDS)
    )
    .sort(
      (a, b) =>
        RANK[a.state] - RANK[b.state] ||
        // A session that waits itself isn't the cause
        Number(a.s.blockingPid !== null) - Number(b.s.blockingPid !== null) ||
        (blocked.get(b.s.pid) ?? 0) - (blocked.get(a.s.pid) ?? 0) ||
        (b.s.stateDurationSeconds ?? 0) - (a.s.stateDurationSeconds ?? 0)
    )
    .map(({ s }) => s);
}

/** Every session that waits, below the one it waits for. The biggest tree comes first. */
export function blockingTrees(sessions: Session[]): (BlockedSession & { total: number })[] {
  const byPid = new Map(sessions.map((s) => [s.pid, s]));
  const children = new Map<number, Session[]>();
  for (const s of sessions) {
    if (s.blockingPid !== null) children.set(s.blockingPid, [...(children.get(s.blockingPid) ?? []), s]);
  }

  const seen = new Set<number>();
  const grow = (pid: number): BlockedSession & { total: number } => {
    seen.add(pid);
    const s = byPid.get(pid);
    const blocks = (children.get(pid) ?? [])
      // Two sessions can wait for each other
      .filter((child) => !seen.has(child.pid))
      .sort((a, b) => (b.stateDurationSeconds ?? 0) - (a.stateDurationSeconds ?? 0))
      .map((child) => grow(child.pid));
    return {
      pid,
      // A blocker in another database isn't in this database's list
      service: s ? serviceOf(s) : "Not in this database",
      time: s ? formatDuration(s.stateDurationSeconds ?? 0) : "",
      state: s && (isOpenTransaction(s) ? "idle in transaction" : s.state === "active" ? "running" : (s.state ?? "")),
      blocks,
      total: blocks.reduce((sum, b) => sum + 1 + b.total, 0),
    };
  };

  const roots = [...children.keys()].filter((pid) => (byPid.get(pid)?.blockingPid ?? null) === null);
  const trees = roots.map(grow);
  // What is left waits in a circle, so any of them can be the root
  for (const pid of children.keys()) if (!seen.has(pid)) trees.push(grow(pid));
  return trees.sort((a, b) => b.total - a.total);
}

export type GroupBy = "service" | "user" | "client";

/** Who holds the connections, the most first. The smallest ones are added up when there are many. */
export function groupSessions(sessions: Session[], by: GroupBy, max = 7): { label: string; parts: number[] }[] {
  const labelOf = (s: Session) =>
    by === "service" ? serviceOf(s) : by === "user" ? s.usename || "(unknown)" : s.clientAddr || "(local)";
  const groups = new Map<string, Session[]>();
  for (const s of sessions) groups.set(labelOf(s), [...(groups.get(labelOf(s)) ?? []), s]);

  const sorted = [...groups].sort((a, b) => b[1].length - a[1].length);
  const shown = sorted.length > max ? sorted.slice(0, max - 1) : sorted;
  const rest = sorted.slice(shown.length);
  return [
    ...shown.map(([label, list]) => ({ label, parts: countStates(list) })),
    ...(rest.length ? [{ label: `${rest.length} others`, parts: countStates(rest.flatMap(([, list]) => list)) }] : []),
  ];
}
