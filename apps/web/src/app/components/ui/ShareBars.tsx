import styles from "./ShareBars.module.css";

/** Who uses how much, as one bar each. The longest bar fills the width. */
export default function ShareBars({
  colors,
  rows,
}: {
  /** One for each part. A Legend says what they mean. */
  colors: string[];
  rows: { label: string; parts: number[] }[];
}) {
  const totals = rows.map((r) => r.parts.reduce((a, b) => a + b, 0));
  const max = Math.max(1, ...totals);

  return (
    <ul className={styles.bars}>
      {rows.map((row, i) => (
        <li key={row.label}>
          <span title={row.label}>{row.label}</span>
          <i aria-hidden="true">
            {row.parts.map((value, k) => (
              <b key={k} style={{ width: `${(value / max) * 100}%`, background: colors[k] }} />
            ))}
          </i>
          <strong>{totals[i].toLocaleString()}</strong>
        </li>
      ))}
    </ul>
  );
}
