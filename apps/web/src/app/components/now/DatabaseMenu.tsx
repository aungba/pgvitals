"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { deleteDatabase } from "../../lib/api";
import Menu, { menuDivider, menuItem } from "../ui/Menu";
import styles from "./DatabaseMenu.module.css";

/** Less used actions: pause updates, delete the database. */
export default function DatabaseMenu({
  dbId,
  name,
  updated,
  paused,
  onPause,
}: {
  dbId: string;
  name: string;
  /** When the newest numbers were collected. */
  updated: string | null;
  paused: boolean;
  onPause: (paused: boolean) => void;
}) {
  const router = useRouter();
  const queries = useQueryClient();
  const [state, setState] = useState<"idle" | "deleting" | { error: string }>("idle");

  const remove = async () => {
    if (!window.confirm(`Delete "${name}"? This also deletes its whole history: snapshots, sessions, alerts and query statistics.`)) return;
    setState("deleting");
    try {
      await deleteDatabase(dbId);
      queries.removeQueries({ queryKey: ["summary"] });
      router.push("/");
    } catch (e) {
      setState({ error: e instanceof Error ? e.message : "Try again." });
    }
  };

  return (
    <Menu
      label="Database options"
      triggerClassName={styles.trigger}
      panelClassName={styles.panel}
      trigger={
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <circle cx="3" cy="8" r="1.5" /><circle cx="8" cy="8" r="1.5" /><circle cx="13" cy="8" r="1.5" />
        </svg>
      }
    >
      <p className={styles.note}>{updated ? `Last checked ${new Date(updated).toLocaleString()}` : "Not checked yet"}</p>
      <button type="button" className={menuItem} onClick={() => onPause(!paused)}>
        {paused ? "Resume updates" : "Pause updates"}
      </button>
      <hr className={menuDivider} />
      <button type="button" className={`${menuItem} ${styles.danger}`} disabled={state === "deleting"} onClick={remove}>
        {state === "deleting" ? "Deleting…" : "Delete database"}
      </button>
      {typeof state === "object" && <p role="alert" className={styles.note}>Couldn&apos;t delete it. {state.error}</p>}
    </Menu>
  );
}
