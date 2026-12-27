"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import BlockingTree, { type BlockedSession } from "../components/ui/BlockingTree";
import { Button, LinkButton } from "../components/ui/Button";
import CodeBlock from "../components/ui/CodeBlock";
import Finding from "../components/ui/Finding";
import Legend from "../components/ui/Legend";
import { Panel, Row, Screen } from "../components/ui/Panel";
import Ring from "../components/ui/Ring";
import SegmentedControl from "../components/ui/SegmentedControl";
import ShareBars from "../components/ui/ShareBars";
import StatStrip from "../components/ui/StatStrip";
import Table from "../components/ui/Table";
import Tag from "../components/ui/Tag";
import TimeBar, { type TimeMark } from "../components/ui/TimeBar";
import WideChart, { wideSeries } from "../components/ui/WideChart";
import { chartAxis, chartGrid, chartSeries, chartTooltip } from "../components/ui/chart";
import { Empty, ErrorNote, Loading } from "../components/ui/states";
import { parseTimeView, timeViewToSearch, windowOf, type TimePoint } from "../lib/timeView";

const MINUTE = 60_000;

/** Connection use that climbs for the last 40 minutes, with nothing measured from 5 to 6 hours ago. */
function samplePoints(from: number, to: number, now: number): TimePoint[] {
  const step = Math.max(MINUTE / 2, (to - from) / 500);
  const points: TimePoint[] = [];
  for (let at = from; at <= to; at += step) {
    const ago = (now - at) / MINUTE;
    if (ago > 300 && ago < 360) continue;
    const climb = ago < 40 ? 42 * ((40 - ago) / 40) ** 1.8 : 0;
    points.push({ at, percent: 49 + 8 * Math.sin(ago / 230) + 2 * Math.sin(ago / 37) + climb });
  }
  return points;
}

const SESSIONS = [
  { pid: 48213, app: "checkout-api", state: "Blocks 4", tone: "critical", age: "6m 12s", sql: "UPDATE inventory SET reserved = reserved + 1" },
  { pid: 48377, app: "orders-worker", state: "Waiting", tone: "warning", age: "48s", sql: "UPDATE inventory SET reserved = reserved - 1" },
  { pid: 47966, app: "metabase", state: "Active", tone: "good", age: "22s", sql: "SELECT date_trunc('day', created_at), count(*)" },
  { pid: 48120, app: "web-bff", state: "Idle", tone: "neutral", age: "3s", sql: "COMMIT" },
] as const;

const BLOCKER: BlockedSession = {
  pid: 48213,
  service: "checkout-api",
  time: "6m 12s",
  state: "idle in transaction",
  blocks: [
    { pid: 48377, service: "orders-worker", time: "48s", blocks: [{ pid: 48391, service: "web-bff", time: "41s" }] },
    { pid: 48380, service: "orders-worker", time: "47s" },
    { pid: 48402, service: "orders-worker", time: "33s" },
  ],
};

const STATES = [
  { key: "active", label: "Active", color: chartSeries[0], value: 31 },
  { key: "open", label: "Open transaction", color: chartSeries[1], value: 47 },
  { key: "waiting", label: "Waiting", color: chartSeries[2], value: 4 },
  { key: "idle", label: "Idle", color: chartSeries[3], value: 100 },
] as const;

const SERVICES = [
  { label: "checkout-api", parts: [16, 47, 0, 79] },
  { label: "orders-worker", parts: [8, 0, 4, 10] },
  { label: "web-bff", parts: [4, 0, 0, 7] },
  { label: "metabase", parts: [2, 0, 0, 3] },
  { label: "psql", parts: [1, 0, 0, 1] },
];

/** One day in steps of 15 minutes. Open transactions climb for the last hour. */
const sampleConnections = (now: number) =>
  Array.from({ length: 97 }, (_, i) => {
    const ago = (96 - i) * 15;
    const climb = ago < 60 ? (60 - ago) / 60 : 0;
    return {
      at: now - ago * MINUTE,
      active: Math.round(26 + 6 * Math.sin(ago / 180) + 5 * climb),
      open: Math.round(3 + 2 * Math.sin(ago / 90) + 44 * climb ** 1.5),
      waiting: Math.round(1 + 3 * climb),
      idle: Math.round(66 + 9 * Math.sin(ago / 230 + 1) + 26 * climb),
    };
  });

const wave = (size: number, speed: number) => Array.from({ length: 24 }, (_, i) => 50 + size * Math.sin(i / speed) + (size / 3) * Math.sin(i * 1.7));

const LINES = Array.from({ length: 24 }, (_, h) => ({
  hour: `${String(h).padStart(2, "0")}:00`,
  active: Math.round(24 + 8 * Math.sin(h / 3)),
  waiting: h > 17 ? (h - 17) * 5 : 1,
}));

