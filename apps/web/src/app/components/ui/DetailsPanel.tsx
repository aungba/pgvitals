"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "./Button";
import { Panel } from "./Panel";
import layout from "./layout.module.css";

/** The details of a chosen row, beside its table or below it. */
export default function DetailsPanel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  // On a small screen the details are below the table, out of sight
  useEffect(() => {
    if (root.current && root.current.getBoundingClientRect().top > window.innerHeight * 0.7) root.current.scrollIntoView({ block: "start" });
  }, []);
  return (
    <div ref={root}>
      <Panel title={title} aside={<Button onClick={onClose}>Close</Button>}>
        <div className={layout.details}>{children}</div>
      </Panel>
    </div>
  );
}

/** Numbers with their names. Ones without a value are left out. */
export function Numbers({ items }: { items: [string, string | null, boolean?][] }) {
  return (
    <dl className={layout.numbers}>
      {items.flatMap(([label, value, hot]) =>
        value === null ? [] : [<div key={label}><dt>{label}</dt><dd data-hot={hot || undefined}>{value}</dd></div>]
      )}
    </dl>
  );
}
