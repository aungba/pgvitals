"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, createDatabase, getOrganization, validateConnection, type ConnectionDetails, type CreateDatabasePayload } from "../../lib/api";
import { describeAccess, explainConnectionError } from "../../lib/connect";
import { MONITOR_USER, setupSql } from "../../lib/setupSql";
import { useApiToken } from "../../lib/useApiToken";
import { Button, LinkButton } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import { Panel, Row, Screen } from "../ui/Panel";
import SegmentedControl from "../ui/SegmentedControl";
import Tag from "../ui/Tag";
import { ErrorNote, Loading } from "../ui/states";
import form from "../ui/form.module.css";
import layout from "../ui/layout.module.css";
import styles from "./AddDatabase.module.css";

const ENVIRONMENTS: { key: NonNullable<CreateDatabasePayload["environment"]>; label: string }[] = [
  { key: "production", label: "Production" },
  { key: "staging", label: "Staging" },
  { key: "development", label: "Development" },
];

/** Prepares access to a database, tries it, and starts to watch it. */
export default function AddDatabase() {
  const { isReady } = useApiToken();
  const org = useQuery({ queryKey: ["org"], queryFn: getOrganization, enabled: isReady });

  if (!org.data) {
    return (
      <Screen title="Add a database">
        <Panel title="Add a database" flush>
          {org.error ? <ErrorNote onRetry={() => org.refetch()}>Couldn&apos;t load your organization. {org.error.message}</ErrorNote> : <Loading label="Loading your organization" />}
        </Panel>
      </Screen>
    );
  }
  if (org.data.role === "member") {
    return (
      <Screen title="Add a database">
        <Panel title="Add a database">
          <div className={layout.details}>
            <p>Only owners and admins of {org.data.name} can add databases. The Team page shows who they are.</p>
            <div className={layout.actions}><LinkButton href="/settings/team">Open Team</LinkButton></div>
          </div>
        </Panel>
      </Screen>
    );
  }
  return (
    <Screen title="Add a database">
      <Row>
        <Prepare />
        <Connect />
      </Row>
    </Screen>
  );
}

function Prepare() {
  const [plans, setPlans] = useState(true);
  const [indexTests, setIndexTests] = useState(false);
  return (
    <Panel title="1. Prepare access" width={400}>
      <div className={form.form}>
        <p>Create a user for PG Vitals in your database. Skip this if you have one. Nothing is installed on your server.</p>
        <label className={form.check}>
          <input type="checkbox" checked={plans} onChange={(e) => setPlans(e.target.checked)} />
          <span>
            Show query plans
            <small>PostgreSQL only explains a query to a user who may read its tables. PG Vitals asks for the plan, not for the rows.</small>
          </span>
        </label>
        <label className={form.check}>
          <input type="checkbox" checked={indexTests} onChange={(e) => setIndexTests(e.target.checked)} />
          <span>
            Test indexes before creating them
            <small>Needs the extension HypoPG. Not every provider has it.</small>
          </span>
        </label>
        <CodeBlock code={setupSql({ plans, indexTests })} />
      </div>
    </Panel>
  );
}

function Connect() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [environment, setEnvironment] = useState(ENVIRONMENTS[0].key);
  const [address, setAddress] = useState("");
  const [shown, setShown] = useState(false);
  const test = useMutation({ mutationFn: () => validateConnection(address.trim()) });
  const add = useMutation({
    mutationFn: () => createDatabase({ name: name.trim(), connectionString: address.trim(), environment }),
    onSuccess: async ({ id }) => {
      await Promise.all([["databases"], ["summary"], ["billing-status"]].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      router.push(`/databases/${id}?added=1`);
    },
  });
  // Still busy while the new page opens, so that a second click can't add it twice
  const busy = test.isPending || add.isPending || add.isSuccess;
  const canAdd = !busy && !!name.trim() && !!address.trim();
  const cause = test.error && explainConnectionError(test.error.message);

  return (
    <Panel title="2. Connect" width={400}>
      <form
        className={form.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (test.data) add.mutate();
          else test.mutate();
        }}
      >
        <label className={form.field}>
          Name
          <input className={form.input} placeholder="orders-prod" maxLength={255} required autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className={form.field}>
          Environment
          <div><SegmentedControl label="Environment" options={ENVIRONMENTS} value={environment} onChange={setEnvironment} /></div>
        </div>
        <div className={form.field}>
          <label htmlFor="address">Address</label>
          <div className={form.withButton}>
            <input
              id="address" className={form.input} data-code type={shown ? "text" : "password"} required autoComplete="off" spellCheck={false}
              placeholder={`postgresql://${MONITOR_USER}:password@host:5432/your_database`}
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
                test.reset();
                add.reset();
              }}
            />
            <Button aria-pressed={shown} onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</Button>
          </div>
        </div>
        <p>It is stored encrypted and not shown again. Most cloud databases need ?sslmode=require at the end, and PG Vitals let through their firewall.</p>
        <div className={layout.actions}>
          {test.data && <Button type="submit" variant="primary" disabled={!canAdd}>{add.isPending || add.isSuccess ? "Adding…" : "Add database"}</Button>}
          <Button type={test.data ? "button" : "submit"} variant={test.data ? "secondary" : "primary"} disabled={busy || !address.trim()} onClick={test.data ? () => test.mutate() : undefined}>
            {test.isPending ? "Testing…" : test.data ? "Test again" : "Test the connection"}
          </Button>
          <LinkButton href="/">Cancel</LinkButton>
        </div>
        {test.error && (
          <>
            <ErrorNote>Couldn&apos;t connect. {cause ?? test.error.message}{cause && ` The answer was: ${test.error.message}`}</ErrorNote>
            <div className={styles.anyway}>
              <Button disabled={!canAdd} onClick={() => add.mutate()}>Add it anyway</Button>
              <p>PG Vitals keeps trying to connect.</p>
            </div>
          </>
        )}
        {add.error && (
          <>
            <ErrorNote>Not added. {add.error.message}</ErrorNote>
            {add.error instanceof ApiError && add.error.status === 403 && <div className={layout.actions}><LinkButton href="/settings/billing">See the plans</LinkButton></div>}
          </>
        )}
        {test.data && <Found details={test.data} />}
      </form>
    </Panel>
  );
}

function Found({ details }: { details: ConnectionDetails }) {
  return (
    <section aria-label="What was found">
      <p role="status" className={form.works}>
        <strong>It works.</strong> PostgreSQL {details.version}, database {details.databaseName}, up to {details.maxConnections.toLocaleString()} connections.
      </p>
      {details.access ? (
        <ul className={styles.checks}>
          {describeAccess(details).map((check) => (
            <li key={check.label}>
              <h3>{check.label}<Tag tone={check.state}>{check.status}</Tag></h3>
              <p>{check.text}</p>
              {check.sql && <CodeBlock code={check.sql} />}
            </li>
          ))}
        </ul>
      ) : (
        <ErrorNote>Couldn&apos;t check what this user may see. You can still add the database.</ErrorNote>
      )}
    </section>
  );
}
