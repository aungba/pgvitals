"use client";

import { useState } from "react";
import type { QueryComparison } from "../lib/api";
import { RANGES, comparisonsFor, toLocalInput, type PeriodChoice } from "../lib/queryPeriod";

const COMPARISON_LABELS: Record<QueryComparison, string> = {
  previous: "Just before",
  day: "Same time yesterday",
  week: "Same time last week",
};

/** Chooses which period the Queries page shows, and what to compare it with. */
export default function QueryPeriodPicker({
  choice,
  onChange,
}: {
  choice: PeriodChoice;
  onChange: (choice: PeriodChoice) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const showCustom = editing || choice.range === "custom";

  const openCustom = () => {
    const end = choice.to ? new Date(choice.to) : new Date();
    const length = RANGES.find((r) => r.key === choice.range)?.ms ?? 60 * 60 * 1000;
    setFrom(toLocalInput(choice.from ? new Date(choice.from) : new Date(end.getTime() - length)));
    setTo(toLocalInput(end));
    setEditing(true);
  };
  const valid = from !== "" && to !== "" && from < to;
  const comparisons = comparisonsFor(choice);

  return (
    <div className="query-period">
      <div className="tab-bar" role="group" aria-label="Period">
        {RANGES.map(({ key, label }) => (
          <button
            key={key}
            className={`tab-button ${!editing && choice.range === key ? "active" : ""}`}
            aria-pressed={!editing && choice.range === key}
            onClick={() => {
              setEditing(false);
              onChange({ range: key, compare: choice.compare });
            }}
          >
            {label}
          </button>
        ))}
        <button className={`tab-button ${showCustom ? "active" : ""}`} aria-pressed={showCustom} onClick={openCustom}>
          Custom
        </button>
        <button
          className={`tab-button ${!editing && choice.range === "reset" ? "active" : ""}`}
          aria-pressed={!editing && choice.range === "reset"}
          title="Totals since PostgreSQL's statistics were last reset"
          onClick={() => {
            setEditing(false);
            onChange({ range: "reset", compare: choice.compare });
          }}
        >
          Since reset
        </button>
      </div>

      {editing && (
        <form
          className="query-period-custom"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid) return;
            setEditing(false);
            onChange({
              range: "custom",
              from: new Date(from).toISOString(),
              to: new Date(to).toISOString(),
              compare: choice.compare,
            });
          }}
        >
          <label>
            From <input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>
            To <input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <button className="btn-primary" type="submit" disabled={!valid}>
            Apply
          </button>
        </form>
      )}

      {choice.range !== "reset" && !editing && (
        <label>
          Compare with{" "}
          <select
            value={choice.compare}
            onChange={(e) => onChange({ ...choice, compare: e.target.value as QueryComparison })}
          >
            {comparisons.map((c) => (
              <option key={c} value={c}>
                {COMPARISON_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}
