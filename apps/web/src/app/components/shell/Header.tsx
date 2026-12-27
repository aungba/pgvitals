"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { NAV_GROUPS, locate, pageHref } from "../../lib/navigation";
import AccountMenu from "./AccountMenu";
import DatabaseSwitcher from "./DatabaseSwitcher";
import styles from "./Header.module.css";

function Mark() {
  const squares = [1, 8.5, 16].flatMap((y) => [1, 8.5, 16].map((x) => ({ x, y })));
  const faded = [2, 5, 7, 8];
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
      {squares.map(({ x, y }, i) => (
        <rect
          key={i}
          x={x}
          y={y}
          width="5"
          height="5"
          fill={i === 4 ? "var(--c-header-accent)" : "currentColor"}
          opacity={faded.includes(i) ? 0.45 : 1}
        />
      ))}
    </svg>
  );
}

export default function Header() {
  const location = locate(usePathname());
  const menu = useRef<HTMLElement>(null);

  // On a phone the menu scrolls sideways, so bring the current group into view
  useEffect(() => {
    const nav = menu.current;
    const current = nav?.querySelector<HTMLElement>("[aria-current]");
    if (nav && current) nav.scrollLeft = current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2;
  }, [location?.group.label]);

  return (
    <header className={styles.header}>
      <Link href="/" className={styles.logo} aria-label="PG Vitals, all databases">
        <Mark />
        <span>PG Vitals</span>
      </Link>
      <DatabaseSwitcher location={location} />
      {location && (
        <nav ref={menu} aria-label="Database" className={styles.nav}>
          {NAV_GROUPS.map((group) => (
            <Link
              key={group.label}
              href={pageHref(location.dbId, group.pages[0])}
              aria-current={group === location.group ? "page" : undefined}
            >
              {group.label}
            </Link>
          ))}
        </nav>
      )}
      <div className={styles.account}>
        <AccountMenu />
      </div>
    </header>
  );
}
