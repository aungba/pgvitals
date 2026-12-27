"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button, LinkButton } from "../components/ui/Button";
import CodeBlock from "../components/ui/CodeBlock";
import Legend from "../components/ui/Legend";
import { Panel, Row, Screen } from "../components/ui/Panel";
import SegmentedControl from "../components/ui/SegmentedControl";
import StatStrip from "../components/ui/StatStrip";
import Table from "../components/ui/Table";
import Tag from "../components/ui/Tag";
import TimeBar, { type TimeMark } from "../components/ui/TimeBar";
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

      <StatStrip
        stats={[
          { label: "Connections", value: "182", note: "of 200", tone: "critical" },
          { label: "Oldest transaction", value: "6m 12s", note: "checkout-api", tone: "warning" },
          { label: "Cache hit", value: "99.2%", note: "last hour" },
          { label: "Replica lag", value: "0.4 s", note: "1 replica" },
          { label: "Database size", value: "214 GB", note: "+1.6 GB this week" },
        ]}
      />

      <Row>
        <Panel title="Sessions to look at" aside="4 of 182" width={560} grow={2} flush>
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
        <Panel title="Fix" aside="Open for 6 min">
          <CodeBlock code={"-- Ends the session and rolls its change back\nSELECT pg_terminate_backend(48213);"} />
        </Panel>
      </Row>

      <Row>
        <Panel
          title="Sessions by state"
          width={480}
          grow={2}
          aside={
            <Legend
              items={[
                { label: "Active", color: chartSeries[0], value: 31 },
                { label: "Waiting", color: chartSeries[1], value: 30 },
              ]}
            />
          }
        >
          <ResponsiveContainer width="100%" height={180}>
            <LineChart data={LINES} margin={{ top: 6, right: 6, bottom: 0, left: -20 }}>
              <CartesianGrid {...chartGrid} />
              <XAxis dataKey="hour" interval={5} {...chartAxis} />
              <YAxis {...chartAxis} />
              <Tooltip {...chartTooltip} />
              <Line dataKey="active" name="Active" stroke={chartSeries[0]} strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line dataKey="waiting" name="Waiting" stroke={chartSeries[1]} strokeWidth={2} dot={false} isAnimationActive={false} />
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
