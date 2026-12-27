"use client";

import { useState } from "react";
import type { IncidentAnalysis } from "../../lib/api";
import { ROLES, differs, formatValue, pointAt, timeAt } from "../../lib/incidents";
import { LinkButton } from "../ui/Button";
import { Panel } from "../ui/Panel";
import styles from "./Changes.module.css";

const TICKS = [0, 0.25, 0.5, 0.75, 1];

/** What changed in which order, and the measurements at any moment beside those of before. */
export default function Changes({
  dbId,
  analysis,
  ended,
  say,
  time,
}: {
  dbId: string;
  analysis: IncidentAnalysis;
  ended: boolean;
  say: (text: string) => string;
  time: (at: string | number) => string;
}) {
  const { steps, lanes, from, to } = analysis;
  const count = lanes[0].points.length;
  // A time or a step's text and not a point, because the points move while the incident goes on. Null: its latest one
  const [picked, setPicked] = useState<number | string | null>(null);
  const step = steps.find((s) => s.text === picked);
  const chosen = step ? Date.parse(step.at) : typeof picked === "number" ? picked : null;
  const latest = ended ? analysis.end : count - 1;
  const at = chosen ?? timeAt(analysis, count, latest);
  const point = chosen === null ? latest : pointAt(analysis, count, chosen);
  // A step begins at the start of its point. The sessions of that moment are those from before it
  const shown = step ? timeAt(analysis, count, point) : at;
  const live = !step && !ended && point === count - 1;
  const start = Date.parse(from);
  const ticks = TICKS.map((t) => time(start + t * (Date.parse(to) - start)));

  return (
    <Panel
      title="What changed, in order"
      flush
      aside={<LinkButton href={live ? `/databases/${dbId}` : `/databases/${dbId}?at=${encodeURIComponent(new Date(shown).toISOString())}`}>{live ? "Open the sessions now" : `Open the sessions at ${time(shown)}`}</LinkButton>}
    >
      <ol className={styles.steps} aria-label="Changes">
        {steps.map((s) => (
          <li key={`${s.at} ${s.text}`}>
            <button type="button" aria-pressed={s === step} onClick={() => setPicked(s.text)}>
              <span>{s.since ? `${time(s.since)} to ${time(s.at)}` : time(s.at)} · {ROLES[s.role]}</span>
              <strong>{say(s.text)}</strong>
            </button>
          </li>
        ))}
      </ol>

      <div className={styles.chart}>
        <div className={styles.head}>
          <span className={styles.name}>Measured</span>
          <span className={styles.ticks} aria-hidden="true">{ticks.map((t, i) => <span key={i}>{t}</span>)}</span>
          <span className={styles.values}><span>Before</span><strong>{live ? "Now" : `At ${time(at)}`}</strong></span>
        </div>
        <div className={styles.lanes}>
          {lanes.map((l) => {
            const most = Math.max(...l.points.map((p) => p ?? 0), 0);
            const changed = (i: number) => l.changedAt !== null && i >= l.changedAt && differs(l.points[i], l.before);
            const value = formatValue(l.points[point], l.unit);
            return (
              <div key={l.key} className={styles.lane}>
                <span className={styles.name}><strong>{l.label}</strong><span>{l.source}</span></span>
                <span
                  role="img"
                  aria-label={`${l.label}, ${l.source}: ${l.before === null ? "" : `${formatValue(l.before, l.unit)} before, `}${value} at ${time(at)}`}
                  className={styles.bars}
                >
                  {l.points.map((p, i) => (
                    <i
                      key={i}
                      data-gap={p === null || undefined}
                      data-hot={changed(i) || undefined}
                      data-after={i > point || undefined}
                      style={{ height: p === null ? undefined : `${most ? Math.max(4, (p / most) * 100) : 4}%` }}
                    />
                  ))}
                  <b style={{ left: `${((point + 0.5) / count) * 100}%` }} />
                </span>
                <span className={styles.values}>
                  <span>{formatValue(l.before, l.unit)}</span>
                  <strong data-hot={changed(point) || undefined}>{value}</strong>
                </span>
              </div>
            );
          })}
          <input
            type="range"
            min={0}
            max={count - 1}
            value={point}
            onChange={(e) => setPicked(timeAt(analysis, count, Number(e.target.value)))}
            aria-label="Moment to compare"
            aria-valuetext={time(at)}
          />
        </div>
      </div>
      <p className={styles.hint}>Drag across the chart, or use the arrow keys, to compare a moment with the time before. Orange begins where a number left its normal range.</p>
    </Panel>
  );
}
