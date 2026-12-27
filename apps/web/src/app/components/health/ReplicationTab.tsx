"use client";

import type { ReactNode } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { getReplicaHistory, type Replica, type ReplicationSlot } from "../../lib/api";
import { NONE, formatBytes, formatDay, formatDuration, formatMs, formatTime } from "../../lib/format";
import { replicaTone, slotTone, toLines, type LagPoint } from "../../lib/health";
import { usePageParams } from "../../lib/usePageParams";
import CodeBlock from "../ui/CodeBlock";
import DetailsPanel, { Numbers } from "../ui/DetailsPanel";
import { Panel } from "../ui/Panel";
import Table from "../ui/Table";
import Tag from "../ui/Tag";
import { chartAxis, chartGrid, chartSeries, chartTooltip } from "../ui/chart";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import styles from "./Health.module.css";

type Checked = { capturedAt: string | null; error: string | null };
const MAX_LINES = 4;
const ms = (n: number | null) => (n === null ? NONE : formatMs(n));
const seconds = (n: number | null) => (n === null ? NONE : n < 10 ? `${n.toFixed(1)}s` : formatDuration(n));

/** Replicas and replication slots of the last check. */
export default function ReplicationTab({
  dbId,
  replicas,
  slots,
}: {
  dbId: string;
  replicas: UseQueryResult<Checked & { replicas: Replica[] }>;
  slots: UseQueryResult<Checked & { slots: ReplicationSlot[] }>;
}) {
  const { params, change } = usePageParams();
  const chosen = params.get("slot");
  const selected = slots.data?.slots.find((s) => s.slotName === chosen);

  return (
    <>
      <Panel title="Replicas" flush aside={checkedAt(replicas.data)}>
        <State query={replicas} name="replicas" none="No replica is connected. If you expect one, it is stopped or can't reach this server." empty={!replicas.data?.replicas.length}>
          <Table label="Replicas" minWidth={760}>
            <thead>
              <tr>
                <th scope="col">Replica</th><th scope="col">State</th><th scope="col" data-num>Behind</th><th scope="col" data-num>Still to copy</th>
                <th scope="col" data-num>Write lag</th><th scope="col" data-num>Flush lag</th><th scope="col" data-num>Replay lag</th><th scope="col">Address</th>
              </tr>
            </thead>
            <tbody>
              {replicas.data?.replicas.map((r) => {
                const tone = replicaTone(r);
                const streaming = r.replicationState === "streaming";
                return (
                  <tr key={r.id}>
                    <th scope="row" data-code>{r.replicaName}</th>
                    <td><Tag tone={streaming ? "good" : "critical"}>{streaming ? "Streaming" : r.replicationState}</Tag></td>
                    <td data-num>{streaming && tone ? <Tag tone={tone}>{seconds(r.timeLagSeconds)}</Tag> : seconds(r.timeLagSeconds)}</td>
                    <td data-num>{formatBytes(r.byteLag)}</td>
                    <td data-num>{ms(r.writeLagMs)}</td>
                    <td data-num>{ms(r.flushLagMs)}</td>
                    <td data-num>{ms(r.replayLagMs)}</td>
                    <td data-code>{r.clientAddr ?? "local"}</td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </State>
      </Panel>

      <LagChart dbId={dbId} />

      <div className={layout.split} data-open={!!selected || undefined}>
        <Panel title="Replication slots" flush aside={checkedAt(slots.data)}>
          <State query={slots} name="replication slots" none="This server has no replication slots." empty={!slots.data?.slots.length}>
            <Table label="Replication slots" minWidth={selected ? 440 : 620}>
              <thead>
                <tr>
                  <th scope="col">Slot</th><th scope="col">State</th><th scope="col">WAL</th><th scope="col" data-num>Kept on disk</th>
                  {!selected && <><th scope="col">Type</th><th scope="col">Starts at</th></>}
                </tr>
              </thead>
              <tbody>
                {slots.data?.slots.map((s) => {
                  const tone = slotTone(s);
                  return (
                    <tr key={s.id} className={layout.pick} data-open={s.slotName === chosen || undefined} onClick={() => change({ slot: s.slotName === chosen ? null : s.slotName })}>
                      <th scope="row" data-code style={{ width: "35%" }}><button type="button" aria-expanded={s.slotName === chosen}>{s.slotName}</button></th>
                      <td><Tag tone={s.active ? "good" : (tone ?? "warning")}>{s.active ? "In use" : "No reader"}</Tag></td>
                      <td>{s.conflicting ? "Invalidated" : (s.walStatus ?? NONE)}</td>
                      <td data-num>{s.active && tone ? <Tag tone={tone}>{formatBytes(s.retainedBytes)}</Tag> : formatBytes(s.retainedBytes)}</td>
                      {!selected && <><td>{s.slotType}</td><td data-code>{s.restartLsn ?? NONE}</td></>}
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </State>
        </Panel>
        {selected && <SlotDetails key={chosen} slot={selected} onClose={() => change({ slot: null })} />}
      </div>
    </>
  );
}

const checkedAt = (data: Checked | undefined) => data?.capturedAt && `Checked at ${formatTime(data.capturedAt)}, ${formatDay(data.capturedAt)}`;

/** Tells "found none", "not checked yet" and "couldn't check" apart. */
function State({ query, name, none, empty, children }: {
  query: UseQueryResult<Checked>;
  name: string;
  none: string;
  empty: boolean;
  children: ReactNode;
}) {
  if (query.error) return <ErrorNote onRetry={() => query.refetch()}>Couldn&apos;t load the {name}. {query.error.message}</ErrorNote>;
  if (!query.data) return <Loading label={`Loading the ${name}`} />;
  const { capturedAt, error } = query.data;
  return (
    <>
      {error && <ErrorNote>The last check failed: {error}{capturedAt && !empty && ". This is what the check before found."}</ErrorNote>}
      {!empty ? children : !error && <Empty>{capturedAt ? none : "Waiting for the first check, about 5 minutes."}</Empty>}
    </>
  );
}

function LagChart({ dbId }: { dbId: string }) {
  const { data, error, refetch } = useQuery({ queryKey: ["replica-history", dbId], queryFn: () => getReplicaHistory(dbId), refetchInterval: 60_000 });
  if (error) {
    return <Panel title="Lag, last 24 hours" flush><ErrorNote onRetry={() => refetch()}>Couldn&apos;t load the lag. {error.message}</ErrorNote></Panel>;
  }
  const { names, points } = toLines(data?.history ?? []);
  if (points.length < 2) return null;
  return (
    <Panel title="How far behind, last 24 hours" aside={names.length > MAX_LINES ? `The ${MAX_LINES} slowest of ${names.length}` : undefined}>
      <div className={styles.chart}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={points} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid {...chartGrid} />
            <XAxis dataKey="at" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={(at) => formatTime(at)} minTickGap={50} {...chartAxis} />
            <YAxis width={48} tickCount={3} tickFormatter={(v) => formatDuration(v).replace(" ", "\u00a0")} {...chartAxis} />
            <Tooltip {...chartTooltip} labelFormatter={(at) => `${formatDay(Number(at))}, ${formatTime(Number(at))}`} formatter={(v, name) => [seconds(Number(v)), name]} />
            {names.slice(0, MAX_LINES).map((name, i) => (
              <Line key={name} dataKey={(p: LagPoint) => p.lags[name] ?? null} name={name} stroke={chartSeries[i]} strokeWidth={2} dot={false} isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </Panel>
  );
}

function SlotDetails({ slot: s, onClose }: { slot: ReplicationSlot; onClose: () => void }) {
  return (
    <DetailsPanel title={s.slotName} onClose={onClose}>
      <h3 className={layout.headline}>{s.active ? "In use" : "Nothing reads from it"}</h3>
      <Numbers
        items={[
          ["WAL kept on disk", formatBytes(s.retainedBytes), !!slotTone(s)],
          ["Type", s.plugin ? `${s.slotType}, ${s.plugin}` : s.slotType],
          ["WAL status", s.walStatus],
          ["Starts at", s.restartLsn],
          ["Confirmed up to", s.confirmedFlushLsn],
          ["Temporary", s.temporary ? "Yes" : null],
          ["Invalidated", s.conflicting ? "Yes" : null],
        ]}
      />
      {s.active ? (
        <p>{slotTone(s) ? "Its reader is connected but slow. Check the load and the network of the replica or consumer." : "Its reader is connected and keeps up."} A slot in use can&apos;t be dropped.</p>
      ) : (
        <>
          <p>The server keeps all WAL from this point on until the replica or consumer reads it. If it is only stopped, start it again.</p>
          <section>
            <h3>Only if it is never needed again</h3>
            <CodeBlock code={`SELECT pg_drop_replication_slot('${s.slotName.replace(/'/g, "''")}');`} />
            <p>This can&apos;t be undone. Its replica or consumer then has to be set up again from the start.</p>
          </section>
        </>
      )}
    </DetailsPanel>
  );
}
