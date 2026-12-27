import type { ReactNode } from "react";
import styles from "./Table.module.css";

/**
 * A compact table that scrolls sideways when it doesn't fit.
 * Put `data-num` on number cells and `data-code` on SQL or names of database objects.
 */
export default function Table({
  label,
  minWidth = 560,
  children,
}: {
  label: string;
  minWidth?: number;
  children: ReactNode;
}) {
  return (
    <div className={styles.scroll} role="region" aria-label={label} tabIndex={0}>
      <table className={styles.table} style={{ minWidth }}>
        {children}
      </table>
    </div>
  );
}
