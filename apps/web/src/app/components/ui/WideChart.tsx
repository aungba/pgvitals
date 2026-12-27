"use client";

import type { ReactNode } from "react";
import { Area, AreaChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { chartTooltip } from "./chart";
import styles from "./WideChart.module.css";

/** A time label. The first one starts at the edge, where a centered one would be cut off. */
function EdgeTick({ x, y, payload }: { x?: number | string; y?: number | string; payload?: { value: string } }) {
  const atEdge = Number(x) < 20;
  return (
    <text x={atEdge ? 16 : x} y={Number(y) + 9} textAnchor={atEdge ? "start" : "middle"} fill="var(--c-wide-muted)" fontSize={11}>
      {payload?.value}
    </text>
  );
}

/** The main chart of a page: its finding as the headline, with the measurements as layers behind it. */
export default function WideChart<T extends object>({
  title,
  text,
  figure,
  actions,
  data,
  xKey,
  layers,
  limit,
}: {
  title: string;
  text?: ReactNode;
  figure?: { value: string; label: string };
  actions?: ReactNode;
  data: T[];
  xKey: keyof T & string;
  /** From the bottom up. */
  layers: { key: keyof T & string; label: string; color: string }[];
  /** The most the layers can reach together. */
  limit: number;
}) {
  return (
    <section className={styles.wide}>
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
              dataKey={xKey}
              height={20}
              axisLine={false}
              tickLine={false}
              minTickGap={60}
              // The last label would be cut off at the edge
              interval="equidistantPreserveStart"
              tick={EdgeTick}
            />
            <YAxis hide domain={[0, limit]} />
            <Tooltip {...chartTooltip} />
            <ReferenceLine y={limit} stroke="var(--c-wide-hot)" strokeDasharray="3 6" />
            {layers.map(({ key, label, color }) => (
              <Area
                key={key}
                dataKey={key}
                name={label}
                stackId="all"
                type="monotone"
                stroke="none"
                fill={color}
                fillOpacity={1}
                isAnimationActive={false}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <ul className={styles.legend}>
        {layers.map(({ key, label, color }) => (
          <li key={key}>
            <i aria-hidden="true" style={{ background: color }} />
            {label}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Layer colors for the dark background, in the order of chartSeries. */
export const wideSeries = ["#5B7DFF", "#FF7D4F", "#F0BC2E", "#303A78"];
