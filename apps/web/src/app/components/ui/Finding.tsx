import type { ReactNode } from "react";
import styles from "./Finding.module.css";

export interface FindingStep {
  /** What the tile answers: "What we saw", "Where", "Why". */
  label: string;
  value: string;
  note?: string;
}

/** A problem in one sentence, the facts behind it, and below them what to do. */
export default function Finding({ title, steps, children }: { title: string; steps: FindingStep[]; children?: ReactNode }) {
  return (
    <section className={styles.finding}>
      <h2>{title}</h2>
      {steps.length > 0 && <ul>
        {steps.map(({ label, value, note }) => (
          <li key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
            {note && <span>{note}</span>}
          </li>
        ))}
      </ul>}
      {children}
    </section>
  );
}
