"use client";

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { getPooler, getPoolerHistory, removePooler, type Pool, type Pooler as PoolerData } from "../../lib/api";
import { NONE, formatAge, formatDuration, formatMs, formatNumber, plural } from "../../lib/format";
import { useApiToken } from "../../lib/useApiToken";
import { Button, LinkButton } from "../ui/Button";
import { Panel, Screen } from "../ui/Panel";
import StatStrip from "../ui/StatStrip";
import Table from "../ui/Table";
import Tag from "../ui/Tag";
import WideChart, { wideSeries } from "../ui/WideChart";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import { useSort } from "../ui/useSort";
import PoolerSetup from "./PoolerSetup";

const DAY = 24 * 60 * 60_000;
const OLD = 15 * 60_000;

/** The connection pools of PgBouncer: who waits, and for how long. */
export default function Pooler({ dbId }: { dbId: string }) {
  const { isReady } = useApiToken();
  const [editing, setEditing] = useState(false);
  const { data, error, refetch } = useQuery({ queryKey: ["pooler", dbId], queryFn: () => getPooler(dbId), enabled: isReady, refetchInterval: 60_000 });
  const history = useQuery({
    queryKey: ["pooler-history", dbId], queryFn: () => getPoolerHistory(dbId), enabled: isReady && !!data?.configured, refetchInterval: 60_000,
  });
  const reload = async () => {
    await Promise.all([refetch(), history.refetch()]);
    setEditing(false);
  };
  const remove = useMutation({ mutationFn: () => removePooler(dbId), onSuccess: reload });

  if (!data) {
    return (
      <Screen title="Pooler">
        <Panel title="PgBouncer" flush>
          {error ? <ErrorNote onRetry={() => refetch()}>Couldn&apos;t load the pools. {error.message}</ErrorNote> : <Loading label="Loading the pools" lines={5} />}
        </Panel>
      </Screen>
    );
  }

  const canEdit = data.access === "edit";
  if (!data.configured || editing) {
    return (
      <Screen title="Pooler">
        {canEdit ? (
          <PoolerSetup dbId={dbId} change={data.configured} onSaved={reload} onCancel={data.configured ? () => setEditing(false) : undefined} />
        ) : (
          <Panel title="PgBouncer isn't set up">
            <p>With its address, this page shows how many clients wait for a connection. An owner or admin of your organization can enter it.</p>
          </Panel>
        )}
      </Screen>
    );
  }

  const age = data.checkedAt ? Date.now() - Date.parse(data.checkedAt) : null;
  return (
    <Screen title="Pooler">
      <section className={layout.bar} aria-label="PgBouncer">
        <p className={layout.hint}>
          {age === null ? "PgBouncer hasn't been read yet." : `PgBouncer was read ${formatAge(age)} ago.`} PG Vitals reads it every 5 minutes, so short waits can be missed.
        </p>
        <LinkButton href={`/databases/${dbId}/alerts`}>Set up an alert</LinkButton>
        {canEdit && <Button onClick={() => setEditing(true)}>Change the address</Button>}
        {canEdit && (
          <Button
            disabled={remove.isPending}
            onClick={() => {
              if (window.confirm("Remove PgBouncer? Its address and the pool numbers of this database are deleted. PgBouncer itself isn't changed.")) remove.mutate();
            }}
          >
            {remove.isPending ? "Removing…" : "Remove"}
          </Button>
        )}
      </section>
      {error && <ErrorNote onRetry={() => refetch()}>Couldn&apos;t refresh the pools. {error.message}</ErrorNote>}
      {remove.error && <ErrorNote>Couldn&apos;t remove it. {remove.error.message}</ErrorNote>}
      {data.error ? (
        <ErrorNote>PgBouncer can&apos;t be read: {data.error}{age !== null && `. Below is what it said ${formatAge(age)} ago.`}</ErrorNote>
      ) : (
        age !== null && age > OLD && <p className={layout.warning}>These numbers are old. PG Vitals normally reads PgBouncer every 5 minutes.</p>
      )}
      {age !== null && <Pools data={data} history={history} />}
    </Screen>
  );
}

