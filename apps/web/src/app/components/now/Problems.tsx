"use client";

import Link from "next/link";
import { formatAge, formatTime, plural } from "../../lib/format";
import type { ProblemView } from "../../lib/problems";
import CodeBlock from "../ui/CodeBlock";
import Finding from "../ui/Finding";
import Tag from "../ui/Tag";
import styles from "./Problems.module.css";

/** The chosen problem with its cause and fix, and the others to choose from. */
export default function Problems({
  dbId,
  problems,
  chosen,
  onChoose,
  moment,
  now,
  isPast,
  waiting,
}: {
  dbId: string;
  problems: ProblemView[];
  chosen: string | null;
  onChoose: (key: string) => void;
  /** The moment shown. */
  moment: number;
  now: number;
  isPast: boolean;
  /** Sessions that wait for another one. A short wait isn't a problem yet. */
  waiting: number;
}) {
  if (problems.length === 0 && waiting > 0) {
    return (
      <Finding title={isPast ? "Only a short wait at this moment" : "A short wait, not a problem yet"} steps={[]}>
        <p className={styles.calm}>
          {plural(waiting, "session")} {isPast ? "waited" : waiting === 1 ? "waits" : "wait"} for another. Most waits end within seconds.
          {!isPast && " If this one lasts, the cause and the fix appear here."}
        </p>
      </Finding>
    );
  }
  if (problems.length === 0) {
    return (
      <Finding title={isPast ? "Nothing was wrong at this moment" : "Nothing is wrong right now"} steps={[]}>
        <p className={styles.calm}>
          {isPast
            ? "The marks on the time bar show when something was."
            : "PG Vitals checks connections, locks, long transactions, CPU, replicas and query plans, and shows problems here."}
        </p>
      </Finding>
    );
  }

  const problem = problems.find((p) => p.key === chosen) ?? problems[0];
  return (
    <Finding title={problem.title} steps={problem.steps}>
      {problem.text && <p>{problem.text}</p>}
      {problem.fix && <CodeBlock code={problem.fix.sql} copyLabel="Copy the fix" />}
      <div className={styles.foot}>
        {problem.fix && (
          <p>
            {isPast && (
              <strong>This is how it looked at {formatTime(moment)}. Go back to live and check before you run anything. </strong>
            )}
            {problem.fix.note}
          </p>
        )}
        {problem.incidentId && <Link href={`/databases/${dbId}/incidents?incident=${problem.incidentId}`}>Why it happens, and what changed first</Link>}
        {problem.more && <Link href={`/databases/${dbId}${problem.more.segment}`}>{problem.more.label}</Link>}
        {problem.since && <span>Open for {formatAge((isPast ? moment : now) - Date.parse(problem.since))}</span>}
      </div>
      {problems.length > 1 && (
        <div role="group" aria-label="Problems" className={styles.list}>
          {problems.map((p) => (
            <button key={p.key} type="button" aria-pressed={p === problem} onClick={() => onChoose(p.key)}>
              <Tag tone={p.severity}>{p.severity === "critical" ? "Critical" : "Warning"}</Tag>
              {p.title}
            </button>
          ))}
        </div>
      )}
    </Finding>
  );
}
