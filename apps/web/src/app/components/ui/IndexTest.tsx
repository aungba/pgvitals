"use client";

import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { simulateIndex } from "../../lib/api";
import { formatNumber } from "../../lib/format";
import { Button } from "./Button";
import { ErrorNote } from "./states";
import styles from "./IndexTest.module.css";

/** Compares the plan of a query with and without an index that doesn't exist. */
export default function IndexTest({ dbId, queryText, start }: { dbId: string; queryText: string; /** The index in the field at first. */ start: string }) {
  const id = useId();
  const [ddl, setDdl] = useState(start);
  const test = useMutation({ mutationFn: (index: string) => simulateIndex(dbId, index, queryText) });

  return (
    <form
      className={styles.test}
      onSubmit={(e) => {
        e.preventDefault();
        if (ddl.trim()) test.mutate(ddl.trim());
      }}
    >
      <label htmlFor={id}>Compares the plan with and without this index. HypoPG only pretends it exists, so nothing is created.</label>
      <textarea id={id} rows={2} spellCheck={false} value={ddl} placeholder="CREATE INDEX ON table (column)" onChange={(e) => setDdl(e.target.value)} />
      <Button type="submit" variant="primary" disabled={test.isPending || !ddl.trim()}>{test.isPending ? "Testing…" : "Run the test"}</Button>
      {test.error && <ErrorNote>{test.error.message}</ErrorNote>}
      {test.data && (
        <p role="status">
          <strong>{test.data.costReductionPct > 0 ? `${test.data.costReductionPct.toFixed(1)}% cheaper` : "No better plan"}</strong>{" "}
          Estimated cost {formatNumber(test.data.costBefore)} → {formatNumber(test.data.costAfter)}
          {test.data.planBefore !== test.data.planAfter && `, ${test.data.planBefore} → ${test.data.planAfter}`}
        </p>
      )}
    </form>
  );
}