function Pools({ data: { pools }, history }: { data: PoolerData; history: { data?: Awaited<ReturnType<typeof getPoolerHistory>>; error: Error | null; refetch: () => unknown } }) {
  const { sorted, header } = useSort<Pool, "name" | "user" | "waiting" | "wait" | "active" | "busy" | "free">({
    name: (p) => p.poolName, user: (p) => p.userName, waiting: (p) => p.clWaiting, wait: (p) => p.maxWaitMs,
    active: (p) => p.clActive, busy: (p) => p.svActive, free: (p) => p.svIdle,
  }, "waiting");
  const sum = (key: "clActive" | "clWaiting" | "svActive" | "svIdle") => pools.reduce((total, p) => total + p[key], 0);
  const waiting = sum("clWaiting");
  const longest = Math.max(0, ...pools.map((p) => p.maxWaitMs ?? 0));
  const points = history.data?.history.map((h) => ({ at: Date.parse(h.at), waiting: h.clWaiting, active: h.clActive })) ?? [];
  const most = Math.max(0, ...points.map((p) => p.waiting));
  const now = Date.now();

  return (
    <>
      <StatStrip
        stats={[
          { label: "Clients waiting", value: formatNumber(waiting), note: waiting ? `in ${plural(pools.filter((p) => p.clWaiting).length, "pool")}` : "for a connection", tone: waiting > 5 ? "critical" : waiting ? "warning" : undefined },
          { label: "Longest wait", value: longest ? formatMs(longest) : "None", tone: longest >= 1000 ? "warning" : undefined },
          { label: "Clients served", value: formatNumber(sum("clActive")), note: "have a connection" },
          { label: "Server connections", value: formatNumber(sum("svActive") + sum("svIdle")), note: `${formatNumber(sum("svActive"))} busy, ${formatNumber(sum("svIdle"))} free` },
        ]}
      />
      {history.error ? (
        <Panel title="Last 24 hours" flush><ErrorNote onRetry={() => history.refetch()}>Couldn&apos;t load the last 24 hours. {history.error.message}</ErrorNote></Panel>
      ) : points.length > 1 && (
        <WideChart
          title={most ? `Up to ${plural(most, "client")} waited at once` : "No client had to wait"}
          text={most ? "In the last 24 hours. Clients wait when every server connection of their pool is busy." : "In the last 24 hours, at the moments PgBouncer was read."}
          data={points}
          layers={[
            { key: "waiting", label: "Waiting for a connection", color: wideSeries[1] },
            { key: "active", label: "Served", color: wideSeries[0] },
          ]}
          limit={Math.max(1, ...points.map((p) => p.waiting + p.active)) * 1.1}
          showLimit={false}
          period={{ from: now - DAY, to: now }}
        />
      )}
      <Panel title="Pools" flush aside={pools.length > 0 && `${plural(pools.length, "pool")}, one for each database and user`}>
        {pools.length === 0 ? (
          <Empty>PgBouncer has no pools now. A pool appears when a client connects, and goes away when it is unused.</Empty>
        ) : (
          <Table label="Pools" minWidth={680}>
            <thead>
              <tr>
                {header("name", "Database", "text")}{header("user", "User", "text")}{header("waiting", "Waiting")}{header("wait", "Longest wait")}
                {header("active", "Served")}{header("busy", "Busy connections")}{header("free", "Free connections")}
              </tr>
            </thead>
            <tbody>
              {sorted(pools).map((p) => (
                <tr key={`${p.poolName} ${p.userName}`}>
                  <th scope="row" data-code>{p.poolName}</th>
                  <td data-code>{p.userName ?? NONE}</td>
                  <td data-num>{p.clWaiting ? <Tag tone={p.clWaiting > 5 ? "critical" : "warning"}>{formatNumber(p.clWaiting)}</Tag> : 0}</td>
                  <td data-num>{p.maxWaitMs === null ? NONE : p.maxWaitMs === 0 ? "None" : p.maxWaitMs < 60_000 ? formatMs(p.maxWaitMs) : formatDuration(p.maxWaitMs / 1000)}</td>
                  <td data-num>{formatNumber(p.clActive)}</td>
                  <td data-num>{formatNumber(p.svActive)}</td>
                  <td data-num>{formatNumber(p.svIdle)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
      {waiting > 0 && (
        <Panel title="What to do when clients wait">
          <ul className={layout.tips}>
            <li>Look on Now for long transactions. In transaction mode, each one keeps a server connection until it ends.</li>
            <li>If the database has connections to spare, raise default_pool_size, or pool_size for this database, and reload PgBouncer.</li>
            <li>If all connections are busy with slow queries, a larger pool makes them slower. Look at Queries first.</li>
          </ul>
        </Panel>
      )}
    </>
  );
}
