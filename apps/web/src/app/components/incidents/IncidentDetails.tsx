"use client";

import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, acknowledgeIncident, getDatabases, getIncident, type IncidentResponse } from "../../lib/api";
import { formatDay, formatTime, plural } from "../../lib/format";
import { EVIDENCE, SEVERITY, VERDICTS, clock, contents, fillTimes, howLong, problemName, toReport } from "../../lib/incidents";
import { useApiToken } from "../../lib/useApiToken";
import { Button } from "../ui/Button";
import { Panel } from "../ui/Panel";
import Tag from "../ui/Tag";
import { ErrorNote, Loading } from "../ui/states";
import { useCopy } from "../ui/useCopy";
import Activity from "./Activity";
import Changes from "./Changes";
import LikelyCause from "./LikelyCause";
import styles from "./Incidents.module.css";

/** One incident: its cause, what changed in which order, and what the team did. */
export default function IncidentDetails({ dbId, incidentId }: { dbId: string; incidentId: string }) {
  const { isReady } = useApiToken();
  const { data, error, refetch, dataUpdatedAt: now } = useQuery({
    queryKey: ["incident", dbId, incidentId],
    queryFn: () => getIncident(dbId, incidentId),
    enabled: isReady,
    // Another person can add a note to one that is over
    refetchInterval: (query) => (query.state.data?.incident.endedAt ? 60_000 : 15_000),
    retry: (count, err) => count < 2 && !(err instanceof ApiError && err.status === 404),
  });

  if (!data) {
    const missing = error instanceof ApiError && error.status === 404;
    return (
      <Panel title="Incident" flush>
        {missing ? (
          <ErrorNote>This incident doesn&apos;t exist any more. Your plan sets how long PG Vitals keeps them. Choose another one from the list.</ErrorNote>
        ) : error ? (
          <ErrorNote onRetry={() => refetch()}>Couldn&apos;t load this incident. {error.message}</ErrorNote>
        ) : (
          <Loading label="Loading the incident" lines={6} />
        )}
      </Panel>
    );
  }

  const { incident, alerts, analysis } = data;
  const time = clock(incident.startedAt);
  const say = (text: string) => fillTimes(text, time);
  return (
    <div className={styles.details}>
      {error && <ErrorNote onRetry={() => refetch()}>Couldn&apos;t refresh. This is how it was at {formatTime(now)}. {error.message}</ErrorNote>}
      <Head dbId={dbId} data={data} now={now} />
      <LikelyCause incident={incident} analysis={analysis} say={say} time={time} />
      {analysis && analysis.lanes.length > 0 && <Changes dbId={dbId} analysis={analysis} ended={!!incident.endedAt} say={say} time={time} />}

      <div className={styles.columns}>
        {analysis && (
          <Panel title="Causes we checked" flush aside={`${plural(analysis.causes.length, "cause")} compared`}>
            <ul className={styles.causes} aria-label="Causes we checked">
              {analysis.causes.map((c) => (
                <li key={c.id}>
                  <h3>{c.title} <Tag tone={VERDICTS[c.verdict].tone}>{VERDICTS[c.verdict].label}</Tag></h3>
                  {/* The reasons of one that is ruled out would read as if it were true */}
                  {c.verdict === "possible" && c.why && <p>{say(c.why)}</p>}
                  <dl>
                    {c.evidence.map((e) => (
                      <div key={e.text} data-kind={e.kind}><dt>{EVIDENCE[e.kind]}</dt><dd>{say(e.text)}</dd></div>
                    ))}
                  </dl>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        <div className={styles.stack}>
          <Activity dbId={dbId} data={data} time={time} />
          <Panel title="Problems in this incident" flush aside={alerts[0] && <Link href={`/databases/${dbId}/alerts?alert=${alerts[0].id}`}>{alerts.length === 1 ? "Open its alert" : "Open its first alert"}</Link>}>
            <ul className={styles.rows}>
              {incident.problems.map((p) => (
                <li key={p.ruleType}>
                  <strong>{problemName(p.ruleType)} <Tag tone={p.severity}>{SEVERITY[p.severity]}</Tag></strong>
                  <span>{p.title}, {time(p.firstSeen)} to {p.over || incident.endedAt ? time(p.lastSeen) : "now"}</span>
                </li>
              ))}
            </ul>
          </Panel>
          {analysis && analysis.gaps.length > 0 && (
            <Panel title="What PG Vitals can't see" flush>
              <ul className={styles.rows}>
                {analysis.gaps.map((g) => <li key={g.name}><strong>{g.name}</strong><span>{g.text}</span></li>)}
              </ul>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}

function Head({ dbId, data, now }: { dbId: string; data: IncidentResponse; now: number }) {
  const { incident } = data;
  const client = useQueryClient();
  const { result, copy } = useCopy();
  // The header of the page asked for it already
  const databases = useQuery({ queryKey: ["database-switcher", dbId], queryFn: () => getDatabases() });
  const take = useMutation({
    mutationFn: (on: boolean) => acknowledgeIncident(dbId, incident.id, on),
    // Also after an error: it may be over by now
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: ["incident", dbId, incident.id] }),
      client.invalidateQueries({ queryKey: ["incidents", dbId] }),
    ]),
  });
  const report = () => {
    const name = databases.data?.find((d) => d.id === dbId)?.name ?? "Unknown";
    copy(toReport(data, name, `${window.location.origin}/databases/${dbId}/incidents?incident=${incident.id}`));
  };

  return (
    <header className={styles.head}>
      <div>
        <h2>{incident.title}</h2>
        <p>
          <Tag tone={incident.endedAt ? "neutral" : incident.severity}>{incident.endedAt ? `Ended, was ${SEVERITY[incident.severity].toLowerCase()}` : SEVERITY[incident.severity]}</Tag>
          <span>Started {formatDay(incident.startedAt)}, {formatTime(incident.startedAt)}</span>
          <span>{howLong(incident, now)}</span>
          <span>{contents(data)}</span>
          {incident.acknowledgedAt && <span>{incident.acknowledgedBy ?? "A team member"} {incident.endedAt ? "took it" : "is on it. No more reminders, unless it gets worse"}</span>}
        </p>
      </div>
      <div className={styles.actions}>
        {!incident.endedAt && (
          <Button variant={incident.acknowledgedAt ? "secondary" : "primary"} disabled={take.isPending} title="Stops the reminders" onClick={() => take.mutate(!incident.acknowledgedAt)}>
            {incident.acknowledgedAt ? "Give it back" : "Take this incident"}
          </Button>
        )}
        <Button onClick={report}><span aria-live="polite">{result === "Copied" ? "Report copied" : result ?? "Copy report"}</span></Button>
      </div>
      {take.error && <ErrorNote>Couldn&apos;t save that. {take.error.message}</ErrorNote>}
    </header>
  );
}
