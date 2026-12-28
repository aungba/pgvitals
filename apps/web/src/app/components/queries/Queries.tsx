"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { dismissQuerySuggestion, getQueries, getQueryStatsStatus, getQuerySuggestions, type QuerySuggestion } from "../../lib/api";
import { formatMs, formatTime, plural } from "../../lib/format";
import { detailsOf, distinctions, SORTS, isHeavy, isSlow, isSlower, mostSlower, parseFilter, selectQueries, type QuerySort } from "../../lib/queries";
import { choiceToSearch, formatMinutes, formatPeriod, parseChoice, toPeriod, type PeriodChoice } from "../../lib/queryPeriod";
import { useApiToken } from "../../lib/useApiToken";
import { Button } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import { Panel, Screen } from "../ui/Panel";
import StatStrip from "../ui/StatStrip";
import { Empty, ErrorNote, Loading } from "../ui/states";
import QueryBar from "./QueryBar";
import QueryDetails from "./QueryDetails";
import QueryTable from "./QueryTable";
import Statement from "./Statement";
import Suggestions from "./Suggestions";
import layout from "../ui/layout.module.css";
import styles from "./Queries.module.css";

const FEW = 20;

/** Which queries use the database, and what changed in a period. */
export default function Queries({ dbId }: { dbId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const client = useQueryClient();
  const { isReady } = useApiToken();

  const choice = parseChoice(params);
  const selected = Number(params.get("query")) || null;
  const [search, setSearch] = useState(params.get("search") ?? "");
  const [filter, setFilter] = useState(() => parseFilter(params.get("filter")));
  const [order, setOrder] = useState<{ sort: QuerySort; descending: boolean }>({ sort: "share", descending: true });
  const [all, setAll] = useState(false);
  const [test, setTest] = useState<{ queryid: number; ddl: string } | null>(null);

  // Totals since the last reset have nothing to compare with
  const sort = choice.range === "reset" && SORTS.find((s) => s.key === order.sort)!.compares ? "share" : order.sort;
  const descending = sort === order.sort ? order.descending : true;
  const server = SORTS.find((s) => s.key === sort)!.server;

  const status = useQuery({ queryKey: ["query-stats-status", dbId], queryFn: () => getQueryStatsStatus(dbId), enabled: isReady });
  const list = useQuery({
    queryKey: ["queries", dbId, server, choice],
    queryFn: () => {
      const period = toPeriod(choice);
      return getQueries(dbId, server, period && { ...period, compare: choice.compare });
    },
    enabled: isReady,
    // The numbers are collected every few minutes
    refetchInterval: choice.to ? false : 60_000,
    placeholderData: keepPreviousData,
  });
  const suggestionsKey = ["query-suggestions", dbId];
  const suggestions = useQuery({
    queryKey: suggestionsKey,
    queryFn: async () => (await getQuerySuggestions(dbId)).suggestions,
    enabled: isReady,
  });

  const go = (next: PeriodChoice, query: number | null) => {
    const address = new URLSearchParams(choiceToSearch(next));
    if (query !== null) address.set("query", String(query));
    router.replace(`${pathname}?${address}`, { scroll: false });
  };
  const select = (queryid: number | null) => {
    setTest(null);
    go(choice, queryid);
  };

  const queries = useMemo(() => list.data?.queries ?? [], [list.data]);
  const notes = useMemo(() => distinctions(queries), [queries]);
  const largestShare = useMemo(() => Math.max(0, ...queries.map((q) => q.pctOfTotalTime)), [queries]);
  const rows = useMemo(() => selectQueries(queries, { search, filter, sort, descending }), [queries, search, filter, sort, descending]);

  if (status.data?.available === false) return <Setup />;

  const { window: shown, comparison, latestCapturedAt } = list.data ?? {};
  const comparing = (comparison?.coveredMinutes ?? 0) > 0;
  const length = shown ? (Date.parse(shown.to) - Date.parse(shown.from)) / 60_000 : 0;
  const nothing = !!shown && shown.coveredMinutes === 0 && queries.length === 0;
  const partial = !!shown && !nothing && length - shown.coveredMinutes > Math.max(10, length * 0.1);

  const calls = shown?.totalCalls ?? queries.reduce((sum, q) => sum + q.calls, 0);
  const time = shown?.totalTimeMs ?? queries.reduce((sum, q) => sum + q.totalTimeMs, 0);
  const average = calls > 0 ? time / calls : 0;
  const slower = queries.filter(isSlower).length;
  const heavy = queries.filter((q) => isHeavy(q) || isSlow(q)).length;
  const span = shown ? "in this period" : "since the last reset";
  const worst = mostSlower(queries);

  const uncompared = !nothing && comparison && !comparing;

  return (
    <Screen title="Queries">
      <QueryBar
        choice={choice}
        onChoice={(next) => go(next, selected)}
        search={search}
        onSearch={setSearch}
        filter={filter}
        onFilter={setFilter}
        sort={sort}
        onSort={(next) => setOrder({ sort: next, descending: next !== "statement" })}
        comparing={choice.range !== "reset"}
      />

      {list.error && <ErrorNote onRetry={() => list.refetch()}>Couldn&apos;t load the queries. {list.error.message}</ErrorNote>}
      {(partial || uncompared) && (
        <div className={layout.notes}>
          {partial && <p role="status">Data for {formatMinutes(shown.coveredMinutes)} of {formatMinutes(length)}.</p>}
          {uncompared && <p role="status">Nothing to compare with: no data for {formatPeriod(comparison)}.</p>}
        </div>
      )}

      {!list.data ? (
        !list.error && <Panel title="Queries" flush><Loading label="Loading the queries" lines={6} /></Panel>
      ) : nothing ? (
        <Panel title={choice.range === "custom" ? "No data in this period" : "Collecting the first numbers"}>
          <p className={layout.note}>
            {choice.range === "custom" ? "PG Vitals didn't record any queries then." : "They appear after two checks, about 10 minutes."}
          </p>
          <Button onClick={() => go({ range: "reset", compare: choice.compare }, selected)}>Show totals since the last reset</Button>
        </Panel>
      ) : (
        <div className={layout.content} aria-busy={list.isPlaceholderData || undefined}>
          <StatStrip
            stats={[
              { label: "Calls", value: calls.toLocaleString(), note: span },
              { label: "Database time", value: formatMs(time), note: span },
              { label: "Average time", value: formatMs(average), tone: average > 50 ? "warning" : undefined, note: "per call" },
              comparing
                ? { label: "Slower queries", value: String(slower), tone: slower ? "warning" : undefined, note: "than before" }
                : { label: "Heavy queries", value: String(heavy), tone: heavy ? "warning" : undefined, note: "over 15% of the time, or 100 ms" },
            ]}
          />

          {worst.length > 0 && (
            <Panel title="What got slower" aside="By added database time">
              <ul className={styles.slower}>
                {worst.map((q) => (
                  <li key={q.queryid}>
                    <button type="button" onClick={() => select(q.queryid)}>
                      <strong>{q.change!.previousMeanTimeMs === null ? formatMs(q.meanTimeMs) : `${formatMs(q.change!.previousMeanTimeMs)} → ${formatMs(q.meanTimeMs)}`}</strong>
                      <span>+{formatMs(Math.max(0, q.change!.extraMsPerMin))} each minute</span>
                      <code><Statement sql={q.queryText} note={notes.get(q.queryid)} /></code>
                    </button>
                  </li>
                ))}
              </ul>
            </Panel>
          )}

          <Suggestions
            suggestions={suggestions.data ?? []}
            queries={queries}
            onDismiss={async (id) => {
              await dismissQuerySuggestion(dbId, id);
              client.setQueryData<QuerySuggestion[]>(suggestionsKey, (old = []) => old.filter((s) => s.id !== id));
            }}
            onTest={(queryid, ddl) => {
              setTest({ queryid, ddl });
              go(choice, queryid);
            }}
          />

          <div className={layout.split} data-open={selected !== null || undefined}>
            <Panel
              title={rows.length === queries.length ? plural(rows.length, "query", "queries") : `${rows.length} of ${queries.length} queries`}
              flush
              aside={
                shown
                  ? `${formatPeriod(shown)}${comparing ? `, compared with ${formatPeriod(comparison!)}` : ""}`
                  : latestCapturedAt && `Checked at ${formatTime(latestCapturedAt)}`
              }
            >
              {rows.length === 0 ? (
                <Empty>{queries.length ? "No query matches your search and filter." : "No queries yet."}</Empty>
              ) : (
                <QueryTable
                  queries={all ? rows : rows.slice(0, FEW)}
                  notes={notes}
                  largestShare={largestShare}
                  minutes={shown?.coveredMinutes ?? null}
                  comparing={comparing}
                  sort={sort}
                  descending={descending}
                  onSort={(next) => setOrder({ sort: next, descending: next === sort ? !descending : next !== "statement" })}
                  selected={selected}
                  onSelect={(queryid) => select(queryid === selected ? null : queryid)}
                />
              )}
              {!all && rows.length > FEW && (
                <div className={layout.rest}><Button onClick={() => setAll(true)}>Show all {rows.length}</Button></div>
              )}
            </Panel>
            {selected !== null && (
              <QueryDetails
                key={selected}
                dbId={dbId}
                queryid={selected}
                listed={queries.find((q) => q.queryid === selected)}
                choice={choice}
                minutes={shown?.coveredMinutes ?? null}
                suggestedDdl={suggestions.data?.map((s) => s.queryid === selected && detailsOf(s, queries).indexDdl).find(Boolean) || null}
                testDdl={test?.queryid === selected ? test.ddl : null}
                onClose={() => select(null)}
              />
            )}
          </div>
        </div>
      )}
    </Screen>
  );
}

function Setup() {
  return (
    <Screen title="Queries">
      <Panel title="Turn on pg_stat_statements to see your queries">
        <div className={layout.details}>
          <p>This PostgreSQL extension counts every query and its time. First load it, then restart the server. On a managed database, set it in the parameters of the server.</p>
          <CodeBlock code={"shared_preload_libraries = 'pg_stat_statements'\npg_stat_statements.track = all"} copyLabel="Copy settings" />
          <p>Then run this in the database:</p>
          <CodeBlock code="CREATE EXTENSION IF NOT EXISTS pg_stat_statements;" />
        </div>
      </Panel>
    </Screen>
  );
}
