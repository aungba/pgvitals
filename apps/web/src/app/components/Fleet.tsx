"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getSummary } from "../lib/api";
import { sortRows, statusOf, toRows, type FleetRow, type FleetSort } from "../lib/fleet";
import { NONE, formatAge, formatBytes, formatDuration, formatTime, plural } from "../lib/format";
import { useApiToken } from "../lib/useApiToken";
import { LinkButton } from "./ui/Button";
import { Panel, Screen } from "./ui/Panel";
import Sparkline from "./ui/Sparkline";
import Table, { SortHeader } from "./ui/Table";
import Tag from "./ui/Tag";
import { Empty, ErrorNote, Loading } from "./ui/states";
import styles from "./Fleet.module.css";

const COLUMNS: { key: FleetSort; label: string; num?: boolean }[] = [
  { key: "name", label: "Database" },
  { key: "status", label: "Status" },
  { key: "connections", label: "Connections" },
  { key: "cache", label: "Cache hit", num: true },
  { key: "lag", label: "Replica lag", num: true },
  { key: "size", label: "Size", num: true },
];

/** Every database, those with problems first, and what is wrong with them. */
export default function Fleet() {
  const { isReady } = useApiToken();
  const { data, error, refetch, dataUpdatedAt: now } = useQuery({
    queryKey: ["summary"],
    queryFn: getSummary,
    enabled: isReady,
    refetchInterval: 10_000,
  });
  const [sort, setSort] = useState<{ key: FleetSort; descending: boolean }>({ key: "status", descending: true });
  const all = useMemo(() => toRows(data ?? []), [data]);
  const rows = sortRows(all, sort.key, sort.descending);
  const attention = all.filter((r) => r.stale || r.issues.length > 0);

  const add = <LinkButton href="/databases/new" variant="primary">Add database</LinkButton>;

  if (!data) {
    return (
      <Screen title="All databases">
        <Panel title="All databases" aside={add} flush>
          {error ? <ErrorNote onRetry={() => refetch()}>Couldn&apos;t load your databases. {error.message}</ErrorNote> : <Loading label="Loading your databases" />}
        </Panel>
      </Screen>
    );
  }
  if (all.length === 0) {
    return (
      <Screen title="All databases">
        <Panel title="No databases yet">
          <p className={styles.first}>Add your first PostgreSQL database to start monitoring it.</p>
          {add}
        </Panel>
      </Screen>
    );
  }

  return (
    <Screen title="All databases">
      {error && <ErrorNote onRetry={() => refetch()}>Couldn&apos;t refresh. These numbers are from {formatAge(Date.now() - now)} ago.</ErrorNote>}
      <Panel
        title="All databases"
        flush
        aside={
          <>
            <span>
              {plural(all.length, "database")}, {attention.length ? `${attention.length} ${attention.length === 1 ? "needs" : "need"} attention` : "all healthy"}
            </span>
            {add}
          </>
        }
      >
        <Table label="All databases" minWidth={820}>
          <thead>
            <tr>
              {COLUMNS.flatMap(({ key, label, num }) => [
                <SortHeader
                  key={key}
                  num={num}
                  sorted={sort.key === key ? (sort.descending ? "descending" : "ascending") : null}
                  onSort={() => setSort({ key, descending: sort.key === key ? !sort.descending : key !== "name" && key !== "cache" })}
                >
                  {label}
                </SortHeader>,
                ...(key === "connections" ? [<th key="day" scope="col">Last 24 hours</th>] : []),
              ])}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => <DatabaseRow key={row.id} row={row} now={now} />)}
          </tbody>
        </Table>
      </Panel>

      {all.some((r) => r.issues.length > 0) ? (
        <Panel title="Needs attention" flush aside="Worst first">
          <Table label="Needs attention" minWidth={720}>
            <thead>
              <tr>
                <th scope="col">Problem</th>
                <th scope="col">Severity</th>
                <th scope="col">Database</th>
                <th scope="col">What we saw</th>
                <th scope="col" data-num>Open for</th>
                <th scope="col">Cause</th>
              </tr>
            </thead>
            <tbody>
              {all
                .flatMap((row) => row.issues.map((issue) => ({ row, issue })))
                .sort((a, b) => Number(b.issue.severity === "critical") - Number(a.issue.severity === "critical"))
                .map(({ row, issue }) => (
                  <tr key={`${row.id} ${issue.key}`}>
                    <th scope="row">
                      <Link href={`/databases/${row.id}?problem=${encodeURIComponent(issue.key)}`} className={styles.link}>{issue.title}</Link>
                    </th>
                    <td><Tag tone={issue.severity}>{issue.severity === "critical" ? "Critical" : "Warning"}</Tag></td>
                    <td>{row.name}</td>
                    <td>{issue.steps[0]?.value ?? issue.text}</td>
                    <td data-num>{issue.since ? formatAge(now - Date.parse(issue.since)) : NONE}</td>
                    <td>
                      {issue.incidentId ? (
                        <Link href={`/databases/${row.id}/incidents?incident=${issue.incidentId}`} className={styles.link} aria-label={`Open incident: ${issue.title}`}>Open incident</Link>
                      ) : NONE}
                    </td>
                  </tr>
                ))}
            </tbody>
          </Table>
        </Panel>
      ) : (
        attention.length === 0 && <Panel title="Needs attention" flush><Empty>Nothing is wrong right now.</Empty></Panel>
      )}
    </Screen>
  );
}

function DatabaseRow({ row, now }: { row: FleetRow; now: number }) {
  const status = statusOf(row, now);
  const { connections } = row;
  const hot = !!connections && connections.percent >= 80;
  return (
    <tr className={styles.row}>
      <th scope="row">
        <Link href={`/databases/${row.id}`} className={styles.link}>{row.name}</Link>
        <span className={styles.environment}>{row.environment}</span>
      </th>
      <td><Tag tone={status.tone}>{status.label}</Tag></td>
      <td>
        {connections ? (
          <span className={styles.use}>
            <i aria-hidden="true"><b style={{ width: `${Math.min(100, connections.percent)}%` }} data-hot={hot || undefined} /></i>
            {connections.used.toLocaleString()} / {connections.max.toLocaleString()}
          </span>
        ) : NONE}
      </td>
      <td><Sparkline values={row.history} color={hot ? "var(--c-warning)" : "var(--c-series-1)"} className={styles.day} />{row.since && <span className={styles.since}>Since {formatTime(row.since)}</span>}</td>
      <td data-num>{row.cacheHitRatio === null ? NONE : `${row.cacheHitRatio.toFixed(1)}%`}</td>
      <td data-num>{row.replicaLagSeconds === null ? NONE : row.replicaLagSeconds < 10 ? `${row.replicaLagSeconds.toFixed(1)}s` : formatDuration(row.replicaLagSeconds)}</td>
      <td data-num>{row.dbSizeBytes === null ? NONE : formatBytes(row.dbSizeBytes)}</td>
    </tr>
  );
}
