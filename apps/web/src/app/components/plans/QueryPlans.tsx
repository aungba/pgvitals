"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { captureExplainPlan, getQueryPlanHistory, type PlanSnapshot, type QueryStat } from "../../lib/api";
import { NONE, formatDay, formatNumber, formatTime, plural } from "../../lib/format";
import { parametersOf, parsePlan, toParameters } from "../../lib/plans";
import { formatSql } from "../../lib/queries";
import { usePageParams } from "../../lib/usePageParams";
import AiAdvice from "../ai/AiAdvice";
import { Button, LinkButton } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import { Panel } from "../ui/Panel";
import Tag from "../ui/Tag";
import { chartAxis, chartGrid, chartTooltip } from "../ui/chart";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import PlanCompare from "./PlanCompare";
import PlanViews, { type PlanView } from "./PlanViews";
import styles from "./Plans.module.css";

const when = (at: string) => `${formatDay(at)}, ${formatTime(at)}`;
const isView = (value: string | null): value is PlanView | "compare" => ["compare", "tree", "list", "json"].includes(value ?? "");

/** One query: its saved plans, and ways to make a new one. */
export default function QueryPlans({ dbId, query, onCaptured }: {
  dbId: string;
  query: Pick<QueryStat, "queryid" | "queryText" | "calls" | "meanTimeMs">;
  onCaptured: () => void;
}) {
  const { params, change } = usePageParams();
  const { queryid, queryText } = query;
  const [form, setForm] = useState<{ sql: string; values: Record<string, string> } | null>(null);
  const [base, setBase] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  const history = useQuery({ queryKey: ["plans", dbId, queryid], queryFn: async () => (await getQueryPlanHistory(dbId, queryid)).plans });
  const plans = useMemo(() => history.data ?? [], [history.data]);
  const at = Math.max(0, plans.findIndex((p) => p.id === params.get("plan")));
  const plan = plans[at] as PlanSnapshot | undefined;
  const others = plans.filter((p) => p !== plan);
  // The same plan can be saved many times after it got worse
  let first = at;
  while (plan && plans[first + 1]?.planShapeHash === plan.planShapeHash && !plans[first].regression) first++;
  const worse = plans[first]?.regression ? plans[first] : undefined;
  // The last one before it got worse, or the one before it, or for the oldest, the one after it
  const compared = others.find((p) => p.id === base) ?? (worse && plans[first + 1]) ?? plans[at + 1] ?? others[0];
  const chosen = params.get("view");
  const view = isView(chosen) && (chosen !== "compare" || compared) ? chosen : worse && compared ? "compare" : "tree";

  const capture = useMutation({
    mutationFn: (own: typeof form) =>
      captureExplainPlan(dbId, queryid, queryText, own ? {
        parameters: toParameters(own.values),
        overrideQueryText: own.sql.trim() !== queryText.trim() ? own.sql.trim() : undefined,
      } : undefined),
    onSuccess: async () => {
      await history.refetch();
      onCaptured();
      setForm(null);
      change({ plan: null, view: null });
    },
  });

  const names = parametersOf(form?.sql ?? queryText);
  const analysis = worse?.regressionAnalysis;
  const root = useMemo(() => parsePlan(plan?.planJson), [plan]);
  const comparedRoot = useMemo(() => parsePlan(compared?.planJson), [compared]);
  const label = (p: PlanSnapshot) =>
    `${when(p.capturedAt)}, cost ${p.estimatedCost === null ? NONE : formatNumber(p.estimatedCost)}${p.regression ? ", worse" : ""}${p === plans[0] ? " (newest)" : ""}`;

  return (
    <div className={layout.content}>
      <Panel title="Query" aside={queryid}>
        <div className={layout.details}>
          <CodeBlock code={formatSql(queryText)} />
          <div className={layout.actions}>
            <Button variant="primary" disabled={capture.isPending} onClick={() => { setForm(null); capture.mutate(null); }}>
              {capture.isPending && !capture.variables ? "Running EXPLAIN…" : "Save a plan now"}
            </Button>
            <Button aria-expanded={form !== null} onClick={() => { capture.reset(); setForm(form ? null : { sql: queryText, values: {} }); }}>
              {parametersOf(queryText).length ? `Use my values (${parametersOf(queryText).length})` : "Change the SQL"}
            </Button>
            <Button onClick={() => setAsking(true)}>Get advice</Button>
            <LinkButton href={`/databases/${dbId}/queries?query=${queryid}`}>Its numbers</LinkButton>
          </div>

          {form && (
            <form
              className={styles.form}
              onSubmit={(e) => {
                e.preventDefault();
                capture.mutate(form);
              }}
            >
              <p>Other values can lead to another plan. Text is quoted for you, and a value left empty gets an example.</p>
              {names.length > 0 && (
                <div className={styles.values}>
                  {names.map((name) => (
                    <label key={name}>
                      <code>{name}</code>
                      <input
                        autoComplete="off"
                        spellCheck={false}
                        value={form.values[name] ?? ""}
                        onChange={(e) => setForm({ ...form, values: { ...form.values, [name]: e.target.value } })}
                      />
                    </label>
                  ))}
                </div>
              )}
              <label>
                SQL
                <textarea rows={5} spellCheck={false} value={form.sql} onChange={(e) => setForm({ ...form, sql: e.target.value })} />
              </label>
              <div className={layout.actions}>
                <Button type="submit" variant="primary" disabled={capture.isPending || !form.sql.trim()}>{capture.isPending ? "Running EXPLAIN…" : "Run EXPLAIN"}</Button>
                <Button onClick={() => setForm(null)}>Cancel</Button>
              </div>
            </form>
          )}
          {capture.error && (
            <ErrorNote>No plan was saved. {capture.error.message}{!form && names.length > 0 && " Your own values may help."}</ErrorNote>
          )}
          {capture.data && (
            <p role="status">
              <strong>Saved.</strong>{" "}
              {capture.data.explain.exampleValues
                ? "PG Vitals made up values for some parameters, so the plan of a real call can differ."
                : "It is the newest plan below."}
            </p>
          )}
        </div>
      </Panel>

      {worse && (
        <Panel
          title={analysis?.summary ?? "This plan is worse than the one before"}
          aside={<Tag tone={analysis?.severity === "critical" ? "critical" : "warning"}>{analysis?.severity === "critical" ? "Critical" : "Warning"}</Tag>}
        >
          <div className={layout.details}>
            <p>{analysis?.reason ?? worse.regression} First seen {when(worse.capturedAt)}.</p>
            {analysis?.remediationSql && <CodeBlock code={analysis.remediationSql} />}
          </div>
        </Panel>
      )}

      {plans.length > 1 && (
        <Panel title="Estimated cost over time" aside={plural(plans.length, "saved plan")}>
          <ResponsiveContainer width="100%" height={90}>
            <LineChart data={[...plans].reverse().map((p) => ({ at: Date.parse(p.capturedAt), cost: p.estimatedCost }))} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid {...chartGrid} />
              <XAxis dataKey="at" type="number" domain={["dataMin", "dataMax"]} tickFormatter={(v) => when(new Date(v).toISOString())} minTickGap={40} {...chartAxis} />
              <YAxis width={56} tickCount={3} tickFormatter={formatNumber} {...chartAxis} />
              <Tooltip {...chartTooltip} labelFormatter={(v) => when(new Date(Number(v)).toISOString())} formatter={(v) => [formatNumber(Number(v)), "Cost"]} />
              <Line dataKey="cost" type="linear" stroke="var(--c-series-1)" strokeWidth={2} dot={{ r: 2.5, fill: "var(--c-series-1)" }} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </Panel>
      )}

      {history.error ? (
        <Panel title="Plan" flush><ErrorNote onRetry={() => history.refetch()}>Couldn&apos;t load the plans. {history.error.message}</ErrorNote></Panel>
      ) : !history.data ? (
        <Panel title="Plan" flush><Loading label="Loading the plans" lines={5} /></Panel>
      ) : !plan ? (
        <Panel title="Plan" flush><Empty>No plan of this query is saved yet. Save one now, or paste one.</Empty></Panel>
      ) : (
        <PlanViews
          plan={root}
          json={plan.planJson}
          view={view}
          onView={(next) => change({ view: next })}
          controls={
            <>
              <label className={styles.choice}>
                <span>Plan</span>
                <select aria-label="Plan" value={plan.id} onChange={(e) => change({ plan: e.target.value })}>
                  {plans.map((p) => <option key={p.id} value={p.id}>{label(p)}</option>)}
                </select>
              </label>
              {view === "compare" && compared && (
                <label className={styles.choice}>
                  <span>Compared with</span>
                  <select aria-label="Compared with" value={compared.id} onChange={(e) => setBase(e.target.value)}>
                    {others.map((p) => <option key={p.id} value={p.id}>{label(p)}</option>)}
                  </select>
                </label>
              )}
            </>
          }
          compare={compared && (
            root && comparedRoot
              ? <PlanCompare before={{ at: when(compared.capturedAt), plan: comparedRoot }} after={{ at: when(plan.capturedAt), plan: root }} />
              : <Empty>One of these plans can&apos;t be read.</Empty>
          )}
        />
      )}

      <AiAdvice
        dbId={dbId}
        open={asking}
        onClose={() => setAsking(false)}
        query={{ queryText, planJson: plan?.planJson, meanLatencyMs: query.meanTimeMs, calls: query.calls }}
      />
    </div>
  );
}
