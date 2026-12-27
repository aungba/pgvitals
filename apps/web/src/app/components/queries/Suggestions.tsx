"use client";

import { useState } from "react";
import type { QueryStat, QuerySuggestion } from "../../lib/api";
import { formatNumber, plural } from "../../lib/format";
import { detailsOf } from "../../lib/queries";
import { Button } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import { Panel } from "../ui/Panel";
import Tag from "../ui/Tag";
import styles from "./Queries.module.css";

const FEW = 2;

/** What the collector suggests to change, with the index to create when there is one. */
export default function Suggestions({
  suggestions,
  queries,
  onDismiss,
  onTest,
}: {
  suggestions: QuerySuggestion[];
  queries: QueryStat[];
  /** Rejects when it failed. */
  onDismiss: (id: string) => Promise<unknown>;
  onTest: (queryid: number, indexDdl: string) => void;
}) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  if (suggestions.length === 0) return null;

  return (
    <Panel
      title={plural(suggestions.length, "suggestion")}
      flush
      aside={suggestions.length > FEW && <Button onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show ${suggestions.length - FEW} more`}</Button>}
    >
      <ul className={styles.suggestions}>
        {(all ? suggestions : suggestions.slice(0, FEW)).map((s) => {
          const { queryText, indexDdl, savedHours } = detailsOf(s, queries);
          const expanded = open === s.id;
          return (
            <li key={s.id}>
              <div className={styles.suggestion}>
                <Tag tone={s.severity === "critical" ? "critical" : s.severity === "warning" ? "warning" : "neutral"}>
                  {s.severity === "critical" ? "Critical" : s.severity === "warning" ? "Warning" : "Tip"}
                </Tag>
                <p>
                  <strong>{s.title}</strong> {s.description}
                  {savedHours > 0 && indexDdl && <> An index could save up to {formatNumber(savedHours)} h of database time.</>}
                </p>
                <Button aria-expanded={expanded} onClick={() => setOpen(expanded ? null : s.id)}>
                  {expanded ? "Hide" : indexDdl ? "Show the index" : "Show the SQL"}
                </Button>
                <Button
                  onClick={() => {
                    setFailed(null);
                    onDismiss(s.id).catch(() => setFailed(s.id));
                  }}
                >
                  Dismiss
                </Button>
              </div>
              {failed === s.id && <p role="alert">Couldn&apos;t dismiss it. Try again.</p>}
              {expanded && (
                <div className={styles.expanded}>
                  {queryText && <CodeBlock code={queryText} />}
                  {indexDdl && (
                    <>
                      <CodeBlock code={indexDdl} copyLabel="Copy the index" />
                      <Button onClick={() => onTest(s.queryid, indexDdl)}>Test this index</Button>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
