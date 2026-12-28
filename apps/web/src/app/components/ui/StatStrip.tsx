import Link from "next/link";
import Sparkline from "./Sparkline";
import styles from "./StatStrip.module.css";

export interface Stat {
  label: string;
  value: string;
  note?: string;
  tone?: "warning" | "critical";
  /** Its recent values, oldest first. Null where nothing was measured. */
  trend?: (number | null)[];
  /** Where to read more. */
  href?: string;
  /** The page shows only what this tile counts. */
  active?: boolean;
}

const LINE = { warning: "var(--c-warning)", critical: "var(--c-critical)", normal: "var(--c-series-1)" };

/** One row of tiles with key numbers. */
export default function StatStrip({ stats }: { stats: Stat[] }) {
  return (
    <div className={styles.box}>
    <dl className={styles.strip}>
      {stats.map(({ label, value, note, tone, trend, href, active }) => (
        <div key={label} data-active={active || undefined}>
          <dt>
            <span>{label}</span>
            {trend && <Sparkline values={trend} color={LINE[tone ?? "normal"]} className={styles.trend} />}
          </dt>
          <dd>
            <strong className={tone && styles[tone]} data-long={value.length > 14 || undefined}>{href ? <Link href={href} scroll={active === undefined} aria-label={`${label}: ${value}`} aria-current={active || undefined}>{value}</Link> : value}</strong>
            {note && <span>{note}</span>}
          </dd>
        </div>
      ))}
    </dl>
    </div>
  );
}
