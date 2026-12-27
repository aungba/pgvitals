"use client";

import { Fragment, useMemo, useState } from "react";
import type { Session } from "../../lib/api";
import { NONE, formatDuration } from "../../lib/format";
import { countBlocked, isOpenTransaction, serviceOf, sessionsToLookAt, stateOf, type SessionState } from "../../lib/sessions";
import { Button } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import { Panel } from "../ui/Panel";
import SegmentedControl from "../ui/SegmentedControl";
import Table, { SortHeader } from "../ui/Table";
import Tag from "../ui/Tag";
import { Empty } from "../ui/states";
import styles from "./Sessions.module.css";

export type SessionFilter = "look" | "all" | "active" | "open" | "blocked" | "idle";
type SortKey = "pid" | "service" | "user" | "state" | "time" | "wait";

const PAGE = 50;
const TONE: Record<SessionState, "critical" | "warning" | "good" | "neutral"> = {
  blocking: "critical", waiting: "warning", open: "warning", active: "good", idle: "neutral", unknown: "neutral",
};

const matches: Record<Exclude<SessionFilter, "look">, (s: Session, blocked: Map<number, number>) => boolean> = {
  all: () => true,
  active: (s) => s.state === "active",
  open: isOpenTransaction,
  blocked: (s, blocked) => blocked.has(s.pid) || s.blockingPid !== null,
  idle: (s) => s.state === "idle",
};

/** The sessions of one moment: first those worth a look, then any of them. */
export default function Sessions({
  sessions,
  filter,
  onFilter,
  isPast,
}: {
  sessions: Session[];
  filter: SessionFilter;
  onFilter: (filter: SessionFilter) => void;
  isPast: boolean;
}) {
  const [search, setSearch] = useState("");
  // Null keeps the order in which they are worth a look
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [limit, setLimit] = useState(PAGE);

  const blocked = useMemo(() => countBlocked(sessions), [sessions]);
  const toLookAt = useMemo(() => sessionsToLookAt(sessions), [sessions]);

  const label = (s: Session): string => {
    const state = stateOf(s, blocked);
    if (state === "blocking") return `Blocks ${blocked.get(s.pid)}`;
    if (state === "waiting") return s.blockingPid !== null ? `Waits for ${s.blockingPid}` : "Waits for a lock";
    return {
      open: s.state === "idle in transaction (aborted)" ? "Failed transaction" : "Open transaction",
      active: "Active", idle: "Idle", unknown: s.state ?? "Unknown",
    }[state];
  };
  const wait = (s: Session) => [s.waitEventType, s.waitEvent].filter(Boolean).join(": ");

  const count = (f: Exclude<SessionFilter, "look">) => sessions.filter((s) => matches[f](s, blocked)).length;
  const options = [
    { key: "look" as const, label: `To look at ${toLookAt.length}` },
    { key: "all" as const, label: `All ${sessions.length}` },
    { key: "active" as const, label: `Active ${count("active")}` },
    { key: "open" as const, label: `Open transaction ${count("open")}` },
    { key: "blocked" as const, label: `Locks ${count("blocked")}` },
    { key: "idle" as const, label: `Idle ${count("idle")}` },
  ];

  const text = search.trim().toLowerCase();
  let rows = filter === "look" ? toLookAt : sessions.filter((s) => matches[filter](s, blocked));
  if (text) {
    rows = rows.filter((s) =>
      [String(s.pid), s.applicationName, s.usename, s.queryText, s.clientAddr].some((v) => v?.toLowerCase().includes(text))
    );
  }
  if (sort) {
    const value = (s: Session): string | number =>
      ({
        pid: s.pid, service: serviceOf(s), user: s.usename ?? "", state: label(s),
        time: s.stateDurationSeconds ?? -1, wait: wait(s),
      })[sort.key];
    const compare = (a: string | number, b: string | number) =>
      typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
    rows = [...rows].sort((a, b) => (sort.descending ? -1 : 1) * compare(value(a), value(b)));
  }

  const header = (key: SortKey, name: string, num = false) => (
    <SortHeader
      num={num}
      sorted={sort?.key === key ? (sort.descending ? "descending" : "ascending") : null}
      onSort={() => setSort({ key, descending: sort?.key === key ? !sort.descending : num })}
    >
      {name}
    </SortHeader>
  );

  return (
    <Panel
      title="Sessions"
      flush
      width={600}
      aside={
        <>
          <input
            type="search"
            className={styles.search}
            placeholder="Search"
            aria-label="Search sessions by ID, service, user, address or SQL"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <SegmentedControl label="Which sessions" options={options} value={filter} onChange={(f) => { onFilter(f); setLimit(PAGE); }} />
        </>
      }
    >
      {rows.length === 0 ? (
        <Empty>
          {text
            ? "No session matches your search."
            : filter === "look"
              ? `No session ${isPast ? "was" : "is"} stuck, blocked or running for long.`
              : "No sessions like this."}
        </Empty>
      ) : (
        <Table label="Sessions" minWidth={760}>
          <thead>
            <tr>
              {header("pid", "Session")}
              {header("service", "Service")}
              {header("user", "User")}
              {header("state", "State")}
              {header("time", "For", true)}
              {header("wait", "Waits on")}
              <th scope="col">Statement</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((s) => {
              const state = stateOf(s, blocked);
              const expanded = open === s.pid;
              return (
                <Fragment key={s.pid}>
                  <tr>
                    <th scope="row" data-code>
                      <button
                        type="button"
                        className={styles.pid}
                        aria-expanded={expanded}
                        title="Show the full statement"
                        onClick={() => setOpen(expanded ? null : s.pid)}
                      >
                        {s.pid}
                      </button>
                    </th>
                    <td className={styles.name} title={serviceOf(s)}>{serviceOf(s)}</td>
                    <td className={styles.name}>{s.usename || NONE}</td>
                    <td><Tag tone={TONE[state]}>{label(s)}</Tag></td>
                    <td data-num>{s.stateDurationSeconds === null ? NONE : formatDuration(s.stateDurationSeconds)}</td>
                    <td className={styles.name}>{wait(s) || NONE}</td>
                    <td data-code className={styles.sql} onClick={() => setOpen(expanded ? null : s.pid)}>{s.queryText || NONE}</td>
                  </tr>
                  {expanded && (
                    <tr>
                      <td colSpan={7} className={styles.more}>
                        <p>
                          From {s.clientAddr || "this server"}
                          {s.queryStart && `, statement started ${new Date(s.queryStart).toLocaleString()}`}
                        </p>
                        {s.queryText && <CodeBlock code={s.queryText} />}
                        <CodeBlock code={`SELECT pg_terminate_backend(${s.pid});`} copyLabel="Copy to end session" />
                        {isPast && <p>The session may be gone by now, or its ID may belong to another one.</p>}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </Table>
      )}
      {rows.length > limit && (
        <div className={styles.rest}>
          <Button onClick={() => setLimit(rows.length)}>Show all {rows.length.toLocaleString()}</Button>
        </div>
      )}
    </Panel>
  );
}
