import type { Incident, Problem } from "./api";
import { describeProblems, type ProblemView } from "./problems";

/* ===================================================================
   Hints — names of the rules, and incidents as a file
   =================================================================== */

export const RULES: Record<string, string> = {
  idle_in_transaction_long: "Open transaction",
  blocking_chain_long: "Blocked session",
  lock_queue_storm: "Queue behind a lock",
  micro_query_lock_storm: "Many writes to the same rows",
  connection_hog: "Service with many connections",
  connection_exhaustion: "Connections nearly used up",
  connection_spike: "Jump in connections",
  cpu_pressure: "CPU pressure",
};

export const ruleName = (rule: string) => RULES[rule] ?? `${rule.charAt(0).toUpperCase()}${rule.slice(1).replace(/_/g, " ")}`;

/** The same words as on the Now page. */
export function describeIncident(incident: Incident): ProblemView {
  const { id, type, severity, title, description, details, firstSeen } = incident;
  const problem: Problem = { id, type, title, description, details, since: firstSeen, severity: severity === "critical" ? "critical" : "warning" };
  const view = describeProblems([problem])[0];
  // One session can block many, and each is a row here
  if (type !== "blocking_chain" || !details.blocked_pid) return view;
  return { ...view, title: `Session ${details.blocked_pid} waits for session ${details.blocking_pid}` };
}

export const durationOf = ({ firstSeen, lastSeen }: Incident) => (Date.parse(lastSeen) - Date.parse(firstSeen)) / 1000;

/** Names an incident in an address: its problem, and a moment when it was there. It stays true while it goes on. */
export const addressOf = ({ problem, lastSeen }: Incident) => `${problem}.${Date.parse(lastSeen)}`;

export function findIncident<T extends Incident>(incidents: T[], address: string | null): T | undefined {
  const [problem, at] = address?.split(".") ?? [];
  return incidents.find((i) => i.problem === problem && Date.parse(i.firstSeen) <= Number(at) && Number(at) <= Date.parse(i.lastSeen));
}

const COLUMNS = ["first_seen", "last_seen", "duration_seconds", "checks", "still_going_on", "severity", "rule", "title", "description", "details"];

/** A spreadsheet runs a text that starts like this as a formula. */
const cell = (value: string | number | boolean) => {
  const text = typeof value === "string" && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function toCsv(incidents: Incident[]): string {
  const rows = incidents.map((i) =>
    [i.firstSeen, i.lastSeen, Math.round(durationOf(i)), i.checks, i.ongoing, i.severity, i.ruleType, i.title, i.description, JSON.stringify(i.details)].map(cell).join(",")
  );
  return [COLUMNS.join(","), ...rows].join("\r\n");
}
