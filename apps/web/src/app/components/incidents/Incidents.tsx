"use client";

import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getIncidents } from "../../lib/api";
import { formatDay, formatTime, plural } from "../../lib/format";
import { SEVERITY, howLong } from "../../lib/incidents";
import { parsePagePeriod, periodDates, periodParams } from "../../lib/pagePeriod";
import { useApiToken } from "../../lib/useApiToken";
import { usePageParams } from "../../lib/usePageParams";
import { Panel, Screen } from "../ui/Panel";
import PeriodPicker from "../ui/PeriodPicker";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import IncidentDetails from "./IncidentDetails";
import styles from "./Incidents.module.css";

const SHOW = [
  { key: "all", label: "Open and ended" },
  { key: "open", label: "Open" },
  { key: "ended", label: "Ended" },
] as const;

/** Problems that belong together, and everything about the chosen one. */
export default function Incidents({ dbId }: { dbId: string }) {
  const { isReady } = useApiToken();
  const { params, change } = usePageParams();
  const period = parsePagePeriod(params, "7d");
  const show = SHOW.find((s) => s.key === params.get("status"))?.key ?? "all";

  const list = useQuery({
    queryKey: ["incidents", dbId, period],
    queryFn: () => getIncidents(dbId, periodDates(period)),
    enabled: isReady,
    refetchInterval: period.range === "custom" ? false : 15_000,
    placeholderData: keepPreviousData,
  });
  const all = list.data?.incidents ?? [];
  const rows = all.filter((i) => show === "all" || (show === "open") === !i.endedAt);
  const open = all.filter((i) => !i.endedAt).length;
  // The first one, until another is chosen. It stays when a new one starts, so nothing jumps while you read
  const [first, setFirst] = useState<string | null>(null);
  const top = list.isPlaceholderData ? undefined : rows[0]?.id;
  if (first === null && top) setFirst(top);
  // A link can lead to one outside the chosen period
  const chosen = params.get("incident") ?? first ?? top ?? null;
  const filter = (changes: Record<string, string | null>) => {
    setFirst(null);
    change({ ...changes, incident: null });
  };
  const now = list.dataUpdatedAt;

  return (
    <Screen title="Incidents">
      <section className={layout.bar} aria-label="Period and filters">
        <PeriodPicker period={period} onChange={(next) => filter(periodParams(next))} />
        <label>
          Show
          <select value={show} onChange={(e) => filter({ status: e.target.value === "all" ? null : e.target.value })}>
            {SHOW.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <span className={layout.hint}>Problems that happen together are one incident.</span>
      </section>

      <div className={styles.page}>
        <div className={styles.side}>
          <Panel title="Incidents" flush aside={list.data && (open ? `${open} open` : all.length ? "None open" : undefined)}>
            {list.error && <ErrorNote onRetry={() => list.refetch()}>Couldn&apos;t load the incidents. {list.error.message}</ErrorNote>}
            {!list.data ? (
              !list.error && <Loading label="Loading the incidents" lines={4} />
            ) : rows.length === 0 ? (
              !list.error && <Empty>{all.length ? `None of the ${plural(all.length, "incident")} in this period ${show === "open" ? "is open" : "has ended"}.` : "No incident in this period."}</Empty>
            ) : (
              <ul className={styles.list} aria-label="Incidents">
                {rows.map((i) => (
                  <li key={i.id}>
                    <button type="button" aria-pressed={i.id === chosen} onClick={() => change({ incident: i.id })}>
                      <i aria-hidden="true" data-severity={i.severity} data-ended={!!i.endedAt || undefined} />
                      <span>
                        <strong>{i.title}</strong>
                        <span>{SEVERITY[i.severity]} · {i.endedAt && `${formatDay(i.startedAt)}, ${formatTime(i.startedAt)} · `}{howLong(i, now)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {list.data && !list.data.complete && <p className={styles.note}>Only the newest. Choose a shorter period for the rest.</p>}
          </Panel>
        </div>

        {chosen ? (
          <IncidentDetails key={chosen} dbId={dbId} incidentId={chosen} />
        ) : (
          list.data && !list.error && (
            <Panel title={all.length ? "Nothing to show" : "Nothing went wrong"}>
              <p className={styles.calm}>
                {all.length
                  ? "Choose Open and ended to see every incident of this period."
                  : "PG Vitals starts an incident when a problem lasts, or raises an alert. It then looks for the cause, and shows here what changed first."}
              </p>
            </Panel>
          )
        )}
      </div>
    </Screen>
  );
}
