"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { checkIndexes, getIndexAdvice, setAdviceDismissed, type IndexAdvice, type IndexRecommendation } from "../../lib/api";
import { NONE, formatAge, formatBytes, plural } from "../../lib/format";
import { ADVICE, ADVICE_TYPES, bloatOf, freedBytes, impactOf, isAdviceType, matches, openAdvice, tableName, totalFreed } from "../../lib/indexAdvice";
import { withParams } from "../../lib/pagePeriod";
import { useApiToken } from "../../lib/useApiToken";
import { usePageParams } from "../../lib/usePageParams";
import { Button } from "../ui/Button";
import { Panel, Screen } from "../ui/Panel";
import PlanNeeded, { isLocked, retryUnlessLocked } from "../ui/PlanNeeded";
import SegmentedControl from "../ui/SegmentedControl";
import StatStrip from "../ui/StatStrip";
import Table from "../ui/Table";
import Tag from "../ui/Tag";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import { useSort } from "../ui/useSort";
import AdviceDetails from "./AdviceDetails";
import styles from "./Indexes.module.css";

const SHOW = [{ key: "open", label: "To do" }, { key: "dismissed", label: "Dismissed" }] as const;
const FEW = 20;
const IMPACT = { high: "High", medium: "Medium", low: "Low" };

