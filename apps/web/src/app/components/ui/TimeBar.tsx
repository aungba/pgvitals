"use client";

import { useEffect, useState } from "react";
import { RANGES, toLocalInput } from "../../lib/queryPeriod";
import {
  isLive,
  slotToTime,
  timeToSlot,
  toSlots,
  windowOf,
  type TimePoint,
  type TimeView,
} from "../../lib/timeView";
import { Button } from "./Button";
import SegmentedControl from "./SegmentedControl";
import styles from "./TimeBar.module.css";

export interface TimeMark {
  at: number;
  label: string;
  severity: "warning" | "critical";
}

const RANGE_OPTIONS = [...RANGES.map(({ key, label }) => ({ key, label })), { key: "custom" as const, label: "Custom" }];
const HOT_PERCENT = 80;
const DAY = 24 * 60 * 60_000;

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const day = (ms: number) => new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" });

/** Chooses the moment and the range that a page shows, over a small chart of connection use. */
export default function TimeBar({
  view,
  now,
  points,
  marks = [],
  onChange,
}: {
  view: TimeView;
  now: number;
  points: TimePoint[];
  marks?: TimeMark[];
  onChange: (view: TimeView) => void;
}) {
  const window = windowOf(view, now);
  const live = isLive(view);
  const slots = toSlots(points, window);
  const last = slots.length - 1;
  const chosen = view.at ? timeToSlot(Date.parse(view.at), window) : last;

  // While dragging, only this bar moves. The page follows after a short pause.
  const [dragged, setDragged] = useState<number | null>(null);
  const slot = Math.min(dragged ?? chosen, last);
  useEffect(() => {
    if (dragged === null) return;
    const timer = setTimeout(() => {
      setDragged(null);
      const atEnd = dragged >= last;
      onChange({ ...view, at: atEnd ? undefined : new Date(slotToTime(dragged, window)).toISOString() });
    }, 250);
    return () => clearTimeout(timer);
    // Only a new position restarts the pause
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragged]);

  const [draft, setDraft] = useState<{ from: string; to: string } | null>(null);
  const draftValid = draft !== null && draft.from !== "" && draft.to !== "" && draft.from < draft.to;

  const showsNow = live && (dragged === null || dragged >= last);
  const moment = dragged !== null ? slotToTime(dragged, window) : view.at ? Date.parse(view.at) : window.to;
  const title = showsNow ? `Live, ${time(now)}` : `Viewing ${time(moment)}`;
  const left = (at: number) => `${((at - window.from) / (window.to - window.from)) * 100}%`;
  const ticks = [0, 1, 2, 3, 4].map((i) => window.from + (i / 4) * (window.to - window.from));
  const wide = window.to - window.from > DAY;

  return (
    <section aria-label="Time" className={`${styles.bar} ${showsNow ? "" : styles.past}`}>
      <div className={styles.row}>
        <div className={styles.moment}>
          <div>
            <strong>{title}</strong>
            <span>{showsNow ? "Updates by itself" : `${day(moment)}, not live`}</span>
          </div>
          {!showsNow && (
            <Button
              variant="primary"
              onClick={() => {
                setDragged(null);
                onChange({ range: view.range === "custom" ? "24h" : view.range, compare: view.compare });
              }}
            >
              Back to live
            </Button>
          )}
        </div>

        <div className={styles.chart}>
          <div className={styles.track}>
            <div aria-hidden="true" className={styles.bars}>
              {slots.map((percent, i) => (
                <i
                  key={i}
                  data-gap={percent === null || undefined}
                  data-hot={(percent !== null && percent >= HOT_PERCENT) || undefined}
                  data-after={i > slot || undefined}
                  style={{ height: percent === null ? undefined : `${Math.max(3, Math.min(100, percent))}%` }}
                />
              ))}
            </div>
            <i aria-hidden="true" className={styles.cursor} style={{ left: `${((slot + 1) / slots.length) * 100}%` }} />
            <input
              type="range"
              min={0}
              max={last}
              value={slot}
              onChange={(e) => setDragged(Number(e.target.value))}
              aria-label="Moment to view"
              aria-valuetext={`${title}, ${slots[slot] === null ? "no data" : `${Math.round(slots[slot]!)}% of connections used`}`}
            />
            {marks
              .filter((m) => m.at >= window.from && m.at <= window.to)
              .map((m) => (
                <button
                  key={`${m.at} ${m.label}`}
                  type="button"
                  className={styles.mark}
                  data-severity={m.severity}
                  style={{ left: left(m.at) }}
                  aria-label={`${time(m.at)}: ${m.label}`}
                  title={`${time(m.at)}: ${m.label}`}
                  onClick={() => {
                    setDragged(null);
                    onChange({ ...view, at: new Date(m.at).toISOString() });
                  }}
                />
              ))}
          </div>
          <div aria-hidden="true" className={styles.ticks}>
            {ticks.map((t, i) => (
              <span key={i}>{i === 4 && !view.to && window.to === now ? "Now" : wide ? `${day(t)}, ${time(t)}` : time(t)}</span>
            ))}
          </div>
        </div>

        <SegmentedControl
          label="Time range"
          options={RANGE_OPTIONS}
          value={draft ? "custom" : (view.range as (typeof RANGE_OPTIONS)[number]["key"])}
          onChange={(range) => {
            setDragged(null);
            if (range === "custom") {
              setDraft({ from: toLocalInput(new Date(window.from)), to: toLocalInput(new Date(window.to)) });
              return;
            }
            setDraft(null);
            onChange({ range, compare: view.compare });
          }}
        />
      </div>

      {draft && (
        <form
          className={styles.custom}
          onSubmit={(e) => {
            e.preventDefault();
            if (!draftValid) return;
            setDraft(null);
            onChange({
              range: "custom",
              from: new Date(draft.from).toISOString(),
              to: new Date(draft.to).toISOString(),
              compare: view.compare,
            });
          }}
        >
          <label>
            From
            <input type="datetime-local" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
          </label>
          <label>
            To
            <input type="datetime-local" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          </label>
          <Button type="submit" variant="primary" disabled={!draftValid}>
            Apply
          </Button>
          <Button onClick={() => setDraft(null)}>Cancel</Button>
          {!draftValid && <span role="status">From must be earlier than To</span>}
        </form>
      )}
    </section>
  );
}
