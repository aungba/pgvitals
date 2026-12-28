"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getQueries, getQueryDetail, getTrackedPlanQueryIds } from "../../lib/api";
import { formatMs, plural } from "../../lib/format";
import { distinctions } from "../../lib/queries";
import { useApiToken } from "../../lib/useApiToken";
import { usePageParams } from "../../lib/usePageParams";
import Statement from "../queries/Statement";
import { Button } from "../ui/Button";
import { Panel, Screen } from "../ui/Panel";
import PlanNeeded, { isLocked, retryUnlessLocked } from "../ui/PlanNeeded";
import SegmentedControl from "../ui/SegmentedControl";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import PastedPlan from "./PastedPlan";
import QueryPlans from "./QueryPlans";
import styles from "./Plans.module.css";

/** EXPLAIN can't show a plan for the others, such as CREATE INDEX. */
const HAS_PLAN = /^[\s(]*(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*(SELECT|WITH|INSERT|UPDATE|DELETE|MERGE|VALUES|TABLE)\b/i;
const SHOW = [{ key: "all", label: "All" }, { key: "plans", label: "With plans" }] as const;

const short = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

/** How PostgreSQL runs a query, and whether that got worse. */
export default function Plans({ dbId }: { dbId: string }) {
  const { isReady } = useApiToken();
  const { params, change } = usePageParams();
  const [search, setSearch] = useState("");
  const show = params.get("show") === "plans" ? "plans" : "all";
  const [pasting, setPasting] = useState(false);

  const options = { enabled: isReady, retry: retryUnlessLocked };
  const list = useQuery({ queryKey: ["plan-queries", dbId], queryFn: async () => (await getQueries(dbId)).queries, ...options });
  const tracked = useQuery({ queryKey: ["plan-tracked", dbId], queryFn: () => getTrackedPlanQueryIds(dbId), ...options });

  // Older links say "queryid"
  const asked = Number(params.get("query") ?? params.get("queryid")) || null;
  const withPlans = useMemo(() => new Set(tracked.data), [tracked.data]);
  const queries = useMemo(() => {
    const known = [...new Map((list.data ?? []).map((q) => [q.queryid, q])).values()].filter((q) => HAS_PLAN.test(q.queryText) || withPlans.has(q.queryid));
    // Those that have a plan, but aren't among the queries with the most time
    const others = [...withPlans].filter((id) => !known.some((q) => q.queryid === id));
    return [
      ...known.sort((a, b) => b.totalTimeMs - a.totalTimeMs),
      ...others.map((queryid) => ({ queryid, queryText: null, calls: null, totalTimeMs: null, meanTimeMs: null, pctOfTotalTime: null })),
    ];
  }, [list.data, withPlans]);
  const notes = useMemo(() => distinctions(list.data ?? []), [list.data]);
  const selected = asked ?? (queries.find((q) => withPlans.has(q.queryid)) ?? queries[0])?.queryid ?? null;
  const listed = list.data?.find((q) => q.queryid === selected);

  const detail = useQuery({
    queryKey: ["plan-query", dbId, selected],
    queryFn: async () => (await getQueryDetail(dbId, selected!)).query,
    enabled: isReady && selected !== null && !!list.data && !listed,
    retry: retryUnlessLocked,
  });
  const query = listed ?? detail.data;

  if (isLocked(list.error)) {
    return <Screen title="Plans"><PlanNeeded page="Plans" what="It shows how PostgreSQL runs each query, and which plans got worse." /></Screen>;
  }

  const text = search.trim().toLowerCase();
  const rows = queries.filter(
    (q) => (show === "all" || withPlans.has(q.queryid)) && (!text || q.queryText?.toLowerCase().includes(text) || String(q.queryid).includes(text.replace(/^#/, "")))
  );

  return (
    <Screen title="Plans">
      <section className={layout.bar} aria-label="Which queries">
        <SegmentedControl label="Queries" options={SHOW} value={show} onChange={(next) => change({ show: next === "plans" ? next : null })} />
        <p className={layout.hint}>EXPLAIN only estimates: it doesn&apos;t run the query.</p>
        <div className={layout.find}>
          <input type="search" placeholder="Search SQL or query ID" aria-label="Search queries" value={search} onChange={(e) => setSearch(e.target.value)} />
          <Button aria-expanded={pasting} onClick={() => setPasting(!pasting)}>Paste a plan</Button>
        </div>
      </section>
      <div className={layout.notes}><p>PG Vitals saves a plan of the heaviest queries regularly, and compares it with the one before.</p><p>The numbers in the list count since the last reset. Queries shows them for a period.</p></div>

      {pasting && <PastedPlan onClose={() => setPasting(false)} />}

      <div className={styles.page}>
        <Panel title={plural(rows.length, "query", "queries")} aside="Since the last reset" flush>
          {tracked.error && <ErrorNote onRetry={() => tracked.refetch()}>Couldn&apos;t load which queries have plans. {tracked.error.message}</ErrorNote>}
          {list.error ? (
            <ErrorNote onRetry={() => list.refetch()}>Couldn&apos;t load the queries. {list.error.message}</ErrorNote>
          ) : !list.data ? (
            <Loading label="Loading the queries" lines={6} />
          ) : rows.length === 0 ? (
            <Empty>
              {show === "plans" && !text ? "No query has a saved plan yet." : queries.length ? "No query matches your search." : "No queries yet. They come from pg_stat_statements."}
            </Empty>
          ) : (
            <ul className={styles.queries} aria-label="Queries">
              {rows.map((q) => (
                <li key={q.queryid}>
                  <button type="button" aria-current={q.queryid === selected || undefined} onClick={() => change({ query: String(q.queryid), queryid: null, plan: null, view: null })}>
                    <code title={q.queryText?.slice(0, 400)}>{q.queryText ? <Statement sql={q.queryText} note={notes.get(q.queryid)} /> : `Query ${q.queryid}`}</code>
                    <span className={styles.numbers}>
                      <span>{q.pctOfTotalTime !== null ? `${q.pctOfTotalTime.toFixed(1)}% of time, ${short.format(q.calls!)} calls, ${formatMs(q.meanTimeMs!)}` : "Not among the heaviest now"}</span>
                      {withPlans.has(q.queryid) && <b>Has plans</b>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        {selected !== null && query && !(asked === null && tracked.isPending) ? (
          <QueryPlans
            key={selected}
            dbId={dbId}
            query={query}
            onCaptured={() => tracked.refetch()}
          />
        ) : selected !== null && detail.error ? (
          <Panel title={`Query ${selected}`} flush>
            <ErrorNote onRetry={() => detail.refetch()}>Couldn&apos;t load this query. {detail.error.message}</ErrorNote>
          </Panel>
        ) : selected !== null && !list.error ? (
          <Panel title="Query" flush><Loading label="Loading the query" lines={5} /></Panel>
        ) : null}
      </div>
    </Screen>
  );
}
