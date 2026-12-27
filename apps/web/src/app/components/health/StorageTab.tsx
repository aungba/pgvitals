"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { getTableSizes, type HealthSnapshot, type HealthTable, type TableSize } from "../../lib/api";
import { NONE, formatBytes, formatDay, formatTime, plural } from "../../lib/format";
import { formatGrowth, shortName, tableKey } from "../../lib/health";
import { usePageParams } from "../../lib/usePageParams";
import { Button } from "../ui/Button";
import { Panel } from "../ui/Panel";
import Sparkline from "../ui/Sparkline";
import Table from "../ui/Table";
import { chartAxis, chartGrid, chartTooltip } from "../ui/chart";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import { useSort } from "../ui/useSort";
import styles from "./Health.module.css";

const FEW = 20;
type SizeRow = TableSize & { cacheHit: number | null; indexHit: number | null; sizes: number[] };
const percent = (n: number | null) => (n === null ? NONE : `${n.toFixed(1)}%`);

/** What takes the disk space, how fast it grows, and how much of it is read from memory. */
export default function StorageTab({ dbId, tables, history }: { dbId: string; tables: HealthTable[] | undefined; history: HealthSnapshot[] }) {
  const { params } = usePageParams();
  const [search, setSearch] = useState(params.get("search") ?? "");
  const [all, setAll] = useState(false);
  const { data, error, refetch } = useQuery({ queryKey: ["table-sizes", dbId], queryFn: () => getTableSizes(dbId), refetchInterval: 5 * 60_000 });
  const { sorted, header } = useSort<SizeRow, "name" | "total" | "data" | "indexes" | "growth" | "cache" | "indexCache">({
    name: shortName, total: (t) => t.totalSizeBytes, data: (t) => t.tableSizeBytes, indexes: (t) => t.indexSizeBytes,
    growth: (t) => t.growthRateBytesPerDay, cache: (t) => t.cacheHit, indexCache: (t) => t.indexHit,
  }, "total");

  const known = useMemo<SizeRow[]>(() => {
    const caches = new Map(tables?.map((t) => [tableKey(t), t]));
    const sizes = new Map<string, number[]>();
    for (const h of data?.history ?? []) sizes.set(tableKey(h), [...(sizes.get(tableKey(h)) ?? []), h.totalSizeBytes]);
    return (data?.tables ?? []).map((t) => ({
      ...t,
      cacheHit: caches.get(tableKey(t))?.cacheHitRatio ?? null,
      indexHit: caches.get(tableKey(t))?.idxCacheHitRatio ?? null,
      sizes: sizes.get(tableKey(t)) ?? [],
    }));
  }, [data, tables]);
  const rows = sorted(known.filter((t) => tableKey(t).toLowerCase().includes(search.trim().toLowerCase())));
  const cache = history.filter((h) => h.cacheHitRatio !== null);
  // Close to 100% all the time, so a scale from 0 would show a flat line
  const lowest = Math.floor(Math.min(99, ...cache.map((h) => h.cacheHitRatio!)));

  return (
    <>
      <Panel
        title="Size by table"
        flush
        aside={
          <div className={layout.find}>
            {data?.capturedAt && `${plural(rows.length, "table")}, measured once an hour, last at ${formatTime(data.capturedAt)}`}
            <input type="search" placeholder="Search tables" aria-label="Search tables" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        }
      >
        {error ? (
          <ErrorNote onRetry={() => refetch()}>Couldn&apos;t load the sizes. {error.message}</ErrorNote>
        ) : !data ? (
          <Loading label="Loading the sizes" lines={5} />
        ) : rows.length === 0 ? (
          <Empty>{known.length ? "No table matches your search." : data.capturedAt ? "This database has no tables." : "Waiting for the first check, about 5 minutes."}</Empty>
        ) : (
          <Table label="Size by table" minWidth={820}>
            <thead>
              <tr>
                {header("name", "Table", "text")}
                {header("total", "Total")}
                {header("data", "Data")}
                {header("indexes", "Indexes")}
                {header("growth", "Growth")}
                <th scope="col">30 days</th>
                {header("cache", "Table cache hit")}
                {header("indexCache", "Index cache hit")}
              </tr>
            </thead>
            <tbody>
              {(all ? rows : rows.slice(0, FEW)).map((t) => (
                <tr key={tableKey(t)}>
                  <th scope="row" data-code>{shortName(t)}</th>
                  <td data-num>{formatBytes(t.totalSizeBytes)}</td>
                  <td data-num>{formatBytes(t.tableSizeBytes)}</td>
                  <td data-num>{formatBytes(t.indexSizeBytes)}</td>
                  <td data-num>{t.growthRateBytesPerDay === null ? NONE : formatGrowth(t.growthRateBytesPerDay)}</td>
                  <td><Sparkline values={t.sizes} color="var(--c-series-1)" className={styles.spark} /></td>
                  <td data-num>{percent(t.cacheHit)}</td>
                  <td data-num>{percent(t.indexHit)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        {!all && rows.length > FEW && <div className={layout.rest}><Button onClick={() => setAll(true)}>Show all {rows.length}</Button></div>}
        {rows.length > 0 && <p className={layout.rest}><span className={styles.muted}>Growth is the average of the last 7 days, and appears after half a day.</span></p>}
      </Panel>

      <Panel title="Reads from memory, last 24 hours" aside="Since the statistics were last reset">
        {cache.length < 2 ? (
          <p className={styles.muted}>The chart needs two checks, 5 minutes apart.</p>
        ) : (
          <div className={styles.chart}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={cache} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid {...chartGrid} />
                <XAxis dataKey="capturedAt" tickFormatter={formatTime} minTickGap={50} {...chartAxis} />
                <YAxis width={44} domain={[lowest, 100]} tickCount={3} tickFormatter={(v) => `${v}%`} {...chartAxis} />
                <Tooltip {...chartTooltip} labelFormatter={(at) => `${formatDay(String(at))}, ${formatTime(String(at))}`} formatter={(v) => [`${Number(v).toFixed(2)}%`, "Cache hit"]} />
                <Line dataKey="cacheHitRatio" stroke="var(--c-series-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </Panel>
    </>
  );
}
