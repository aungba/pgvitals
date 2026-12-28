"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { MAIN_PAGES, NAV_GROUPS, locate, pageHref } from "../../lib/navigation";
import { useDatabaseMissing } from "../../lib/useDatabaseMissing";
import { setSidebarSmall, useSidebarSmall } from "../../lib/sidebar";
import Logo from "../Logo";
import AccountMenu from "./AccountMenu";
import DatabaseSwitcher from "./DatabaseSwitcher";
import SectionNav from "./SectionNav";
import styles from "./Header.module.css";

function Icon({ path }: { path: string }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

/** Next to an icon of the minimized menu: its name and pages. Shows on hover and keyboard focus. */
function Flyout({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <div className={styles.flyout}>
      <div>
        <strong aria-hidden="true">{label}</strong>
        {children}
      </div>
    </div>
  );
}

/**
 * The menu: a bar at the left that can be minimized to icons, or rows at the top of a narrow window.
 * Its pages are loaded ahead, so they open without waiting for the server.
 */
export default function Header({ pathname, onOpen }: { pathname: string; onOpen: (href: string) => void }) {
  const asked = locate(pathname);
  // The pages of a database that doesn't exist lead nowhere
  const location = useDatabaseMissing(asked?.dbId) ? null : asked;
  const small = useSidebarSmall();
  const menu = useRef<HTMLElement>(null);

  // On a phone the menu scrolls sideways, so bring the current group into view
  useEffect(() => {
    const nav = menu.current;
    const current = nav?.querySelector<HTMLElement>("[aria-current]");
    if (nav && current) nav.scrollLeft = current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2;
  }, [location?.group.label]);

  return (
    <header className={styles.header}>
      <div className={styles.top}>
        <Link href="/" className={styles.logo} aria-label="PG Vitals, all databases">
          <Logo />
          <span>PG Vitals</span>
        </Link>
        <button
          type="button"
          className={styles.toggle}
          aria-label={small ? "Expand menu" : "Minimize menu"}
          title={small ? "Expand menu" : "Minimize menu"}
          onClick={() => setSidebarSmall(!small)}
        >
          <Icon path={`M4 4h16v16H4zM9 4v16${small ? "M13 9l3 3-3 3" : "M16 9l-3 3 3 3"}`} />
        </button>
      </div>
      <div className={styles.switcherBox}>
        <DatabaseSwitcher location={location} />
      </div>
      {location ? (
        <>
          <nav ref={menu} aria-label="Database" className={styles.nav}>
            {NAV_GROUPS.map((group) => {
              const isCurrent = group === location.group;
              return (
                <div key={group.label} className={styles.group}>
                  <Link
                    href={pageHref(location.dbId, group.pages[0])}
                    prefetch
                    onNavigate={(e) => {
                      e.preventDefault();
                      onOpen(pageHref(location.dbId, group.pages[0]));
                    }}
                    // "true": the page itself is marked in the list of the group
                    aria-current={isCurrent ? (group.pages.length > 1 ? "true" : "page") : undefined}
                  >
                    <Icon path={group.icon} />
                    <span>{group.label}</span>
                  </Link>
                  {small ? (
                    <Flyout label={group.label}>
                      <SectionNav location={location} group={group} className={styles.flyoutPages} onOpen={onOpen} />
                    </Flyout>
                  ) : (
                    isCurrent && <SectionNav location={location} group={group} className={styles.pages} onOpen={onOpen} />
                  )}
                </div>
              );
            })}
          </nav>
          {/* On a phone the pages get their own row. Only one of the lists shows. */}
          <SectionNav location={location} group={location.group} className={styles.pagesRow} onOpen={onOpen} />
        </>
      ) : (
        <nav aria-label="Main" className={styles.nav}>
          {MAIN_PAGES.map(({ label, href, icon }) => (
            <div key={href} className={styles.group}>
              <Link
                href={href}
                prefetch
                onNavigate={(e) => {
                  e.preventDefault();
                  onOpen(href);
                }}
                aria-current={pathname === href ? "page" : undefined}
              >
                <Icon path={icon} />
                <span>{label}</span>
              </Link>
              {small && <Flyout label={label} />}
            </div>
          ))}
        </nav>
      )}
      <div className={styles.account}>
        <AccountMenu />
      </div>
    </header>
  );
}
