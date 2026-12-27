import { formatNumber } from "../../lib/format";
import { comparePlans, type PlanStep } from "../../lib/plans";
import Table from "../ui/Table";
import layout from "../ui/layout.module.css";
import PlanSteps from "./PlanSteps";
import styles from "./Plans.module.css";

interface Side { at: string; plan: PlanStep }

/** What is different between two plans, then both beside each other. */
export default function PlanCompare({ before, after }: { before: Side; after: Side }) {
  const changes = comparePlans(before.plan, after.plan);
  const [a, b] = [before.plan.cost, after.plan.cost];
  const change = a > 0 ? ((b - a) / a) * 100 : 0;

  return (
    <div className={layout.details}>
      <p className={styles.verdict}>
        <strong data-worse={change >= 1 || undefined}>
          {Math.abs(change) < 1 ? "The same estimated cost" : `${Math.abs(change) >= 1000 ? `${formatNumber(b / a)} times the cost` : `${Math.abs(change).toFixed(0)}% ${change > 0 ? "more expensive" : "cheaper"}`}`}
        </strong>{" "}
        {formatNumber(a)} → {formatNumber(b)}
      </p>
      {changes.length === 0 ? (
        <p>Both plans read the same tables in the same way.</p>
      ) : (
        <Table label="What changed" minWidth={420}>
          <thead><tr><th scope="col">What changed</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
          <tbody>
            {changes.map((c) => <tr key={c.what}><th scope="row">{c.what}</th><td>{c.before}</td><td>{c.after}</td></tr>)}
          </tbody>
        </Table>
      )}
      <div className={styles.sides}>
        <section><h3>Before, {before.at}</h3><PlanSteps plan={before.plan} label="Steps before" brief /></section>
        <section><h3>After, {after.at}</h3><PlanSteps plan={after.plan} label="Steps after" brief /></section>
      </div>
    </div>
  );
}
