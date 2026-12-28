"use client";

import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { getEventHistory, getLogInsights, type EventCounts } from "../../lib/api";
import { EVENT_TYPES, eventName, eventTitle, isEventType, toEvents, type ServerEvent } from "../../lib/events";
import { NONE, formatBytes, formatDay, formatTime, plural } from "../../lib/format";
import { parsePagePeriod, periodDates, periodParams } from "../../lib/pagePeriod";
import { useApiToken } from "../../lib/useApiToken";
import { usePageParams } from "../../lib/usePageParams";
import { Button } from "../ui/Button";
import { Panel, Screen } from "../ui/Panel";
import PeriodPicker from "../ui/PeriodPicker";
import SegmentedControl from "../ui/SegmentedControl";
import StatStrip from "../ui/StatStrip";
import Table, { SortHeader } from "../ui/Table";
import Tag from "../ui/Tag";
import { chartAxis, chartGrid, chartTooltip } from "../ui/chart";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import EventDetails from "./EventDetails";

const FEW = 50;
const DAY = 24 * 60 * 60_000;
const METRICS: { key: keyof EventCounts; label: string; format: (n: number) => string }[] = [
  { key: "deadlocks", label: "Deadlocks", format: (n) => n.toLocaleString() },
  { key: "rollbacks", label: "Rollbacks", format: (n) => n.toLocaleString() },
  { key: "conflicts", label: "Canceled on a replica", format: (n) => n.toLocaleString() },
  { key: "tempBytes", label: "Temp files", format: formatBytes },
];
type SortKey = "severity" | "type" | "title" | "count" | "time";
const RANK = { critical: 2, warning: 1, neutral: 0 };

