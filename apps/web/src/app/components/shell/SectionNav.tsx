"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { locate, pageHref } from "../../lib/navigation";
import styles from "./Header.module.css";

/** The pages of the current menu group. Not needed for a group with one page. */
export default function SectionNav() {
  const location = locate(usePathname());
  if (!location || location.group.pages.length < 2) return null;

  return (
    <nav aria-label={`${location.group.label} pages`} className={styles.section}>
      {location.group.pages.map((page) => (
        <Link
          key={page.segment}
          href={pageHref(location.dbId, page)}
          aria-current={page === location.page ? "page" : undefined}
        >
          {page.label}
        </Link>
      ))}
    </nav>
  );
}
