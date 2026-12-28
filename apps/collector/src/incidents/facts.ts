import type { ChangeResult, Points } from "./series.js";
import type { IncidentProblems } from "./types.js";

/* ===================================================================
   Facts — everything the causes are judged by. Read once, then only
   compared, so that each cause can be tested without a database.
   =================================================================== */

export type Unit = "" | "ms" | "/min" | "%" | "bytes" | "MB/min" | "s";

export interface Series {
  key: string;
  label: string;
  /** Whose number it is: a service, a query, a slot. */
  source: string;
  unit: Unit;
  points: Points;
  result: ChangeResult;
}

export interface Slots {
  from: Date;
  to: Date;
  stepMs: number;
  count: number;
  /** Where the incident starts and ends. */
  start: number;
  end: number;
}

export interface Blocker {
  pid: number;
  app: string | null;
  user: string | null;
  openTransaction: boolean;
  seconds: number | null;
  query: string | null;
  isDdl: boolean;
  /** Waiting for it, also through others. */
  waiting: number;
  /** When it was seen. */
  at: Date;
  /** How many sessions took turns at blocking others. */
  roots: number;
}

export interface OpenTransactions {
  app: string | null;
  user: string | null;
  sessions: number;
  longestSeconds: number;
  pids: number[];
}

export interface QueryFact {
  queryid: number;
  text: string;
  meanMs: number;
  beforeMs: number | null;
  callsPerMin: number;
  beforeCallsPerMin: number | null;
  extraMsPerMin: number;
  status: "slower" | "more_calls" | "new" | null;
}

export interface SchemaFact {
  type: string;
  object: string;
  table: string | null;
  /** Found at, and the last check that still saw the old state. */
  at: Date;
  since: Date | null;
  definition: string | null;
}

export interface TableFact {
  name: string;
  liveBefore: number | null;
  live: number;
  deadPct: number;
  deadPctBefore: number | null;
  analyzedAt: Date | null;
  /** Rows inserted, updated and deleted since then. Null if it wasn't measured. */
  changedRows: number | null;
  /** Whether its part of the plan changed. Null if one of the plans isn't known. */
  planChanged: boolean | null;
  /** The name that partitions of one table share in the plan. Null for other tables. */
  partitionOf: string | null;
}

export interface Facts {
  kind: string;
  subject: string;
  slots: Slots;
  startedAt: Date;
  endedAt: Date | null;
  problems: IncidentProblems;
  series: Series[];
  maxConnections: number | null;
  /** Services with the most connections, and what their sessions do. */
  services: { app: string | null; connections: number; idle: number; before: number | null }[];
  blocker: Blocker | null;
  openTransactions: OpenTransactions[];
  /** "plan": the subscription has no query history. "waiting": no check since the start. "new": none before it. */
  queries: { state: "known"; changed: QueryFact[] } | { state: "plan" | "waiting" | "new" | "none" };
  schema: SchemaFact[];
  plan: { text: string; oldIndexes: string[]; newIndexes: string[]; tables: TableFact[] } | null;
  slot: { active: boolean; type: string; retainedBytes: number; inactiveSince: Date | null } | null;
  replica: { state: string; byteLag: number; timeLagSeconds: number | null; writeLagMs: number | null; replayLagMs: number | null } | null;
}

export const find = (facts: Facts, key: string) => facts.series.find((s) => s.key === key);
export const changeOf = (facts: Facts, key: string) => {
  const result = find(facts, key)?.result;
  return result?.state === "changed" ? result.change : null;
};
export const timeOf = ({ from, stepMs }: Slots, index: number) => new Date(from.getTime() + index * stepMs);
