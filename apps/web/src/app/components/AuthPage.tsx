import Link from "next/link";
import type { ReactNode } from "react";
import { LogoIcon } from "./Logo";
import styles from "./AuthPage.module.css";

/** Clerk draws its form itself. These follow our theme, because Clerk passes them on to the browser. */
export const clerkLook = {
  variables: {
    colorPrimary: "var(--c-button)",
    colorPrimaryForeground: "var(--c-button-text)",
    colorBackground: "var(--c-panel)",
    colorForeground: "var(--c-text)",
    colorMutedForeground: "var(--c-muted)",
    colorInput: "var(--c-panel)",
    colorInputForeground: "var(--c-text)",
    colorNeutral: "var(--c-text)",
    colorDanger: "var(--c-critical)",
    fontFamily: "inherit",
    borderRadius: "8px",
  },
};

/** Around the forms to sign in and sign up. */
export default function AuthPage({ children }: { children: ReactNode }) {
  return (
    <main className={styles.page}>
      <Link href="/" className={styles.brand}>
        <LogoIcon size={40} />
        <span>PG Vitals</span>
      </Link>
      <p>Monitoring and alerts for PostgreSQL</p>
      {children}
    </main>
  );
}