/** What PostgreSQL counted in a period: errors, waits and work that didn't fit in memory. */
export default function ServerEvents({ dbId }: { dbId: string }) {
  const { isReady } = useApiToken();
  const { params, change } = usePageParams();
  const period = parsePagePeriod(params, "24h");
  const filter = params.get("filter");
  const type = isEventType(filter) ? filter : "all";
  const chosen = params.get("event");
  const [metric, setMetric] = useState<keyof EventCounts | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: "time", descending: true });
  const [all, setAll] = useState(false);

  const options = { enabled: isReady, refetchInterval: period.range === "custom" ? (false as const) : 60_000, placeholderData: keepPreviousData };
  const list = useQuery({ queryKey: ["events", dbId, period], queryFn: () => getLogInsights(dbId, periodDates(period)), ...options });
  const history = useQuery({ queryKey: ["event-history", dbId, period], queryFn: () => getEventHistory(dbId, periodDates(period)), ...options });

  const events = useMemo(() => toEvents(list.data?.insights ?? []), [list.data]);
  const rows = useMemo(() => {
    const value = (e: ServerEvent) =>
      ({ severity: RANK[e.severity], type: eventName(e.type), title: eventTitle(e), count: e.count, time: Date.parse(e.to) })[sort.key];
    return events
      .filter((e) => type === "all" || e.type === type)
      .sort((a, b) => {
        const [x, y] = [value(a), value(b)];
        return (sort.descending ? -1 : 1) * (typeof x === "number" ? x - (y as number) : x.localeCompare(y as string));
      });
  }, [events, type, sort]);
  const selected = events.find((e) => e.id === chosen);

  const totals = history.data?.totals;
  const points = history.data?.points ?? [];
  const long = points.length > 1 && Date.parse(points[points.length - 1].at) - Date.parse(points[0].at) > DAY;
  const timeLabel = (at: string) => (long ? `${formatDay(at)}, ${formatTime(at)}` : formatTime(at));
  const averaged = points.some((p) => p.averaged);
  // The first number that isn't zero says more than an empty chart
  const shown = METRICS.find((m) => m.key === metric) ?? METRICS.find((m) => totals?.[m.key]) ?? METRICS[0];

  const header = (key: SortKey, label: string, num = false) => (
    <SortHeader
      num={num}
      sorted={sort.key === key ? (sort.descending ? "descending" : "ascending") : null}
      onSort={() => setSort({ key, descending: sort.key === key ? !sort.descending : key !== "type" && key !== "title" })}
    >
      {label}
    </SortHeader>
  );

  return (
    <Screen title="Server events">
      <section className={layout.bar} aria-label="Period and filters">
        <PeriodPicker period={period} onChange={(next) => change({ ...periodParams(next), event: null })} />
        <label>
          Show
          <select value={type} onChange={(e) => change({ filter: e.target.value === "all" ? null : e.target.value, event: null })}>
            <option value="all">All events</option>
            {EVENT_TYPES.map((t) => <option key={t} value={t}>{eventName(t)}</option>)}
          </select>
        </label>
        <p className={layout.hint}>
          {history.data?.checkedAt ? `Checked at ${formatTime(history.data.checkedAt)}, ${formatDay(history.data.checkedAt)}.` : ""}
        </p>
      </section>
      <div className={layout.notes}>
        <p>From PostgreSQL&apos;s counters, every 5 minutes. PG Vitals doesn&apos;t read its log files.</p>
        {history.data?.since && <p role="status">The counts start with the first check, {formatDay(history.data.since)}, {formatTime(history.data.since)}.</p>}
        {averaged && <p role="status">Pale bars: PG Vitals didn&apos;t check then. The next check showed how many there were, spread evenly here.</p>}
      </div>

      {history.error ? (
        <Panel title="In this period" flush>
          <ErrorNote onRetry={() => history.refetch()}>Couldn&apos;t load the counts. {history.error.message}</ErrorNote>
        </Panel>
      ) : (
        <>
          <StatStrip
            stats={METRICS.map((m) => ({
              label: m.label,
              value: totals ? m.format(totals[m.key]) : NONE,
              note: m.key === "tempBytes" ? (totals ? plural(totals.tempFiles, "file") : undefined) : "in this period",
              tone: m.key === "deadlocks" && totals?.deadlocks ? "warning" as const : undefined,
              trend: totals?.[m.key] ? points.map((p) => p.counts?.[m.key] ?? null) : undefined,
            }))}
          />
          <Panel
            title={`${shown.label} over time`}
            aside={<SegmentedControl label="Chart" options={METRICS} value={shown.key} onChange={setMetric} />}
          >
            {!history.data ? (
              <Loading label="Loading the counts" />
            ) : !totals ? (
              <p className={layout.hint}>Nothing to compare in this period yet. The first numbers need two checks.</p>
            ) : (
              <ResponsiveContainer width="100%" height={130}>
                <BarChart data={points.map((p) => ({ at: p.at, value: p.counts?.[shown.key] ?? null, averaged: p.averaged }))} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid {...chartGrid} />
                  <XAxis dataKey="at" tickFormatter={timeLabel} minTickGap={40} {...chartAxis} />
                  <YAxis width={56} tickCount={3} allowDecimals={false} tickFormatter={(v) => shown.format(v).replace(" ", "\u00a0")} {...chartAxis} />
                  <Tooltip {...chartTooltip} cursor={{ fill: "var(--c-hover)" }} labelFormatter={(at) => `Until ${timeLabel(String(at))}`} formatter={(v, _, item) => [`${item.payload.averaged ? "about " : ""}${shown.format(Number(v))}`, shown.label]} />
                  <Bar dataKey="value" fill="var(--c-series-1)" radius={[2, 2, 0, 0]} maxBarSize={14} isAnimationActive={false}>
                    {points.map((p) => <Cell key={p.at} fillOpacity={p.averaged ? 0.4 : 1} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </Panel>
        </>
      )}

      <div className={layout.split} data-open={!!selected || undefined}>
        <Panel
          title={type === "all" ? "What happened" : eventName(type)}
          flush
          aside={list.data && `${plural(rows.length, "event")}${list.data.complete ? "" : ", only the newest. Choose a shorter period for the rest"}`}
        >
          {list.error ? (
            <ErrorNote onRetry={() => list.refetch()}>Couldn&apos;t load the events. {list.error.message}</ErrorNote>
          ) : !list.data ? (
            <Loading label="Loading the events" />
          ) : rows.length === 0 ? (
            <Empty>
              {events.length > 0
                ? "No event of this kind in this period."
                : history.data && !history.data.checkedAt
                  ? "Waiting for the first check, about 5 minutes."
                  : "Nothing stood out: no deadlocks, and few rollbacks and waits for locks."}
            </Empty>
          ) : (
            <Table label="Events" minWidth={selected ? 440 : 620}>
              <thead>
                <tr>
                  {header("title", "What happened")}
                  {header("severity", "Severity")}
                  {!selected && header("type", "Kind")}
                  {header("count", "Count", true)}
                  {header("time", "When")}
                </tr>
              </thead>
              <tbody>
                {(all ? rows : rows.slice(0, FEW)).map((e) => (
                  <tr key={e.id} className={layout.pick} data-open={e.id === chosen || undefined} onClick={() => change({ event: e.id === chosen ? null : e.id })}>
                    <th scope="row"><button type="button" aria-expanded={e.id === chosen}>{eventTitle(e)}</button></th>
                    <td><Tag tone={e.severity}>{{ critical: "Critical", warning: "Warning", neutral: "Info" }[e.severity]}</Tag></td>
                    {!selected && <td>{eventName(e.type)}</td>}
                    <td data-num>{e.count.toLocaleString()}</td>
                    <td className={layout.time}>{when(e)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          {!all && rows.length > FEW && <div className={layout.rest}><Button onClick={() => setAll(true)}>Show all {rows.length}</Button></div>}
        </Panel>
        {selected && <EventDetails key={selected.id} dbId={dbId} event={selected} when={when(selected)} onClose={() => change({ event: null })} />}
      </div>
    </Screen>
  );
}

function when({ from, to }: ServerEvent): string {
  const start = `${formatDay(from)}, ${formatTime(from)}`;
  if (from === to) return start;
  return `${start} – ${formatDay(from) === formatDay(to) ? formatTime(to) : `${formatDay(to)}, ${formatTime(to)}`}`;
}
