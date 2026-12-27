/* Shared look of the Recharts charts: <XAxis {...chartAxis} />, and so on. */

/** Sessions: active, open transaction, waiting, idle, and those counted elsewhere. */
export const chartSeries = ["var(--c-series-1)", "var(--c-series-2)", "var(--c-series-3)", "var(--c-series-4)", "var(--c-series-5)"];

export const chartAxis = {
  stroke: "var(--c-line)",
  tick: { fill: "var(--c-muted)", fontSize: 11 },
  tickLine: false,
};

export const chartGrid = { stroke: "var(--c-line-soft)", vertical: false };

export const chartTooltip = {
  contentStyle: {
    background: "var(--c-panel)",
    border: "1px solid var(--c-control)",
    borderRadius: 8,
    color: "var(--c-text)",
    fontSize: 12,
    padding: "6px 10px",
  },
  labelStyle: { color: "var(--c-muted)" },
  cursor: { stroke: "var(--c-control)" },
  isAnimationActive: false,
};
