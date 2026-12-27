/* ===================================================================
   What an incident stores, and what an analysis returns
   =================================================================== */

/** Problems of one rule in an incident. */
export interface IncidentProblem {
  ruleType: string;
  severity: "warning" | "critical";
  title: string;
  description: string;
  firstSeen: string;
  lastSeen: string;
  /** How many there were at the latest check, and at most. */
  count: number;
  most: number;
  /** The measurements when it was worst. */
  details: Record<string, unknown>;
  /** Which ones the latest check saw. */
  current: string[];
  /** Raised an alert, or was seen in two checks. */
  confirmed: boolean;
  /** Its check no longer sees it. */
  over: boolean;
}
export type IncidentProblems = Record<string, IncidentProblem>;

export type ActivityKind = "opened" | "joined" | "worse" | "sent" | "reminded" | "acknowledged" | "unacknowledged" | "ended";
export interface Activity {
  at: string;
  kind: ActivityKind;
  /** The rule that joined, the channels that got the message, or who acknowledged. */
  text?: string;
}

export type Verdict = "likely" | "possible" | "ruled_out" | "unknown";
export interface Evidence {
  kind: "for" | "against" | "unknown";
  text: string;
}
export interface Advice {
  title: string;
  text: string;
  sql?: string;
}
/** Times in texts are {{ISO}}, so that each reader sees them in their own time zone. */
export interface Cause {
  id: string;
  title: string;
  verdict: Verdict;
  why: string;
  evidence: Evidence[];
  now?: Advice;
  later?: Advice;
}

/** The cause as it is saved with an incident. */
export interface SavedCause {
  title: string;
  why: string;
  strength: "strong" | "partial";
  at: string;
}

export const time = (at: Date | string | number) => `{{${new Date(at).toISOString()}}}`;

/** For messages, whose readers' time zones aren't known. */
export const inUtc = (text: string) =>
  text.replace(/\{\{([^}]+)\}\}/g, (_, iso: string) => `${iso.slice(11, 16)} UTC`);
