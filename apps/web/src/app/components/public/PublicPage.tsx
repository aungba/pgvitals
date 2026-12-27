import type { ReactNode } from "react";
import PublicFooter from "./PublicFooter";
import PublicHeader from "./PublicHeader";
import styles from "./Public.module.css";

/** The frame of a public page, with its title. `narrow` keeps lines of text short. */
export default function PublicPage({ title, intro, narrow = false, children }: { title?: string; intro?: ReactNode; narrow?: boolean; children: ReactNode }) {
  return (
    <div className={styles.page}>
      <PublicHeader />
      <main className={narrow ? styles.narrow : undefined}>
        {title && (
          <div className={styles.title}>
            <h1>{title}</h1>
            {intro && <p>{intro}</p>}
          </div>
        )}
        {children}
      </main>
      <PublicFooter />
    </div>
  );
}
