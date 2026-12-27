import type { ReactNode } from "react";
import styles from "./Panel.module.css";

/** The body of a page: its title, for screen readers only, and rows of panels. */
export function Screen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className={styles.screen}>
      <h1 className={styles.hidden}>{title}</h1>
      {children}
    </div>
  );
}

/** Panels side by side. They wrap when there is no room. */
export function Row({ children }: { children: ReactNode }) {
  return <div className={styles.row}>{children}</div>;
}

export function Panel({
  title,
  aside,
  width = 330,
  grow = 1,
  flush = false,
  id,
  children,
}: {
  title: string;
  /** Shown at the right of the title: a count, legend or link. */
  aside?: ReactNode;
  /** Width in pixels below which the panel moves to its own row. */
  width?: number;
  grow?: number;
  /** No padding, for tables and lists that touch the edges. */
  flush?: boolean;
  /** For links to this panel. */
  id?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className={styles.panel} style={{ flex: `${grow} 1 min(${width}px, 100%)` }}>
      <div className={styles.head}>
        <h2>{title}</h2>
        {aside && <div className={styles.aside}>{aside}</div>}
      </div>
      <div className={flush ? styles.flush : styles.body}>{children}</div>
    </section>
  );
}
