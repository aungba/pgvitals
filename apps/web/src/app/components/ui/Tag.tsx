import type { ReactNode } from "react";
import styles from "./Tag.module.css";

/** A short status. The words carry the meaning, the color only repeats it. */
export default function Tag({
  tone = "neutral",
  children,
}: {
  tone?: "good" | "warning" | "critical" | "neutral";
  children: ReactNode;
}) {
  return <span className={`${styles.tag} ${styles[tone]}`}>{children}</span>;
}
