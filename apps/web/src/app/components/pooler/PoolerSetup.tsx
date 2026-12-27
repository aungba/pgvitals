"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { savePooler, testPooler } from "../../lib/api";
import { plural } from "../../lib/format";
import { Button } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import { Panel, Row } from "../ui/Panel";
import { ErrorNote } from "../ui/states";
import layout from "../ui/layout.module.css";
import styles from "./PoolerSetup.module.css";

/** Asks for the address of PgBouncer. The saved one is never shown, because it has a password. */
export default function PoolerSetup({ dbId, change, onSaved, onCancel }: {
  dbId: string;
  /** An address is saved already. */
  change: boolean;
  onSaved: () => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [address, setAddress] = useState("");
  const test = useMutation({ mutationFn: () => testPooler(dbId, address) });
  const save = useMutation({
    mutationFn: async () => {
      await savePooler(dbId, address);
      await onSaved();
    },
  });
  const busy = test.isPending || save.isPending;

  return (
    <Row>
      <Panel title={change ? "Change the address of PgBouncer" : "Set up PgBouncer"} width={420} grow={3}>
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault();
            test.reset();
            save.mutate();
          }}
        >
          <p>With the address of PgBouncer, this page shows how many clients wait for a connection, and for how long. Skip it if you don&apos;t use PgBouncer.</p>
          <label>
            Address of its admin console
            <input
              autoComplete="off"
              spellCheck={false}
              placeholder="postgresql://stats_user:password@host:6432/pgbouncer"
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
                test.reset();
                save.reset();
              }}
            />
          </label>
          <p>It is stored encrypted and not shown again. PG Vitals only runs SHOW POOLS.</p>
          <div className={layout.actions}>
            <Button type="submit" variant="primary" disabled={busy || !address.trim()}>{save.isPending ? "Saving…" : "Save"}</Button>
            <Button disabled={busy || !address.trim()} onClick={() => { save.reset(); test.mutate(); }}>{test.isPending ? "Testing…" : "Test"}</Button>
            {onCancel && <Button disabled={busy} onClick={onCancel}>Cancel</Button>}
          </div>
          {test.data && <p role="status" className={styles.works}>It works. PgBouncer has {plural(test.data.pools, "pool")} now.</p>}
          {test.error && <ErrorNote>{test.error.message}</ErrorNote>}
          {save.error && <ErrorNote>Not saved. {save.error.message}</ErrorNote>}
        </form>
      </Panel>
      <Panel title="What PgBouncer needs" width={320} grow={2}>
        <div className={layout.details}>
          <p>A user who may read its statistics. Add one to pgbouncer.ini and to its user list, then reload PgBouncer:</p>
          <CodeBlock code={"[pgbouncer]\nstats_users = pgvitals"} copyLabel="Copy" />
          <p>PG Vitals has to reach its port, usually 6432. Other poolers, such as RDS Proxy, have no such console and can&apos;t be read. For DigitalOcean and Azure, check whether your plan lets you connect to it.</p>
        </div>
      </Panel>
    </Row>
  );
}
