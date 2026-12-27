import styles from "./Legend.module.css";

/** Says what the colors of a chart mean. */
export default function Legend({ items }: { items: { label: string; color: string; value?: number | string }[] }) {
  return (
    <ul className={styles.legend}>
      {items.map(({ label, color, value }) => (
        <li key={label}>
          <i aria-hidden="true" style={{ background: color }} />
          {label} {value}
        </li>
      ))}
    </ul>
  );
}
