import { NONE, formatMs, formatNumber } from "../../lib/format";
import { flatten, percent, subjectOf, type PlanStep } from "../../lib/plans";
import Table from "../ui/Table";
import { Conditions } from "./PlanTree";
import styles from "./Plans.module.css";

/** The steps of a plan below each other, with everything EXPLAIN said about them. */
export default function PlanSteps({ plan, label = "Steps", brief = false }: { plan: PlanStep; label?: string; /** Only what fits beside another plan. */ brief?: boolean }) {
  return (
    <Table label={label} minWidth={brief ? 380 : 720}>
      <thead>
        <tr>
          <th scope="col">Step</th>
          <th scope="col">Own part</th>
          <th scope="col" data-num>{plan.actual ? "Own time" : "Own cost"}</th>
          <th scope="col" data-num>Rows</th>
          {!brief && <><th scope="col" data-num>Cost</th><th scope="col" data-num>Width</th><th scope="col">Conditions</th></>}
        </tr>
      </thead>
      <tbody>
        {flatten(plan).map((s) => (
          <tr key={s.key}>
            <th scope="row" style={{ paddingLeft: 12 + s.depth * 14 }}>
              {s.name}
              {subjectOf(s) && <code className={styles.subject}>{subjectOf(s)}</code>}
            </th>
            <td><span className={styles.share}><span className={styles.bar} aria-hidden="true" data-hot={s.share >= 0.5 || undefined}><i style={{ width: `${s.share * 100}%` }} /></span>{percent(s.share)}</span></td>
            <td data-num>{s.actual ? formatMs(s.actual.ownMs) : formatNumber(s.ownCost)}</td>
            <td data-num>{s.actual ? `${formatNumber(s.actual.rows)} of ${formatNumber(s.rows)}` : formatNumber(s.rows)}</td>
            {!brief && <><td data-num>{formatNumber(s.cost)}</td><td data-num>{s.width ?? NONE}</td><td><Conditions step={s} /></td></>}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
