"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import Logo from "../Logo";
import { LinkButton } from "../ui/Button";
import Menu, { menuDivider, menuItem } from "../ui/Menu";
import styles from "./Public.module.css";

const clerkEnabled = !!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

const LINKS = [
  { href: "/landing#features", label: "Features" },
  { href: "/quickstart", label: "Quickstart" },
  { href: "/docs", label: "Docs" },
  { href: "/faq", label: "FAQ" },
  { href: "/security", label: "Security" },
];

/** On top of every public page. On a phone, the links are in a menu. */
export default function PublicHeader() {
  const pathname = usePathname();
  const { isSignedIn } = useAuth();
  const visitor = clerkEnabled && !isSignedIn;
  const current = (href: string) => (pathname === href ? "page" : undefined);

  return (
    <header className={styles.header}>
      <Link href="/landing" className={styles.brand}>
        <Logo size={26} />
        PG Vitals
      </Link>
      <nav aria-label="Website" className={styles.links}>
        {LINKS.map(({ href, label }) => (
          <Link key={href} href={href} aria-current={current(href)}>{label}</Link>
        ))}
      </nav>
      <div className={styles.enter}>
        {visitor && <LinkButton href="/sign-in" className={styles.signIn}>Sign in</LinkButton>}
        <LinkButton variant="primary" href={visitor ? "/sign-up" : "/"}>{visitor ? "Start free" : "Open the app"}</LinkButton>
      </div>
      <div className={styles.menu}>
        <Menu
          label="Menu"
          triggerClassName={styles.menuButton}
          panelClassName={styles.menuPanel}
          trigger={
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M4 7h16M4 12h16M4 17h16" />
            </svg>
          }
        >
          {LINKS.map(({ href, label }) => (
            <Link key={href} href={href} className={menuItem} aria-current={current(href)}>{label}</Link>
          ))}
          {visitor && (
            <>
              <hr className={menuDivider} />
              <Link href="/sign-in" className={menuItem}>Sign in</Link>
            </>
          )}
        </Menu>
      </div>
    </header>
  );
}
