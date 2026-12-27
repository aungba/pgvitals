"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { submitAlertFeedback, type Alert } from "../../lib/api";
import { alertName, describeAlert, measurements } from "../../lib/alerts";
import { formatAge, formatDay, formatTime } from "../../lib/format";
import { queriesAround } from "../../lib/queryPeriod";
import { Button, LinkButton } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import { Panel } from "../ui/Panel";
import Tag from "../ui/Tag";
import layout from "../ui/layout.module.css";
import { ErrorNote, Loading } from "../ui/states";
import styles from "./Alerts.module.css";

/** One alert: its cause, what was measured, what to do, and where to look further. */
export default function AlertDetails({
  dbId,
  alert,
  error,
  onClose,
}: {
  dbId: string;
  /** Missing while it loads. */
  alert: Alert | undefined;
  error: Error | null;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const root = useRef<HTMLDivElement>(null);
  // On a small screen the details are below the table, out of sight
  useEffect(() => {
    if (root.current && root.current.getBoundingClientRect().top > window.innerHeight * 0.7) root.current.scrollIntoView({ block: "start" });
  }, []);
  const feedback = useMutation({
    mutationFn: (value: "useful" | "not_useful") => submitAlertFeedback(alert!.id, value),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ["alerts", dbId] });
      client.invalidateQueries({ queryKey: ["alert", dbId] });
    },
  });

  const close = <Button onClick={onClose}>Close</Button>;
  if (!alert) {
    return (
      <div ref={root}>
        <Panel title="Alert" aside={close} flush>
          {error ? <ErrorNote>Couldn&apos;t load this alert. {error.message}</ErrorNote> : <Loading label="Loading the alert" />}
        </Panel>
      </div>
    );
  }

  const view = describeAlert(alert);
  const measured = measurements(alert.details);
  const given = feedback.isSuccess ? feedback.variables : alert.feedback;

  return (
    <div ref={root}>
      <Panel title={alertName(alert.alertType)} aside={close}>
        <div className={layout.details}>
          <h3 className={layout.headline}>{view.title}</h3>
          <p>
            <Tag tone={alert.severity}>{alert.severity === "critical" ? "Critical" : "Warning"}</Tag>{" "}
            {formatDay(alert.firedAt)}, {formatTime(alert.firedAt)}
            {alert.resolvedAt
              ? `, over after ${formatAge(Date.parse(alert.resolvedAt) - Date.parse(alert.firedAt))}`
              : `, open for ${formatAge(Date.now() - Date.parse(alert.firedAt))}`}
          </p>
          {alert.rootCauseHint && <p className={styles.cause}>{alert.rootCauseHint}</p>}

          {view.steps.length > 0 && (
            <dl className={layout.numbers}>
              {view.steps.map((s) => (
                <div key={s.label}><dt>{s.label}</dt><dd>{s.value}</dd>{s.note && <dd className={styles.small}>{s.note}</dd>}</div>
              ))}
            </dl>
          )}

          {view.fix && (
            <section>
              <h3>What to do</h3>
              <CodeBlock code={view.fix.sql} copyLabel="Copy the fix" />
              <p>
                {alert.resolvedAt
                  ? "This alert is over, so the fix may no longer be needed. "
                  : <><Link href={`/databases/${dbId}`}>Check on Now</Link> that it is still like this. </>}
                {view.fix.note}
              </p>
            </section>
          )}

          <div className={layout.actions}>
            {alert.incidentId && <LinkButton variant="primary" href={`/databases/${dbId}/incidents?incident=${alert.incidentId}`}>Find the cause</LinkButton>}
            <LinkButton href={`/databases/${dbId}?at=${encodeURIComponent(alert.firedAt)}`}>Open this moment</LinkButton>
            <LinkButton href={queriesAround(dbId, alert.firedAt)}>Queries at this time</LinkButton>
            {view.more && <LinkButton href={`/databases/${dbId}${view.more.segment}`}>{view.more.label}</LinkButton>}
          </div>

          {measured.length > 0 && (
            <details className={styles.measured}>
              <summary>What was measured</summary>
              <dl>{measured.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
            </details>
          )}

          <div className={styles.feedback} role="group" aria-label="Was this alert helpful?">
            {given ? (
              <p role="status">Thanks. You found this alert {given === "useful" ? "helpful" : "not helpful"}.</p>
            ) : (
              <>
                <span>Was this alert helpful?</span>
                <Button disabled={feedback.isPending} onClick={() => feedback.mutate("useful")}>Yes</Button>
                <Button disabled={feedback.isPending} onClick={() => feedback.mutate("not_useful")}>No</Button>
              </>
            )}
            {feedback.error && <ErrorNote>Couldn&apos;t save your answer. {feedback.error.message}</ErrorNote>}
          </div>
        </div>
      </Panel>
    </div>
  );
}
