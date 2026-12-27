import type { Advice, IncidentAnalysis, IncidentResponse } from "../../lib/api";
import { STRENGTH } from "../../lib/incidents";
import CodeBlock from "../ui/CodeBlock";
import { Panel } from "../ui/Panel";
import Tag from "../ui/Tag";
import { ErrorNote } from "../ui/states";
import styles from "./Incidents.module.css";

/** Why it happened, how sure that is, and what to do now and later. */
export default function LikelyCause({
  incident,
  analysis,
  say,
  time,
}: {
  incident: IncidentResponse["incident"];
  analysis: IncidentAnalysis | null;
  say: (text: string) => string;
  time: (at: string) => string;
}) {
  const saved = incident.cause;
  if (!analysis) {
    return (
      <Panel title="Likely cause" aside={saved && `Found at ${time(saved.at)}`}>
        {saved && <p className={styles.cause}><strong>{saved.title}</strong>{say(saved.why)}</p>}
        <ErrorNote>PG Vitals couldn&apos;t read the data to {saved ? "show what changed" : "find the cause"}. It tries again by itself.</ErrorNote>
      </Panel>
    );
  }

  const { cause, strength, steps, causes } = analysis;
  if (!cause) {
    const first = steps.find((s) => s.role === "first");
    const possible = causes.filter((c) => c.verdict === "possible");
    return (
      <Panel title="Likely cause" aside={<Tag>No clear cause</Tag>}>
        <p className={styles.cause}>
          <strong>No clear cause</strong>
          {possible.length
            ? `The evidence isn't enough to choose one. Possible: ${possible.map((c) => c.title).join("; ")}.`
            : "None of the causes we checked fits what was measured."}
          {first && ` The first change was at ${time(first.at)}: ${say(first.text)}.`}
        </p>
      </Panel>
    );
  }
  return (
    <Panel title="Likely cause" aside={strength && <Tag tone={strength === "strong" ? "good" : "warning"}>{STRENGTH[strength]}</Tag>}>
      <p className={styles.cause}><strong>{cause.title}</strong>{say(cause.why)}</p>
      {(cause.now || cause.later) && (
        <div className={styles.advice}>
          {cause.now && <Step label="Do now" advice={cause.now} say={say} />}
          {cause.later && <Step label="Later" advice={cause.later} say={say} />}
        </div>
      )}
    </Panel>
  );
}

function Step({ label, advice, say }: { label: string; advice: Advice; say: (text: string) => string }) {
  return (
    <section>
      <h3><span>{label}</span> {advice.title}</h3>
      <p>{say(advice.text)}</p>
      {advice.sql && <CodeBlock code={advice.sql} />}
    </section>
  );
}