/** Indexes that cost more than they help, and tables that miss one. */
export default function Indexes({ dbId }: { dbId: string }) {
  const { isReady } = useApiToken();
  const { params, change } = usePageParams();
  const client = useQueryClient();
  const type = params.get("type");
  const impact = params.get("impact") ?? "all";
  const show = params.get("show") === "dismissed" ? "dismissed" : "open";
  const chosen = params.get("advice");
  const [search, setSearch] = useState(params.get("search") ?? "");
  const [all, setAll] = useState(false);
  const [low, setLow] = useState(false);
  const [concurrently, setConcurrently] = useState(true);
  const { sorted, header } = useSort<IndexRecommendation, "impact" | "name" | "table" | "type" | "freed">(
    { impact: impactOf, name: (r) => r.indexName ?? tableName(r), table: tableName, type: (r) => ADVICE[r.recommendationType].label, freed: freedBytes },
    "impact"
  );

  const key = ["index-advice", dbId];
  const list = useQuery({ queryKey: key, queryFn: () => getIndexAdvice(dbId), enabled: isReady, refetchInterval: 60_000, retry: retryUnlessLocked });
  const check = useMutation({ mutationFn: () => checkIndexes(dbId), onSettled: () => client.invalidateQueries({ queryKey: key }) });
  const dismiss = useMutation({
    mutationFn: (r: IndexRecommendation) => setAdviceDismissed(dbId, r.id, !r.dismissed),
    onSuccess: (_, { id, dismissed }) => {
      client.setQueryData<IndexAdvice>(key, (old) => old && { ...old, recommendations: old.recommendations.map((r) => (r.id === id ? { ...r, dismissed: !dismissed } : r)) });
      change({ advice: null });
    },
  });

  const advice = useMemo(() => list.data?.recommendations ?? [], [list.data]);
  if (isLocked(list.error)) {
    return <Screen title="Indexes"><PlanNeeded page="Indexes" what="It finds indexes that nothing uses, duplicates, broken and bloated ones, and tables that are read in full." /></Screen>;
  }

  const open = openAdvice(advice);
  const inView = show === "open" ? open : advice.filter((r) => r.dismissed);
  const rows = sorted(inView.filter((r) => (!isAdviceType(type) || r.recommendationType === type) && (impact === "all" || r.impact === impact) && matches(r, search)));
  const selected = advice.find((r) => r.id === chosen);
  // Low impact stays out of the way, unless someone looks for it or there is nothing else
  const small = show === "open" && impact === "all" && !search.trim() ? rows.filter((r) => r.impact === "low") : [];
  const folds = small.length > 0 && small.length < rows.length;
  const main = folds ? rows.filter((r) => r.impact !== "low") : rows;
  const isShown = (r: IndexRecommendation, i: number) => all || i < FEW || r.id === chosen;
  const visible = [...main.filter(isShown), ...(folds ? small.filter((r) => low || r.id === chosen) : [])];
  const { checkedAt, error, access } = list.data ?? {};

  return (
    <Screen title="Indexes">
      <section className={layout.bar} aria-label="Filters">
        <SegmentedControl label="Advice" options={SHOW} value={show} onChange={(next) => change({ show: next === "open" ? null : next, advice: null })} />
        <Button disabled={!list.data || check.isPending} onClick={() => check.mutate()}>{check.isPending ? "Checking…" : "Check now"}</Button>
        <p className={layout.hint}>{checkedAt ? `Checked ${formatAge(Date.now() - Date.parse(checkedAt))} ago.` : ""}</p>
        <div className={layout.find}>
          <input type="search" placeholder="Search tables and indexes" aria-label="Search indexes" value={search} onChange={(e) => { setSearch(e.target.value); change({ search: e.target.value || null }); }} />
          <select aria-label="Kind" value={isAdviceType(type) ? type : "all"} onChange={(e) => change({ type: e.target.value === "all" ? null : e.target.value, advice: null })}>
            <option value="all">Every kind</option>
            {ADVICE_TYPES.map((t) => <option key={t} value={t}>{ADVICE[t].label} ({inView.filter((r) => r.recommendationType === t).length})</option>)}
          </select>
          <select aria-label="Impact" value={impact} onChange={(e) => change({ impact: e.target.value === "all" ? null : e.target.value, advice: null })}>
            <option value="all">Every impact</option>
            {(["high", "medium", "low"] as const).map((i) => <option key={i} value={i}>{IMPACT[i]}</option>)}
          </select>
        </div>
      </section>

      {check.error && <ErrorNote>The check failed. {check.error.message}</ErrorNote>}
      {!check.error && error && <ErrorNote>The last check failed: {error}. Below is what the one before it found.</ErrorNote>}
      {dismiss.error && <ErrorNote>Not changed. {dismiss.error.message}</ErrorNote>}

      {list.data && checkedAt && (
        <StatStrip
          stats={[
            { label: "Space to win back", value: formatBytes(totalFreed(advice.filter((r) => !r.dismissed))), note: "indexes only" },
            ...ADVICE_TYPES.map((t) => {
              const n = open.filter((r) => r.recommendationType === t).length;
              return { active: type === t, href: n || type === t ? `/databases/${dbId}/indexes?${withParams(params, { type: type === t ? null : t, show: null, advice: null })}` : undefined, label: ADVICE[t].plural, value: n.toLocaleString(), tone: n && (t === "invalid" || t === "missing") ? ("warning" as const) : undefined, note: t === "missing" ? plural(n, "table").replace(/^\S+ /, "") : plural(n, "index", "indexes").replace(/^\S+ /, "") };
            }),
          ]}
        />
      )}

      <div className={layout.split} data-open={!!selected || undefined}>
        <Panel title={show === "open" ? "What to change" : "Dismissed advice"} flush aside={list.data && plural(rows.length, "suggestion")}>
          {list.error ? (
            <ErrorNote onRetry={() => list.refetch()}>Couldn&apos;t load the advice. {list.error.message}</ErrorNote>
          ) : !list.data ? (
            <Loading label="Loading the advice" lines={5} />
          ) : rows.length === 0 ? (
            <Empty>
              {inView.length > 0
                ? "No advice matches your search and filters."
                : show === "dismissed"
                  ? "Nothing is dismissed."
                  : error && !checkedAt
                    ? "The indexes weren't checked yet."
                    : checkedAt
                      ? "The indexes look good. Nothing to change."
                      : "Waiting for the first check, about 5 minutes. Or press Check now."}
            </Empty>
          ) : (
            <Table label="Index advice" minWidth={selected ? 460 : 720}>
              <thead>
                <tr>
                  {header("name", "Index", "text")}
                  {!selected && header("table", "Table", "text")}
                  {header("type", "Kind", "text")}
                  {header("impact", "Impact", "time")}
                  {header("freed", "Wins back")}
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => {
                  const freed = freedBytes(r);
                  return (
                    <tr key={r.id} className={layout.pick} data-open={r.id === chosen || undefined} onClick={() => change({ advice: r.id === chosen ? null : r.id })}>
                      <th scope="row" data-code><button type="button" aria-expanded={r.id === chosen}>{r.indexName ?? `New index on ${tableName(r)}`}</button></th>
                      {!selected && <td data-code>{tableName(r)}</td>}
                      <td>{ADVICE[r.recommendationType].label}</td>
                      <td><Tag tone={r.impact === "high" ? "warning" : "neutral"}>{IMPACT[r.impact]}</Tag></td>
                      <td data-num>{freed === null ? NONE : formatBytes(freed)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
          {(folds || (!all && main.length > FEW)) && (
            <div className={`${layout.rest} ${styles.rest}`}>
              {!all && main.length > FEW && <Button onClick={() => setAll(true)}>Show all {main.length}</Button>}
              {folds && (
                <Button aria-expanded={low} onClick={() => setLow(!low)}>
                  {low ? "Hide" : "Show"} {small.length} with low impact{totalFreed(small) > 0 && `, ${formatBytes(totalFreed(small))} together`}
                </Button>
              )}
            </div>
          )}
        </Panel>
        {selected && (
          <AdviceDetails
            key={selected.id}
            dbId={dbId}
            advice={selected}
            bloat={bloatOf(selected, advice.filter((r) => !r.dismissed))}
            concurrently={concurrently}
            onConcurrently={setConcurrently}
            onDismiss={access === "edit" ? () => dismiss.mutate(selected) : undefined}
            busy={dismiss.isPending}
            onClose={() => change({ advice: null })}
          />
        )}
      </div>
    </Screen>
  );
}
