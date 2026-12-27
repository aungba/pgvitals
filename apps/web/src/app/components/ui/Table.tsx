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

/** A column header that sorts. `sorted` is null while another column is in charge. */
export function SortHeader({
  sorted,
  onSort,
  num = false,
  children,
}: {
  sorted: "ascending" | "descending" | null;
  onSort: () => void;
  num?: boolean;
  children: ReactNode;
}) {
  return (
    <th scope="col" aria-sort={sorted ?? "none"} data-num={num || undefined}>
      <button type="button" className={styles.sort} onClick={onSort}>
        {children}
        <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
          <path d={sorted === "ascending" ? "M4 1 7.5 6.5h-7z" : "M4 7 .5 1.5h7z"} fill="currentColor" />
        </svg>
      </button>
    </th>
  );
}
