"use client";

import { useState } from "react";
import type { QueryComparison } from "../../lib/api";
import { FILTERS, SORTS, type QueryFilter, type QuerySort } from "../../lib/queries";
import { RANGES, comparisonsFor, type PeriodChoice } from "../../lib/queryPeriod";
import PeriodForm from "../ui/PeriodForm";
import SegmentedControl from "../ui/SegmentedControl";
import layout from "../ui/layout.module.css";

const COMPARISONS: Record<QueryComparison, string> = {
  previous: "Just before",
  day: "Same time yesterday",
  week: "Same time last week",
};
const PERIODS = [...RANGES, { key: "custom" as const, label: "Custom" }, { key: "reset" as const, label: "Since reset" }];

/** Which period to show, what to compare it with, and which queries. */
export default function QueryBar({
  choice,
  onChoice,
  search,
  onSearch,
  filter,
  onFilter,
  sort,
  onSort,
  comparing,
}: {
  choice: PeriodChoice;
  onChoice: (choice: PeriodChoice) => void;
  search: string;
  onSearch: (search: string) => void;
  filter: QueryFilter;
  onFilter: (filter: QueryFilter) => void;
  sort: QuerySort;
  onSort: (sort: QuerySort) => void;
  comparing: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const end = choice.to ? new Date(choice.to) : new Date();
  const length = RANGES.find((r) => r.key === choice.range)?.ms ?? RANGES[0].ms;

  return (
    <section className={layout.bar} aria-label="Period and filters">
      <SegmentedControl
        label="Period"
        options={PERIODS}
        value={editing ? "custom" : choice.range}
        onChange={(range) => {
          setEditing(range === "custom");
          if (range !== "custom") onChoice({ range, compare: choice.compare });
        }}
      />
      {editing ? (
        <PeriodForm
          from={choice.from ? new Date(choice.from) : new Date(end.getTime() - length)}
          to={end}
          onApply={(period) => {
            setEditing(false);
            onChoice({ range: "custom", ...period, compare: choice.compare });
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        choice.range !== "reset" && (
          <label>
            Compare with
            <select value={choice.compare} onChange={(e) => onChoice({ ...choice, compare: e.target.value as QueryComparison })}>
              {comparisonsFor(choice).map((c) => <option key={c} value={c}>{COMPARISONS[c]}</option>)}
            </select>
          </label>
        )
      )}
      <div className={layout.find}>
        <input
          type="search"
          placeholder="Search SQL, table or ID"
          aria-label="Search queries by SQL, table or ID"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
        />
        <select aria-label="Which queries" value={filter} onChange={(e) => onFilter(e.target.value as QueryFilter)}>
          {FILTERS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
        </select>
        <label>
          Sort by
          <select value={sort} onChange={(e) => onSort(e.target.value as QuerySort)}>
            {SORTS.filter((s) => comparing || !s.compares).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>
      </div>
    </section>
  );
}
