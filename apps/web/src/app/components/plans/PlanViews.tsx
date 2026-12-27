"use client";

import type { ReactNode } from "react";
import type { PlanStep } from "../../lib/plans";
import CodeBlock from "../ui/CodeBlock";
import { Panel } from "../ui/Panel";
import SegmentedControl from "../ui/SegmentedControl";
import { Empty } from "../ui/states";
import PlanSteps from "./PlanSteps";
import PlanTree from "./PlanTree";
import styles from "./Plans.module.css";

export type PlanView = "tree" | "list" | "json";
const VIEWS = [{ key: "tree", label: "Tree" }, { key: "list", label: "List" }, { key: "json", label: "JSON" }] as const;

/** A plan as a tree, a list or JSON, and beside another one when there is one. */
export default function PlanViews({ title = "Plan", plan, json, view, onView, controls, compare }: {
  title?: string;
  plan: PlanStep | null;
  json: unknown;
  view: PlanView | "compare";
  onView: (view: PlanView | "compare") => void;
  controls?: ReactNode;
  compare?: ReactNode;
}) {
  return (
    <Panel
      title={title}
      aside={<SegmentedControl label="View" options={compare ? [{ key: "compare", label: "Compare" }, ...VIEWS] : VIEWS} value={view} onChange={onView} />}
    >
      {controls && <div className={styles.choices}>{controls}</div>}
      {view === "compare" ? (
        compare
      ) : view === "json" ? (
        <div className={styles.json}><CodeBlock code={JSON.stringify(json, null, 2)} copyLabel="Copy JSON" /></div>
      ) : !plan ? (
        <Empty>This plan can&apos;t be read. Look at its JSON.</Empty>
      ) : view === "list" ? (
        <PlanSteps plan={plan} />
      ) : (
        <PlanTree plan={plan} />
      )}
    </Panel>
  );
}
