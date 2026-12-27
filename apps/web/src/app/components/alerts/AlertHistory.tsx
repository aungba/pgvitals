"use client";

import { useMemo, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { getAlert, getAlerts, type Alert } from "../../lib/api";
import { alertName, describeAlert } from "../../lib/alerts";
import { formatAge, formatDay, formatTime, plural } from "../../lib/format";
import { parsePagePeriod, periodDates, periodParams } from "../../lib/pagePeriod";
import { useApiToken } from "../../lib/useApiToken";
import { usePageParams } from "../../lib/usePageParams";
import { Button } from "../ui/Button";
import { Panel } from "../ui/Panel";
import PeriodPicker from "../ui/PeriodPicker";
import SegmentedControl from "../ui/SegmentedControl";
import Table, { SortHeader } from "../ui/Table";
import Tag from "../ui/Tag";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import AlertDetails from "./AlertDetails";

/** Few, so that the rules below stay in reach. */
const PAGE = 20;
const REFRESH = 30_000;
const STATUS = [
  { key: "all", label: "All" },
  { key: "active", label: "Open" },
  { key: "resolved", label: "Resolved" },
] as const;
type Status = (typeof STATUS)[number]["key"];
type SortKey = "severity" | "title" | "type" | "fired" | "lasted";

const lasted = (a: Alert) => (a.resolvedAt ? Date.parse(a.resolvedAt) : Date.now()) - Date.parse(a.firedAt);

/** Open alerts, whenever they fired, then those of the chosen period that are over. */
export default function AlertHistory({ dbId }: { dbId: string }) {
  const { isReady } = useApiToken();
  const { params, change } = usePageParams();
  const period = parsePagePeriod(params, "7d");
  const status: Status = STATUS.find((s) => s.key === params.get("status"))?.key ?? "all";
  const chosen = params.get("alert");
  // Null keeps open ones on top
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean } | null>(null);

  const open = useQuery({
    queryKey: ["alerts", dbId, "open"],
    queryFn: () => getAlerts(dbId, { status: "active", limit: 200 }),
    enabled: isReady && status !== "resolved",
    refetchInterval: REFRESH,
  });
  const over = useInfiniteQuery({
    queryKey: ["alerts", dbId, "over", period],
    queryFn: ({ pageParam }) => getAlerts(dbId, { status: "resolved", ...periodDates(period), limit: PAGE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => (pages.length * PAGE < last.total ? pages.length * PAGE : undefined),
    enabled: isReady && status !== "active",
    refetchInterval: REFRESH,
    placeholderData: keepPreviousData,
  });

  const rows = useMemo(() => {
    const list = [
      ...(status !== "resolved" ? (open.data?.alerts ?? []) : []),
      ...(status !== "active" ? (over.data?.pages.flatMap((p) => p.alerts) ?? []) : []),
    ];
    // While pages load, an alert can move from one to the next, or stop being open
    const unique = [...new Map(list.map((a) => [a.id, a])).values()].map((a) => ({ alert: a, view: describeAlert(a) }));
    if (!sort) return unique;
    const value = ({ alert: a, view }: (typeof unique)[number]) =>
      ({
        severity: Number(a.severity === "critical"), title: view.title, type: alertName(a.alertType),
        fired: Date.parse(a.firedAt), lasted: lasted(a),
      })[sort.key];
    return unique.sort((a, b) => {
      const [x, y] = [value(a), value(b)];
      return (sort.descending ? -1 : 1) * (typeof x === "number" ? x - (y as number) : x.localeCompare(y as string));
    });
  }, [open.data, over.data, status, sort]);

  // A link in a message can lead to an alert outside of this list
  const listed = rows.find((r) => r.alert.id === chosen)?.alert;
  const single = useQuery({
    queryKey: ["alert", dbId, chosen],
    queryFn: () => getAlert(dbId, chosen!),
    enabled: isReady && !!chosen && !listed,
    retry: false,
  });
  const alert = listed ?? (chosen ? single.data : undefined);

  const error = open.error ?? over.error;
  const loading = !error && ((status !== "resolved" && !open.data) || (status !== "active" && !over.data));
  const total = (status !== "resolved" ? (open.data?.total ?? 0) : 0) + (status !== "active" ? (over.data?.pages[0].total ?? 0) : 0);
  const openCount = open.data?.total;

  const header = (key: SortKey, label: string, num = false) => (
    <SortHeader
      num={num}
      sorted={sort?.key === key ? (sort.descending ? "descending" : "ascending") : null}
      onSort={() => setSort({ key, descending: sort?.key === key ? !sort.descending : key !== "title" && key !== "type" })}
    >
      {label}
    </SortHeader>
  );

  return (
    <>
      <section className={layout.bar} aria-label="Period and filters">
        <SegmentedControl
          label="Which alerts"
          options={STATUS.map((s) => (s.key === "active" && openCount !== undefined ? { ...s, label: `Open ${openCount}` } : s))}
          value={status}
          onChange={(next) => change({ status: next === "all" ? null : next })}
        />
        {status !== "active" && <PeriodPicker period={period} onChange={(next) => change(periodParams(next))} />}
      </section>

      <div className={layout.split} data-open={!!chosen || undefined}>
        <Panel
          title={status === "active" ? "Open alerts" : "Alert history"}
          flush
          aside={!loading && !error && (rows.length < total ? `${rows.length} of ${total}` : plural(total, "alert"))}
        >
          {error && <ErrorNote onRetry={() => { open.refetch(); over.refetch(); }}>Couldn&apos;t load the alerts. {error.message}</ErrorNote>}
          {loading ? (
            <Loading label="Loading the alerts" />
          ) : rows.length === 0 ? (
            !error && <Empty>{status === "active" ? "No alert is open." : "No alert fired in this period."}</Empty>
          ) : (
            <Table label="Alerts" minWidth={chosen ? 480 : 640}>
              <thead>
                <tr>
                  {header("title", "What happened")}
                  {header("severity", "Severity")}
                  {!chosen && header("type", "Alert")}
                  {header("fired", "Started")}
                  {header("lasted", "Lasted", true)}
                </tr>
              </thead>
              <tbody>
                {rows.map(({ alert: a, view }) => (
                  <tr key={a.id} className={layout.pick} data-open={a.id === chosen || undefined} onClick={() => change({ alert: a.id === chosen ? null : a.id })}>
                    <th scope="row"><button type="button" aria-expanded={a.id === chosen} title={view.title}>{view.title}</button></th>
                    <td><Tag tone={a.severity}>{a.severity === "critical" ? "Critical" : "Warning"}</Tag></td>
                    {!chosen && <td>{alertName(a.alertType)}</td>}
                    <td className={layout.time}>{formatDay(a.firedAt)}, {formatTime(a.firedAt)}</td>
                    <td data-num>{a.resolvedAt ? formatAge(lasted(a)) : <Tag tone={a.severity}>Open {formatAge(lasted(a))}</Tag>}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          {status !== "active" && over.hasNextPage && (
            <div className={layout.rest}>
              <Button disabled={over.isFetchingNextPage} onClick={() => over.fetchNextPage()}>{over.isFetchingNextPage ? "Loading…" : "Show more"}</Button>
            </div>
          )}
        </Panel>
        {chosen && (
          <AlertDetails
            key={chosen}
            dbId={dbId}
            alert={alert}
            error={single.error}
            onClose={() => change({ alert: null })}
          />
        )}
      </div>
    </>
  );
}
