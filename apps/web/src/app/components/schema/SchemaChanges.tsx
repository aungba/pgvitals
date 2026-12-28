"use client";

import { Fragment, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getSchemaEvents } from "../../lib/api";
import { NONE, formatDay, formatTime, plural } from "../../lib/format";
import { parsePagePeriod, periodDates, periodParams } from "../../lib/pagePeriod";
import { CHANGES, byDay, changeOf, describeChange, type ChangeGroup } from "../../lib/schemaChanges";
import { useApiToken } from "../../lib/useApiToken";
import { usePageParams } from "../../lib/usePageParams";
import { Panel, Screen } from "../ui/Panel";
import PeriodPicker from "../ui/PeriodPicker";
import StatStrip from "../ui/StatStrip";
import Table from "../ui/Table";
import Tag from "../ui/Tag";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import styles from "./SchemaChanges.module.css";

const LIMIT = 1000;
const TONE: Record<ChangeGroup, "good" | "critical" | "warning"> = { created: "good", dropped: "critical", changed: "warning" };

/** Tables, columns and indexes that were created, dropped or changed. */
export default function SchemaChanges({ dbId }: { dbId: string }) {
  const { isReady } = useApiToken();
  const { params, change } = usePageParams();
  const period = parsePagePeriod(params, "30d");
  const type = params.get("type") ?? "all";
  const [search, setSearch] = useState(params.get("search") ?? "");

  const list = useQuery({
    queryKey: ["schema-events", dbId, period],
    queryFn: () => getSchemaEvents(dbId, { ...periodDates(period), limit: String(LIMIT) }),
    enabled: isReady,
    refetchInterval: 5 * 60_000,
    placeholderData: keepPreviousData,
  });
  const events = useMemo(() => list.data?.events ?? [], [list.data]);
  const days = useMemo(() => byDay(type === "all" ? events : events.filter((e) => e.eventType === type), search), [events, type, search]);
  const count = (group: ChangeGroup) => events.filter((e) => changeOf(e.eventType).group === group).length;
  const types = [...new Set([...events.map((e) => e.eventType), ...(type === "all" ? [] : [type])])]
    .sort((a, b) => Object.keys(CHANGES).indexOf(a) - Object.keys(CHANGES).indexOf(b));
  const shown = days.reduce((sum, d) => sum + d.events.length, 0);
  const { total = 0, checkedAt } = list.data ?? {};

  return (
    <Screen title="Schema changes">
      <section className={layout.bar} aria-label="Period and filters">
        <PeriodPicker period={period} onChange={(next) => change(periodParams(next))} />
        <p className={layout.hint}>
          {checkedAt && `Compared at ${formatTime(checkedAt)}, ${formatDay(checkedAt)}.`}
        </p>
        <div className={layout.find}>
          <input type="search" placeholder="Search tables, columns, indexes" aria-label="Search schema changes" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select aria-label="Which changes" value={type} onChange={(e) => change({ type: e.target.value === "all" ? null : e.target.value })}>
            <option value="all">All changes</option>
            {types.map((t) => <option key={t} value={t}>{changeOf(t).label} ({events.filter((e) => e.eventType === t).length})</option>)}
          </select>
        </div>
      </section>
      <div className={layout.notes}><p>Compared every 5 minutes, so a change can be up to 5 minutes older than the time shown.</p></div>

      {list.data && (
        <StatStrip
          stats={[
            { label: "Changes", value: total.toLocaleString(), note: "in this period" },
            { label: "Created", value: count("created").toLocaleString(), note: "tables, columns, indexes" },
            { label: "Dropped", value: count("dropped").toLocaleString(), tone: count("dropped") ? "warning" : undefined, note: "tables, columns, indexes" },
            { label: "Changed", value: count("changed").toLocaleString(), note: "columns, indexes" },
          ]}
        />
      )}

      <Panel
        title="Timeline"
        flush
        aside={list.data && (total > events.length ? `The newest ${events.length.toLocaleString()} of ${total.toLocaleString()}` : plural(shown, "change"))}
      >
        {list.error ? (
          <ErrorNote onRetry={() => list.refetch()}>Couldn&apos;t load the schema changes. {list.error.message}</ErrorNote>
        ) : !list.data ? (
          <Loading label="Loading the schema changes" lines={5} />
        ) : shown === 0 ? (
          <Empty>
            {events.length > 0
              ? "No change matches your search and filter."
              : checkedAt
                ? "No table, column or index changed in this period."
                : "Waiting for the first comparison. Changes appear once PG Vitals has seen the schema twice, 5 minutes apart."}
          </Empty>
        ) : (
          <Table label="Schema changes" minWidth={620}>
            <thead>
              <tr><th scope="col">Change</th><th scope="col">Object</th><th scope="col">Details</th><th scope="col" className={layout.time}>Found at</th></tr>
            </thead>
            <tbody>
              {days.map(({ day, events: changes }) => (
                <Fragment key={day}>
                  <tr className={styles.day}><th scope="colgroup" colSpan={4}>{day} <span>{plural(changes.length, "change")}</span></th></tr>
                  {changes.map((e) => {
                    const { label, group } = changeOf(e.eventType);
                    const { before, after } = describeChange(e);
                    return (
                      <tr key={e.id}>
                        <td className={layout.time}><Tag tone={TONE[group]}>{label}</Tag></td>
                        <th scope="row" data-code className={styles.object}>{e.objectName}</th>
                        <td data-code className={styles.what}>
                          {before !== undefined && <><del>{before}</del> <span aria-hidden="true">→</span> </>}
                          {after ?? NONE}
                        </td>
                        <td className={layout.time}>{formatTime(e.detectedAt)}</td>
                      </tr>
                    );
                  })}
                </Fragment>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
    </Screen>
  );
}