export default function Preview() {
  const router = useRouter();
  const pathname = usePathname();
  const view = parseTimeView(useSearchParams());
  const [sort, setSort] = useState<"time" | "calls">("time");
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setNow(Date.now()), []);

  const window = now === null ? null : windowOf(view, now);
  const points = useMemo(
    () => (now === null || !window ? [] : samplePoints(window.from, window.to, now)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [window?.from, window?.to, now],
  );
  const marks: TimeMark[] =
    now === null
      ? []
      : [
          { at: now - 193 * MINUTE, label: "Order lookup now scans the whole table", severity: "critical" },
          { at: now - 123 * MINUTE, label: "A replication slot passed 250 MB of WAL", severity: "warning" },
          { at: now - 6 * MINUTE, label: "Connections passed 80%", severity: "critical" },
        ];

  return (
    <Screen title="Component preview">
      {now === null ? (
        <Loading label="Loading the time bar" lines={2} />
      ) : (
        <TimeBar
          view={view}
          now={now}
          points={points}
          marks={marks}
          onChange={(next) => router.replace(`${pathname}?${timeViewToSearch(next)}`, { scroll: false })}
        />
      )}

      <Row>
        <Ring used={182} limit={200} label="of 200 connections" parts={[...STATES]} />
        <Finding
          title="checkout-api is running you out of connections"
          steps={[
            { label: "What we saw", value: "182 of 200 taken", note: "Up from 98, in 40 minutes" },
            { label: "Where", value: "checkout-api has 142", note: "From POST /checkout" },
            { label: "Why", value: "47 open transactions", note: "Started, never closed" },
          ]}
        >
          <CodeBlock code="SELECT pg_terminate_backend(48213);" copyLabel="Copy the fix" />
        </Finding>
      </Row>

      <StatStrip
        stats={[
          { label: "Oldest transaction", value: "6m 12s", tone: "warning", trend: [1, 1, 2, 1, 1, 2, 1, 1, 3, 9, 16, 24] },
          { label: "Cache hit", value: "99.2%", trend: wave(4, 3) },
          { label: "Commits", value: "1,840", note: "per second", trend: wave(20, 2.3) },
          { label: "Replica lag", value: "0.4 s", trend: [2, 3, 2, 2, null, null, 3, 2, 12, 3, 2, 2] },
          { label: "Database size", value: "214 GB", note: "+1.6 GB", trend: [1, 2, 3, 4, 5, 6] },
        ]}
      />

      <Row>
        <Panel title="One session blocks four others" width={300}>
          <BlockingTree root={BLOCKER} />
        </Panel>
        <Panel title="Who holds the connections" width={400} aside={<Legend items={STATES.map(({ label, color }) => ({ label, color }))} />}>
          <ShareBars colors={STATES.map((x) => x.color)} rows={SERVICES} />
        </Panel>
      </Row>

      <Row>
        <Panel title="Sessions to look at" aside="4 of 182" width={600} grow={2} flush>
          <Table label="Sessions to look at">
            <thead>
              <tr>
                <th scope="col">Session</th>
                <th scope="col">Service</th>
                <th scope="col">State</th>
                <th scope="col" data-num>For</th>
                <th scope="col">Statement</th>
              </tr>
            </thead>
            <tbody>
              {SESSIONS.map((s) => (
                <tr key={s.pid}>
                  <th scope="row" data-code>{s.pid}</th>
                  <td>{s.app}</td>
                  <td><Tag tone={s.tone}>{s.state}</Tag></td>
                  <td data-num>{s.age}</td>
                  <td data-code>{s.sql}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
        <Panel title="Fix" aside="Open for 6 min" width={260}>
          <CodeBlock code={"-- Ends the session and rolls its change back\nSELECT pg_terminate_backend(48213);"} />
        </Panel>
      </Row>

      {now !== null && <WideChart
        title="checkout-api is using up your connections"
        text="47 of its sessions opened a transaction and never closed it. New requests fail when the last 18 slots are gone."
        figure={{ value: "182", label: "of 200 connections" }}
        actions={<Button variant="primary">Show the fix</Button>}
        data={sampleConnections(now)}
        period={{ from: now - 24 * 60 * MINUTE, to: now }}
        marks={[{ at: now - 193 * MINUTE, label: "idx_orders_customer_created was dropped" }]}
        layers={[
          { key: "idle", label: "Idle", color: wideSeries[3] },
          { key: "active", label: "Active", color: wideSeries[0] },
          { key: "waiting", label: "Waiting", color: wideSeries[2] },
          { key: "open", label: "Open transaction", color: wideSeries[1] },
        ]}
        limit={200}
      />}

      <Row>
        <Panel
          title="Sessions by state"
          width={480}
          grow={2}
          aside={
            <Legend
              items={[
                { label: "Active", color: chartSeries[0], value: 31 },
                { label: "Waiting", color: chartSeries[2], value: 30 },
              ]}
            />
          }
        >
          <ResponsiveContainer width="100%" height={150}>
            <LineChart data={LINES} margin={{ top: 6, right: 6, bottom: 0, left: -20 }}>
              <CartesianGrid {...chartGrid} />
              <XAxis dataKey="hour" interval={5} {...chartAxis} />
              <YAxis {...chartAxis} />
              <Tooltip {...chartTooltip} />
              <Line dataKey="active" name="Active" stroke={chartSeries[0]} strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line dataKey="waiting" name="Waiting" stroke={chartSeries[2]} strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </Panel>
        <Panel title="Controls">
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <Button variant="primary">Save</Button>
            <Button>Cancel</Button>
            <Button disabled>Not available</Button>
            <LinkButton href="/design">Link</LinkButton>
            <SegmentedControl
              label="Sort by"
              options={[
                { key: "time", label: "Total time" },
                { key: "calls", label: "Calls" },
              ]}
              value={sort}
              onChange={setSort}
            />
          </div>
        </Panel>
      </Row>

      <Row>
        <Panel title="Loading" flush><Loading /></Panel>
        <Panel title="Nothing to show" flush><Empty>No session was stuck or blocked at this moment.</Empty></Panel>
        <Panel title="Failed" flush>
          <ErrorNote onRetry={() => {}}>Couldn&apos;t load the sessions.</ErrorNote>
        </Panel>
      </Row>
    </Screen>
  );
}
