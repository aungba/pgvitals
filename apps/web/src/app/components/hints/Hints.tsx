"use client";

import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getIncidents, type Incident } from "../../lib/api";
import { formatDay, formatDuration, formatTime, plural } from "../../lib/format";
import { RULES, addressOf, describeIncident, durationOf, findIncident, ruleName, toCsv } from "../../lib/hints";
import { parsePagePeriod, periodDates, periodParams } from "../../lib/pagePeriod";
import { useApiToken } from "../../lib/useApiToken";
import { usePageParams } from "../../lib/usePageParams";
import { Button } from "../ui/Button";
import { Panel, Screen } from "../ui/Panel";
import PeriodPicker from "../ui/PeriodPicker";
import StatStrip from "../ui/StatStrip";
import Table from "../ui/Table";
import Tag from "../ui/Tag";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import { useSort } from "../ui/useSort";
import HintDetails from "./HintDetails";

const FEW = 50;
const RANK = { critical: 2, warning: 1, info: 0 };
export const TONE = { critical: "critical", warning: "warning", info: "neutral" } as const;
export const SEVERITY = { critical: "Critical", warning: "Warning", info: "Info" };

const save = (name: string, type: string, text: string) => {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  // The browser reads it after the click
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

/** Everything the checks noticed in a period. A problem that lasted is one row. */
export default function Hints({ dbId }: { dbId: string }) {
  const { isReady } = useApiToken();
  const { params, change } = usePageParams();
  const period = parsePagePeriod(params, "24h");
  const rule = params.get("rule") ?? "all";
  const severity = params.get("severity") ?? "all";
  const chosen = params.get("hint");
  const [search, setSearch] = useState("");
  const [all, setAll] = useState(false);
  const { sorted, header } = useSort<{ hint: Incident; title: string }, "title" | "severity" | "rule" | "duration" | "time">(
    {
      title: (r) => r.title, severity: (r) => RANK[r.hint.severity], rule: (r) => ruleName(r.hint.ruleType),
      duration: (r) => durationOf(r.hint), time: (r) => Date.parse(r.hint.lastSeen),
    },
    "time"
  );

  const list = useQuery({
    queryKey: ["hints", dbId, period],
    queryFn: () => getIncidents(dbId, periodDates(period)),
    enabled: isReady,
    refetchInterval: period.range === "custom" ? false : 30_000,
    placeholderData: keepPreviousData,
  });
  const incidents = useMemo(() => (list.data?.incidents ?? []).map((hint) => ({ hint, title: describeIncident(hint).title })), [list.data]);
  const text = search.trim().toLowerCase();
  const rows = sorted(incidents.filter(({ hint, title }) =>
    (rule === "all" || hint.ruleType === rule) &&
    (severity === "all" || hint.severity === severity) &&
    (!text || `${title} ${hint.title} ${hint.description} ${JSON.stringify(hint.details)}`.toLowerCase().includes(text))
  ));
  const selected = findIncident(incidents.map((r) => r.hint), chosen);

  const count = (test: (hint: Incident) => boolean) => incidents.filter(({ hint }) => test(hint)).length;
  const rules = [...new Set([...Object.keys(RULES), ...incidents.map(({ hint }) => hint.ruleType), ...(rule === "all" ? [] : [rule])])];
  const [most] = rules.map((r) => ({ r, n: count((h) => h.ruleType === r) })).sort((a, b) => b.n - a.n);
  const critical = count((h) => h.severity === "critical");
  const ongoing = count((h) => h.ongoing);
  const file = (type: string) => `hints-${new Date().toISOString().slice(0, 10)}.${type}`;
  const shown = rows.map((r) => r.hint);

  return (
    <Screen title="Hints">
      <section className={layout.bar} aria-label="Period and filters">
        <PeriodPicker period={period} onChange={(next) => change({ ...periodParams(next), hint: null })} />
        <label>
          Show
          <select value={rule} onChange={(e) => change({ rule: e.target.value === "all" ? null : e.target.value, hint: null })}>
            <option value="all">All problems</option>
            {rules.map((r) => <option key={r} value={r}>{ruleName(r)} ({count((h) => h.ruleType === r)})</option>)}
          </select>
        </label>
        <div className={layout.find}>
          <input type="search" placeholder="Search services, SQL, session IDs" aria-label="Search hints" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select aria-label="Severity" value={severity} onChange={(e) => change({ severity: e.target.value === "all" ? null : e.target.value, hint: null })}>
            <option value="all">Every severity</option>
            <option value="critical">Critical</option>
            <option value="warning">Warning</option>
          </select>
          <Button disabled={!rows.length} onClick={() => save(file("csv"), "text/csv;charset=utf-8", toCsv(shown))}>Save as CSV</Button>
          <Button disabled={!rows.length} onClick={() => save(file("json"), "application/json", JSON.stringify(shown, null, 2))}>JSON</Button>
        </div>
      </section>

      {list.data && (
        <StatStrip
          stats={[
            { label: "Problems", value: incidents.length.toLocaleString(), note: "in this period" },
            { label: "Critical", value: critical.toLocaleString(), tone: critical ? "critical" : undefined, note: "in this period" },
            { label: "Going on now", value: ongoing.toLocaleString(), tone: ongoing ? "warning" : undefined, note: list.data.checkedAt ? `checked at ${formatTime(list.data.checkedAt)}` : undefined },
            { label: "Most often", value: most.n ? ruleName(most.r) : "Nothing", note: most.n ? plural(most.n, "time") : undefined },
          ]}
        />
      )}

      <div className={layout.split} data-open={!!selected || undefined}>
        <Panel
          title="What the checks noticed"
          flush
          aside={list.data && `${plural(rows.length, "problem")}${list.data.complete ? "" : ", only the newest. Choose a shorter period for the rest"}`}
        >
          {list.error ? (
            <ErrorNote onRetry={() => list.refetch()}>Couldn&apos;t load the hints. {list.error.message}</ErrorNote>
          ) : !list.data ? (
            <Loading label="Loading the hints" lines={5} />
          ) : rows.length === 0 ? (
            <Empty>
              {incidents.length > 0
                ? "No problem matches your search and filters."
                : list.data.checkedAt
                  ? "The checks noticed no problem in this period."
                  : "Waiting for the first check of this database."}
            </Empty>
          ) : (
            <Table label="Hints" minWidth={selected ? 460 : 700}>
              <thead>
                <tr>
                  {header("title", "Problem", "text")}
                  {header("severity", "Severity", "time")}
                  {!selected && header("rule", "Kind", "text")}
                  {header("duration", "Lasted")}
                  {header("time", "Last seen", "time")}
                </tr>
              </thead>
              <tbody>
                {(all ? rows : rows.slice(0, FEW)).map(({ hint: h, title }) => (
                  <tr key={`${h.problem}${h.firstSeen}`} className={layout.pick} data-open={h === selected || undefined} onClick={() => change({ hint: h === selected ? null : addressOf(h) })}>
                    <th scope="row"><button type="button" aria-expanded={h === selected}>{title}</button></th>
                    <td><Tag tone={TONE[h.severity]}>{SEVERITY[h.severity]}</Tag></td>
                    {!selected && <td>{ruleName(h.ruleType)}</td>}
                    <td data-num>{h.checks === 1 ? "1 check" : formatDuration(durationOf(h))}</td>
                    <td className={layout.time}>{h.ongoing ? "Now" : `${formatDay(h.lastSeen)}, ${formatTime(h.lastSeen)}`}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          {!all && rows.length > FEW && <div className={layout.rest}><Button onClick={() => setAll(true)}>Show all {rows.length}</Button></div>}
        </Panel>
        {selected && <HintDetails key={selected.problem} dbId={dbId} hint={selected} onClose={() => change({ hint: null })} />}
      </div>
    </Screen>
  );
}
