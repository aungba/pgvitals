"use client";

import type { Incident } from "../../lib/api";
import { formatDay, formatDuration, formatTime, plural } from "../../lib/format";
import { describeIncident, durationOf, ruleName } from "../../lib/hints";
import { queriesAround } from "../../lib/queryPeriod";
import { LinkButton } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import DetailsPanel, { Numbers } from "../ui/DetailsPanel";
import Finding from "../ui/Finding";
import layout from "../ui/layout.module.css";

const moment = (at: string) => `${formatDay(at)}, ${formatTime(at)}`;
const readable = (key: string) => {
  const words = key.replace(/_/g, " ").replace(/\b(cpu|pid|wal|sql)\b/g, (short) => short.toUpperCase());
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

/** One problem: what was seen, why, and what to do. */
export default function HintDetails({ dbId, hint, onClose }: { dbId: string; hint: Incident; onClose: () => void }) {
  const { title, steps, fix, more, text } = describeIncident(hint);
  const values = Object.entries(hint.details).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v) && v !== "");
  // Long ones are SQL or a list
  const long = values.filter(([, v]) => String(v).length > 40);

  return (
    <DetailsPanel title={ruleName(hint.ruleType)} onClose={onClose}>
      <Finding title={title} steps={steps}>
        {fix && <><CodeBlock code={fix.sql} /><p>{hint.ongoing ? fix.note : `${fix.note} It is over now, so check first that the session is still the same one.`}</p></>}
      </Finding>
      {text && text !== hint.description && <p>{text}</p>}
      <Numbers
        items={[
          ["First seen", moment(hint.firstSeen)],
          ["Last seen", hint.ongoing ? "In the latest check" : moment(hint.lastSeen)],
          ["Lasted", hint.checks === 1 ? "One check" : formatDuration(durationOf(hint))],
          ["Seen in", plural(hint.checks, "check")],
        ]}
      />
      <section>
        <h3>In the last check that saw it</h3>
        <p>{hint.description}</p>
        <Numbers items={values.filter((v) => !long.includes(v)).map(([key, v]) => [readable(key), typeof v === "number" ? v.toLocaleString(undefined, { useGrouping: !key.endsWith("pid") }) : v === true ? "Yes" : v === false ? "No" : String(v)])} />
      </section>
      {long.map(([key, v]) => <section key={key}><h3>{readable(key)}</h3><CodeBlock code={String(v)} copyLabel="Copy" /></section>)}
      <div className={layout.actions}>
        <LinkButton href={`/databases/${dbId}?at=${encodeURIComponent(hint.lastSeen)}`}>Open this moment</LinkButton>
        <LinkButton href={queriesAround(dbId, hint.lastSeen)}>Queries at this time</LinkButton>
        {more && <LinkButton href={`/databases/${dbId}${more.segment}`}>{more.label}</LinkButton>}
      </div>
    </DetailsPanel>
  );
}
