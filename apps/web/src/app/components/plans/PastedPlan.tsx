"use client";

import { useState } from "react";
import { parsePlan } from "../../lib/plans";
import { Button } from "../ui/Button";
import { Panel } from "../ui/Panel";
import layout from "../ui/layout.module.css";
import { ErrorNote } from "../ui/states";
import PlanViews, { type PlanView } from "./PlanViews";
import styles from "./Plans.module.css";

/** Shows a plan from somewhere else. It stays in the browser. */
export default function PastedPlan({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("");
  const [json, setJson] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<PlanView>("tree");

  const show = () => {
    try {
      // psql puts a + at the end of each line
      const parsed: unknown = JSON.parse(text.replace(/\s*\+\s*$/gm, ""));
      if (!parsePlan(parsed)) throw new Error();
      setJson(parsed);
      setError(null);
    } catch {
      setError("This isn't a plan in JSON. Run EXPLAIN (FORMAT JSON), or EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) for measured times.");
    }
  };

  if (json) {
    return (
      <PlanViews
        title="Your pasted plan"
        plan={parsePlan(json)}
        json={json}
        view={view}
        onView={(next) => next !== "compare" && setView(next)}
        controls={<><p className={layout.hint}>It isn&apos;t saved or sent anywhere.</p><Button onClick={() => setJson(null)}>Paste another</Button><Button onClick={onClose}>Close it</Button></>}
      />
    );
  }
  return (
    <Panel title="Paste a plan" aside={<Button onClick={onClose}>Cancel</Button>}>
      <form
        className={styles.form}
        data-plain
        onSubmit={(e) => {
          e.preventDefault();
          show();
        }}
      >
        <label>
          The output of EXPLAIN (FORMAT JSON). It stays in your browser.
          <textarea rows={6} spellCheck={false} value={text} placeholder='[{"Plan": {"Node Type": …}}]' onChange={(e) => setText(e.target.value)} />
        </label>
        <Button type="submit" variant="primary" disabled={!text.trim()}>Show the plan</Button>
        {error && <ErrorNote>{error}</ErrorNote>}
      </form>
    </Panel>
  );
}
