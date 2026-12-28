import type { QueryStat } from "../../lib/api";
import { NONE, formatMs, formatNumber } from "../../lib/format";
import { hasTrend, isSlower, type QuerySort } from "../../lib/queries";
import Statement from "./Statement";
import Sparkline from "../ui/Sparkline";
import Table, { SortHeader } from "../ui/Table";
import Tag from "../ui/Tag";
import layout from "../ui/layout.module.css";
import styles from "./Queries.module.css";

/** Values that have no column of their own. The one the table is sorted by gets one. */
const EXTRA: Partial<Record<QuerySort, { label: string; value: (q: QueryStat) => string }>> = {
  total: { label: "Total time", value: (q) => formatMs(q.totalTimeMs) },
  rows: { label: "Rows", value: (q) => q.rowsReturned.toLocaleString() },
  rowsPerCall: { label: "Rows/call", value: (q) => (q.calls > 0 ? formatNumber(q.rowsReturned / q.calls) : NONE) },
  temp: { label: "Disk spill", value: (q) => `${q.tempBlksWritten.toLocaleString()} blocks` },
};

const signed = (ms: number) => (Math.abs(ms) < 0.05 ? "0" : `${ms < 0 ? "−" : "+"}${formatMs(Math.abs(ms))}`);

/** Every query with its share of the database time. A click opens its details. */
export default function QueryTable({
  queries,
  notes,
  largestShare,
  minutes,
  comparing,
  sort,
  descending,
  onSort,
  selected,
  onSelect,
}: {
  queries: QueryStat[];
  /** What tells similar statements apart, by query. */
  notes: Map<number, string>;
  /** The bars compare with it. */
  largestShare: number;
  /** How long the period was measured. Null for totals since the last reset. */
  minutes: number | null;
  comparing: boolean;
  sort: QuerySort;
  descending: boolean;
  onSort: (sort: QuerySort) => void;
  selected: number | null;
  onSelect: (queryid: number) => void;
}) {
  const extra = EXTRA[sort];
  // The details beside the table leave less room, and have these numbers too
  const narrow = selected !== null;
  const added = comparing && (!narrow || sort === "added");
  const sorted = (key: QuerySort) => (sort === key ? true : undefined);
  const header = (key: QuerySort, label: string, num = true) => (
    <SortHeader num={num} sorted={sort === key ? (descending ? "descending" : "ascending") : null} onSort={() => onSort(key)}>
      {label}
    </SortHeader>
  );

  return (
    <Table label="Queries" minWidth={comparing && !narrow ? 720 : 600}>
      <thead>
        <tr>
          {header("statement", "Statement", false)}
          {header("share", "Database time", false)}
          {header("calls", minutes === null ? "Calls" : "Calls/min")}
          {header("mean", "Average time")}
          {comparing ? header("change", "Change", false) : minutes === null && <th scope="col">In 7 days</th>}
          {added && header("added", "Added/min")}
          {extra && header(sort, extra.label)}
        </tr>
      </thead>
      <tbody>
        {queries.map((q) => (
          <tr key={q.queryid} className={layout.pick} data-open={q.queryid === selected || undefined} onClick={() => onSelect(q.queryid)}>
            <th scope="row" data-code>
              <button type="button" aria-expanded={q.queryid === selected} title={q.queryText.slice(0, 400)}>
                <Statement sql={q.queryText} note={notes.get(q.queryid)} />
              </button>
            </th>
            <td data-sorted={sorted("share")}>
              <span className={styles.share}>
                {!narrow && <i aria-hidden="true"><b style={{ width: `${largestShare > 0 ? (q.pctOfTotalTime / largestShare) * 100 : 0}%` }} /></i>}
                {q.pctOfTotalTime.toFixed(1)}%
              </span>
            </td>
            <td data-num data-sorted={sorted("calls")}>{formatNumber(minutes === null ? q.calls : q.calls / Math.max(minutes, 1))}</td>
            <td data-num data-sorted={sorted("mean")}>
              <span className={styles.mean}>
                {hasTrend(q) && <Sparkline values={q.trend!} color={isSlower(q) ? "var(--c-warning)" : "var(--c-series-1)"} className={styles.trend} fromZero joinGaps />}
                <span data-slow={q.meanTimeMs >= 1000 || undefined}>{formatMs(q.meanTimeMs)}</span>
              </span>
            </td>
            {comparing ? <td data-sorted={sorted("change")}><Change query={q} /></td> : minutes === null && <td><Trend query={q} /></td>}
            {added && <td data-num data-sorted={sorted("added")} title="Database time per minute, compared with the other period">{q.change ? signed(q.change.extraMsPerMin) : NONE}</td>}
            {extra && <td data-num data-sorted>{extra.value(q)}</td>}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function Change({ query: { change, meanTimeMs } }: { query: QueryStat }) {
  if (!change) return NONE;
  const { status, previousMeanTimeMs: before, comparedWith } = change;
  return (
    <span className={styles.change}>
      {status && <Tag tone={status === "slower" ? "warning" : "neutral"}>{{ slower: "Slower", more_calls: "More calls", new: "New" }[status]}</Tag>}
      {status === "slower" && before !== null ? (
        <span title={comparedWith === "history" ? "Compared with its last measured time before" : undefined}>
          {formatMs(before)} → {formatMs(meanTimeMs)}
        </span>
      ) : (
        <Percent value={change.meanTimePct} />
      )}
    </span>
  );
}

function Trend({ query }: { query: QueryStat }) {
  return isSlower(query) ? <Tag tone="warning"><Percent value={query.meanTimeTrend} /></Tag> : <Percent value={query.meanTimeTrend} />;
}

/** Changes under 5% are noise. */
function Percent({ value }: { value: number | null }) {
  if (value === null || Math.abs(value) < 5) return null;
  return <>{value > 0 ? "+" : "−"}{Math.abs(value).toFixed(0)}%</>;
}
