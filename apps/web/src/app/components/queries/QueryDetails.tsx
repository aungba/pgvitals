"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { captureExplainPlan, getExplainCaptures, getQueryDetail, type ExplainCapture, type QueryStat } from "../../lib/api";
import { NONE, formatDay, formatMs, formatNumber, formatTime, plural } from "../../lib/format";
import { formatSql, isSlow, tableOf } from "../../lib/queries";
import { toPeriod, type PeriodChoice } from "../../lib/queryPeriod";
import { analyzeSqlAdvice } from "../../lib/sqlAdvisor";
import AiAdvice from "../ai/AiAdvice";
import { Button } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import IndexTest from "../ui/IndexTest";
import { Panel } from "../ui/Panel";
import SegmentedControl from "../ui/SegmentedControl";
import Tag from "../ui/Tag";
import { chartAxis, chartGrid, chartTooltip } from "../ui/chart";
import { ErrorNote, Loading } from "../ui/states";
import layout from "../ui/layout.module.css";
import styles from "./Queries.module.css";

const DAY = 24 * 60 * 60_000;
const METRICS = [{ key: "meanTimeMs", label: "Time" }, { key: "calls", label: "Calls" }] as const;

/** One query: its SQL, its numbers and course over the period, and ways to make it faster. */
export default function QueryDetails({
  dbId,
  queryid,
  listed,
  choice,
  minutes,
  suggestedDdl,
  testDdl,
  onClose,
}: {
  dbId: string;
  queryid: number;
  /** Its row in the table. Without one, the query is loaded on its own. */
  listed: QueryStat | undefined;
  choice: PeriodChoice;
  minutes: number | null;
  /** An index that the numbers of this query speak for. */
  suggestedDdl: string | null;
  /** An index to test right away. */
  testDdl: string | null;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const root = useRef<HTMLDivElement>(null);
  const [raw, setRaw] = useState(false);
  const [metric, setMetric] = useState<(typeof METRICS)[number]["key"]>("meanTimeMs");
  const [ddl, setDdl] = useState<string | null>(testDdl);
  const [aiOpen, setAiOpen] = useState(false);

  useEffect(() => {
    if (testDdl) setDdl(testDdl);
  }, [testDdl]);
  // On a small screen the details are below the table, out of sight
  useEffect(() => {
    if (root.current && root.current.getBoundingClientRect().top > window.innerHeight * 0.7) root.current.scrollIntoView({ block: "start" });
  }, []);

  const detail = useQuery({
    queryKey: ["query", dbId, queryid, choice],
    queryFn: () => getQueryDetail(dbId, queryid, toPeriod(choice)),
  });
  const plansKey = ["explains", dbId, queryid];
  const plans = useQuery({ queryKey: plansKey, queryFn: async () => (await getExplainCaptures(dbId, queryid)).explains });

  const query = listed ?? detail.data?.query;
  const explain = useMutation({
    mutationFn: () => captureExplainPlan(dbId, queryid, query!.queryText),
    onSuccess: ({ explain: plan }) => client.setQueryData<ExplainCapture[]>(plansKey, (old = []) => [plan, ...old]),
  });

  const close = <Button onClick={onClose}>Close</Button>;
  if (!query) {
    return (
      <div ref={root}>
        <Panel title="Query" aside={close} flush>
          {detail.error ? <ErrorNote onRetry={() => detail.refetch()}>Couldn&apos;t load this query. {detail.error.message}</ErrorNote> : <Loading label="Loading the query" />}
        </Panel>
      </div>
    );
  }

  const table = tableOf(query.queryText);
  // Without a suggestion, only something to start a test with
  const startDdl = suggestedDdl ?? analyzeSqlAdvice(query.queryText).recommendedIndexDdl ?? (table ? `CREATE INDEX ON ${table} ()` : "");
  const { change } = query;
  const blocks = query.sharedBlksHit + query.sharedBlksRead;
  // Outside the list, only the totals since the last reset are known
  const perMinute = listed && minutes !== null ? query.calls / Math.max(minutes, 1) : null;
  const numbers: [string, string, boolean?][] = [
    ["Average time", formatMs(query.meanTimeMs), isSlow(query)],
    ...(change?.previousMeanTimeMs != null ? [["Average before", formatMs(change.previousMeanTimeMs)] as [string, string]] : []),
    ...(query.maxTimeMs !== null ? [["Slowest", formatMs(query.maxTimeMs), query.maxTimeMs > 1000] as [string, string, boolean]] : []),
    ...(query.minTimeMs !== null ? [["Fastest", formatMs(query.minTimeMs)] as [string, string]] : []),
    ["Calls", query.calls.toLocaleString()],
    ...(perMinute !== null
      ? [["Calls/min", change?.previousCallsPerMin != null ? `${formatNumber(change.previousCallsPerMin)} → ${formatNumber(perMinute)}` : formatNumber(perMinute)] as [string, string]]
      : []),
    ["Total time", formatMs(query.totalTimeMs)],
    ["Database time", `${query.pctOfTotalTime.toFixed(1)}%`],
    ["Rows", query.rowsReturned.toLocaleString()],
    ["Rows/call", query.calls > 0 ? formatNumber(query.rowsReturned / query.calls) : NONE],
    ["From cache", blocks > 0 ? `${((query.sharedBlksHit / blocks) * 100).toFixed(1)}%` : NONE],
    ["Disk spill", query.tempBlksWritten ? `${query.tempBlksWritten.toLocaleString()} blocks` : "None", query.tempBlksWritten > 0],
  ];

  const points = (detail.data?.timeSeries ?? []).map((p) => ({ ...p, at: Date.parse(p.capturedAt) }));
  const long = points.length > 1 && points[points.length - 1].at - points[0].at > DAY;
  const timeLabel = (at: number) => (long ? `${formatDay(at)}, ${formatTime(at)}` : formatTime(at));
  const valueLabel = (value: number) => (metric === "calls" ? value.toLocaleString() : formatMs(value));

  return (
    <div ref={root}>
      <Panel
        title="Query"
        aside={
          <>
            <span className={styles.id}>{queryid}</span>
            <Button aria-pressed={raw} onClick={() => setRaw(!raw)}>{raw ? "Format SQL" : "Raw SQL"}</Button>
            {close}
          </>
        }
      >
        <div className={layout.details}>
          {!listed && <p>This query isn&apos;t in the list for this period. These are its totals since the last reset.</p>}
          <CodeBlock code={raw ? query.queryText : formatSql(query.queryText)} />

          <dl className={layout.numbers}>
            {numbers.map(([label, value, hot]) => (
              <div key={label}><dt>{label}</dt><dd data-hot={hot || undefined}>{value}</dd></div>
            ))}
          </dl>

          {detail.error && <ErrorNote onRetry={() => detail.refetch()}>Couldn&apos;t load its history. {detail.error.message}</ErrorNote>}
          {points.length > 1 && (
            <section>
              <h3>
                {choice.range === "reset" ? "Totals, last 24 hours" : "In this period"}
                <SegmentedControl label="Chart" options={METRICS} value={metric} onChange={setMetric} />
              </h3>
              <ResponsiveContainer width="100%" height={120}>
                <LineChart data={points} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid {...chartGrid} />
                  <XAxis dataKey="at" type="number" domain={["dataMin", "dataMax"]} tickFormatter={timeLabel} minTickGap={30} {...chartAxis} />
                  <YAxis width={56} tickFormatter={(v) => valueLabel(v).replace(" ", "\u00a0")} {...chartAxis} />
                  <Tooltip {...chartTooltip} labelFormatter={(at) => timeLabel(Number(at))} formatter={(value) => [valueLabel(Number(value)), metric === "calls" ? "Calls" : "Average time"]} />
                  <Line dataKey={metric} type="linear" stroke="var(--c-series-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </section>
          )}

          {table && (
            <section>
              <h3>
                {suggestedDdl ? "Index to test" : "Table"}
                <Link href={`/databases/${dbId}/indexes?search=${encodeURIComponent(table)}`}>Indexes of {table}</Link>
              </h3>
              {suggestedDdl && <CodeBlock code={suggestedDdl} copyLabel="Copy the index" />}
            </section>
          )}

          <div className={layout.actions}>
            <Button variant="primary" disabled={explain.isPending} onClick={() => explain.mutate()}>{explain.isPending ? "Running EXPLAIN…" : "Run EXPLAIN"}</Button>
            <Button aria-expanded={ddl !== null} onClick={() => setDdl(ddl === null ? startDdl : null)}>Test an index</Button>
            <Button onClick={() => setAiOpen(true)}>Get advice</Button>
          </div>
          {explain.error && <ErrorNote>EXPLAIN failed. {explain.error.message}</ErrorNote>}

          {ddl !== null && <IndexTest key={ddl} dbId={dbId} queryText={query.queryText} start={ddl} />}

          {plans.error && <ErrorNote onRetry={() => plans.refetch()}>Couldn&apos;t load its earlier plans. {plans.error.message}</ErrorNote>}
          {!!plans.data?.length && (
            <section>
              <h3>{plural(plans.data.length, "EXPLAIN plan")} <Link href={`/databases/${dbId}/plans?query=${queryid}`}>As a tree</Link></h3>
              {explain.data?.explain.exampleValues && <p>PG Vitals made up values for some parameters of the new plan. For your own values, open it as a tree.</p>}
              {plans.data.map((p, i) => <Plan key={p.id} plan={p} open={i === 0 && explain.isSuccess} />)}
            </section>
          )}
        </div>
      </Panel>
      <AiAdvice
        dbId={dbId}
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        query={{ queryText: query.queryText, planJson: plans.data?.[0]?.planJson ?? undefined, meanLatencyMs: query.meanTimeMs, calls: query.calls }}
        onTest={setDdl}
      />
    </div>
  );
}

function Plan({ plan, open }: { plan: ExplainCapture; open: boolean }) {
  return (
    <details className={styles.plan} open={open}>
      <summary>
        {formatDay(plan.capturedAt)}, {formatTime(plan.capturedAt)}
        {plan.warnings.length > 0 && <Tag tone="warning">{plural(plan.warnings.length, "warning")}</Tag>}
      </summary>
      {plan.warnings.map((w, i) => <p key={i}>{w.message}</p>)}
      {plan.planText && <pre>{plan.planText}</pre>}
    </details>
  );
}
