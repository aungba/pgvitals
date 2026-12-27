"use client";

import { useState } from "react";
import { toLocalInput } from "../../lib/queryPeriod";
import { Button } from "./Button";
import styles from "./PeriodForm.module.css";

/** Asks for two dates, in the browser's time zone. */
export default function PeriodForm({
  from,
  to,
  onApply,
  onCancel,
}: {
  from: Date;
  to: Date;
  /** Gets ISO dates. */
  onApply: (period: { from: string; to: string }) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState({ from: toLocalInput(from), to: toLocalInput(to) });
  const valid = draft.from !== "" && draft.to !== "" && draft.from < draft.to;

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onApply({ from: new Date(draft.from).toISOString(), to: new Date(draft.to).toISOString() });
      }}
    >
      <label>
        From
        <input type="datetime-local" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
      </label>
      <label>
        To
        <input type="datetime-local" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
      </label>
      <Button type="submit" variant="primary" disabled={!valid}>
        Apply
      </Button>
      <Button onClick={onCancel}>Cancel</Button>
      {!valid && <span role="status">From must be earlier than To</span>}
    </form>
  );
}
