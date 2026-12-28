"use client";

import Link from "next/link";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getDatabases } from "../../lib/api";
import { pageHref, type NavLocation } from "../../lib/navigation";
import { useApiToken } from "../../lib/useApiToken";
import Menu, { menuDivider, menuItem } from "../ui/Menu";
import styles from "./Header.module.css";

/** Goes to another database, on the same page. */
export default function DatabaseSwitcher({ location }: { location: NavLocation | null }) {
  const { isReady } = useApiToken();
  const { data: databases, isError, refetch } = useQuery({
    // Asked again for each database, so one that was just added has a name
    queryKey: ["database-switcher", location?.dbId],
    queryFn: () => getDatabases(),
    enabled: isReady,
    placeholderData: keepPreviousData,
  });

  const current = location && databases?.find((d) => d.id === location.dbId);
  const name = location ? (current?.name ?? "Database") : "All databases";

  // "orders-prod" becomes OP
  const short = location ? name.split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 2).map((w) => w[0]).join("") : "All";

  return (
    <Menu
      label={`Switch database, current: ${name}`}
      triggerClassName={styles.switcher}
      onOpen={() => refetch()}
      trigger={
        <>
          <b title={name}>{short}</b>
          <span>
            <strong title={name}>{name}</strong>
            {current && <small>{current.environment}</small>}
          </span>
          <svg width="10" height="12" viewBox="0 0 10 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M2 4.5 5 1.5l3 3M2 7.5l3 3 3-3" />
          </svg>
        </>
      }
    >
      <Link href="/" className={menuItem} aria-current={location ? undefined : "true"}>
        All databases
      </Link>
      <hr className={menuDivider} />
      {databases?.map((db) => (
        <Link
          key={db.id}
          href={location ? pageHref(db.id, location.page) : `/databases/${db.id}`}
          className={menuItem}
          aria-current={db.id === location?.dbId ? "true" : undefined}
        >
          {db.name}
        </Link>
      ))}
      {isError && !databases && <p className={styles.menuNote}>Couldn&apos;t load your databases.</p>}
      {databases?.length === 0 && <p className={styles.menuNote}>No databases yet.</p>}
      <hr className={menuDivider} />
      <Link href="/databases/new" className={menuItem}>
        Add database
      </Link>
    </Menu>
  );
}
