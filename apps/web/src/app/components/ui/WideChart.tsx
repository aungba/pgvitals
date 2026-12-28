"use client";

import type { ReactNode } from "react";
import { Area, AreaChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatDay, formatTime } from "../../lib/format";
import { chartTooltip } from "./chart";
import styles from "./WideChart.module.css";

const DAY = 24 * 60 * 60_000;
const TICKS = 7;

/** The main chart of a page: its finding as the headline, with the measurements as layers behind it. */
export default function WideChart<T extends { at: number }>({
  title,
  text,
  figure,
  actions,
  data,
  layers,
  limit,
  showLimit = true,
  top,
  period,
  marks = [],
  moment,
}: {
  title: string;
  text?: ReactNode;
  figure?: { value: string; label: string };
  actions?: ReactNode;
  /** In order of time. A null value leaves a gap. */
  data: T[];
  /** From the bottom up. */
  layers: { key: keyof T & string; label: string; color: string }[];
  /** The most the layers can reach together. */
  limit: number;
  /** False when `limit` is only the height of the chart. */
  showLimit?: boolean;
  /** The highest value, as a thin line with its number. For charts without a limit in view. */
  top?: number;
  period: { from: number; to: number };
  /** Things that happened, as lines across the chart. */
  marks?: { at: number; label: string }[];
  /** The moment the page shows, when that isn't now. */
  moment?: number;
}) {
  const length = period.to - period.from;
  const label = (at: number) => (length > DAY ? `${formatDay(at)}, ${formatTime(at)}` : formatTime(at));
  // Not at the edges, where labels would be cut off
  const ticks = Array.from({ length: TICKS }, (_, i) => period.from + ((i + 0.5) / TICKS) * length);
  const shown = marks.filter((m) => m.at >= period.from && m.at <= period.to);

  return (
    <section className={styles.wide} aria-label={title}>
      <div className={styles.head}>
        <div className={styles.say}>
          <h2>{title}</h2>
          {text && <p>{text}</p>}
          {actions && <div className={styles.actions}>{actions}</div>}
        </div>
        {figure && (
          <p className={styles.figure}>
            <strong>{figure.value}</strong>
            {figure.label}
          </p>
        )}
      </div>
      <div className={styles.chart}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 12, right: 0, bottom: 0, left: 0 }}>
            <XAxis
              dataKey="at"
              type="number"
              domain={[period.from, period.to]}
              allowDataOverflow
              ticks={ticks}
              tickFormatter={label}
              height={20}
              axisLine={false}
              tickLine={false}
              minTickGap={16}
              tick={{ fill: "var(--c-wide-muted)", fontSize: 11 }}
            />
            <YAxis hide domain={[0, limit]} />
            <Tooltip {...chartTooltip} labelFormatter={(at) => label(Number(at))} />
            {showLimit && <ReferenceLine y={limit} stroke="var(--c-wide-hot)" strokeDasharray="3 6" />}
            {top !== undefined && (
              <ReferenceLine
                y={top}
                stroke="var(--c-wide-muted)"
                strokeDasharray="2 5"
                label={{ value: top.toLocaleString(), position: "insideBottomRight", fill: "var(--c-wide-text)", fontSize: 12 }}
              />
            )}
            {layers.map(({ key, label: name, color }) => (
              <Area
                key={key}
                dataKey={key}
                name={name}
                stackId="all"
                type="monotone"
                stroke="none"
                fill={color}
                fillOpacity={1}
                isAnimationActive={false}
              />
            ))}
            {shown.map((m) => (
              <ReferenceLine key={`${m.at} ${m.label}`} x={m.at} stroke="var(--c-wide-text)" strokeDasharray="2 3" />
            ))}
            {moment !== undefined && <ReferenceLine x={moment} stroke="var(--c-wide-text)" strokeWidth={2} />}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <ul className={styles.legend}>
        {layers.map(({ key, label: name, color }) => (
          <li key={key}>
            <i aria-hidden="true" style={{ background: color }} />
            {name}
          </li>
        ))}
        {shown.slice(-2).map((m) => (
          <li key={`${m.at} ${m.label}`}>
            <i aria-hidden="true" data-line />
            {label(m.at)}: {m.label}
          </li>
        ))}
        {shown.length > 2 && <li>and {shown.length - 2} more changes</li>}
      </ul>
    </section>
  );
}

/** Layer colors for the dark background: those of chartSeries, then connections counted elsewhere. */
export const wideSeries = ["#5B7DFF", "#FF7D4F", "#F0BC2E", "#303A78", "#5A5F86"];
