"use client";

import Link from "next/link";
import { setTheme, useTheme, type Theme } from "../../lib/theme";
import SegmentedControl from "../ui/SegmentedControl";
import styles from "./Public.module.css";

const THEMES: { key: Theme; label: string }[] = [
  { key: "light", label: "Light" },
  { key: "dark", label: "Dark" },
  { key: "system", label: "System" },
];

/** Below every public page. */
export default function PublicFooter() {
  const theme = useTheme();
  return (
    <footer className={styles.footer}>
      <p>© {new Date().getFullYear()} PG Vitals. All rights reserved.</p>
      <nav aria-label="Legal">
        <Link href="/privacy">Privacy Policy</Link>
        <Link href="/terms">Terms of Service</Link>
        <Link href="/security">Security</Link>
      </nav>
      <SegmentedControl label="Theme" options={THEMES} value={theme} onChange={setTheme} />
    </footer>
  );
}
