import styles from "./StatStrip.module.css";

export interface Stat {
  label: string;
  value: string;
  note?: string;
  tone?: "warning" | "critical";
}

/** One row of key numbers. */
export default function StatStrip({ stats }: { stats: Stat[] }) {
  return (
    <dl className={styles.strip}>
      {stats.map(({ label, value, note, tone }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            <strong className={tone && styles[tone]}>{value}</strong>
            {note && <span>{note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}
