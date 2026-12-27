"use client";

import { useQuery } from "@tanstack/react-query";
import { ApiError, getAutovacuum, getHealth, getHealthTables, getReplicas, getReplicationSlots, type Health as HealthNumbers } from "../../lib/api";
import { NONE, formatAge, formatBytes, formatMs, formatNumber, plural } from "../../lib/format";
import { HEALTH_TABS, attention, formatXids, xidTone, type AttentionItem, type HealthTab } from "../../lib/health";
import { useApiToken } from "../../lib/useApiToken";
import { usePageParams } from "../../lib/usePageParams";
import { LinkButton } from "../ui/Button";
import { Panel, Screen } from "../ui/Panel";
import SegmentedControl from "../ui/SegmentedControl";
import StatStrip, { type Stat } from "../ui/StatStrip";
import Tag from "../ui/Tag";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import ReplicationTab from "./ReplicationTab";
import StorageTab from "./StorageTab";
import VacuumTab from "./VacuumTab";
import styles from "./Health.module.css";

const isTab = (value: string | null): value is HealthTab => HEALTH_TABS.some((t) => t.key === value);

/** What needs attention in a database, and the state of its tables, disk use and replicas. */
export default function Health({ dbId }: { dbId: string }) {
  const { isReady } = useApiToken();
  const { params, change } = usePageParams();
  const options = {
    enabled: isReady,
    refetchInterval: 60_000,
    // A plan without this page answers the same every time
    retry: (count: number, error: Error) => count < 2 && !(error instanceof ApiError && error.status === 403),
  };
  const health = useQuery({ queryKey: ["health", dbId], queryFn: () => getHealth(dbId), ...options });
  const tables = useQuery({ queryKey: ["health-tables", dbId], queryFn: () => getHealthTables(dbId), ...options });
  const autovacuum = useQuery({ queryKey: ["autovacuum", dbId], queryFn: () => getAutovacuum(dbId), ...options });
  const replicas = useQuery({ queryKey: ["replicas", dbId], queryFn: () => getReplicas(dbId), ...options });
  const slots = useQuery({ queryKey: ["slots", dbId], queryFn: () => getReplicationSlots(dbId), ...options });

  // Replication is part of every plan
  const locked = health.error instanceof ApiError && health.error.status === 403;
  const chosen = params.get("tab");
  const tab: HealthTab = locked ? "replication" : isTab(chosen) ? chosen : "vacuum";

  const parts = [
    ...(locked ? [] : [["the database's numbers", health], ["tables", tables], ["autovacuum", autovacuum]] as const),
    ["replicas", replicas] as const,
    ["replication slots", slots] as const,
  ];
  const failed = parts.filter(([, q]) => q.error || (q.data && "error" in q.data && q.data.error)).map(([name]) => name);
  const loading = parts.some(([, q]) => q.isPending);
  const items = attention({
    health: health.data, tables: tables.data?.tables, autovacuum: autovacuum.data, replicas: replicas.data?.replicas, slots: slots.data?.slots,
  });
  const current = health.data?.current;

  return (
    <Screen title="Health">
      {locked && (
        <Panel title="Your plan has only replication">
          <div className={styles.tabs}>
            <p>Pro and Team also show vacuum, storage, caches, checkpoints and WAL archiving.</p>
            <LinkButton href="/settings/billing" variant="primary">See the plans</LinkButton>
          </div>
        </Panel>
      )}

      <Panel
        title="What needs attention"
        flush
        aside={current && `Checked ${formatAge(Date.now() - Date.parse(current.capturedAt))} ago`}
      >
        {loading ? (
          <Loading label="Checking the health" lines={2} />
        ) : (
          <>
            {failed.length > 0 && (
              <ErrorNote onRetry={() => parts.forEach(([, q]) => q.error && q.refetch())}>
                Couldn&apos;t check {failed.join(", ")}. {items.length ? "There may be more than this list shows." : "So this page can't say whether all is well."}
              </ErrorNote>
            )}
            {health.data && !current && <Empty>Waiting for the first check, about 5 minutes.</Empty>}
            {items.length > 0 ? (
              <Attention dbId={dbId} items={items} />
            ) : (
              !failed.length && (current || locked) && (
                <p className={styles.fine}>
                  {locked ? "Nothing in replication." : "Nothing. Autovacuum keeps up, and no replica, slot, checkpoint or cache stands out."}
                </p>
              )
            )}
          </>
        )}
      </Panel>

      {!locked && (health.error ? (
        <Panel title="The database" flush>
          <ErrorNote onRetry={() => health.refetch()}>Couldn&apos;t load the numbers. {health.error.message}</ErrorNote>
        </Panel>
      ) : (
        <StatStrip stats={toStats(dbId, health.data)} />
      ))}

      {!locked && (
        <div className={styles.tabs}>
          <SegmentedControl
            label="Part of health"
            options={HEALTH_TABS}
            value={tab}
            onChange={(next) => change({ tab: next === "vacuum" ? null : next, table: null, slot: null, search: null })}
          />
        </div>
      )}
      <div className={layout.content}>
        {tab === "vacuum" && <VacuumTab dbId={dbId} tables={tables} autovacuum={autovacuum} />}
        {tab === "storage" && <StorageTab dbId={dbId} tables={tables.data?.tables} history={health.data?.history ?? []} />}
        {tab === "replication" && <ReplicationTab dbId={dbId} replicas={replicas} slots={slots} />}
      </div>
    </Screen>
  );
}

function Attention({ dbId, items }: { dbId: string; items: AttentionItem[] }) {
  return (
    <ul className={styles.list} aria-label="What needs attention">
      {items.map((item) => (
        <li key={item.key}>
          <span><Tag tone={item.tone}>{item.tone === "critical" ? "Critical" : "Warning"}</Tag></span>
          <div>
            <strong>{item.title}</strong>
            <p>{item.text}</p>
          </div>
          {item.link && <LinkButton href={`/databases/${dbId}${item.link.path}`} scroll={!item.link.path.startsWith("/health") || item.link.path.includes("#")}>{item.link.label}</LinkButton>}
        </li>
      ))}
    </ul>
  );
}

/** Counts are for the last 24 hours. */
function toStats(dbId: string, health: HealthNumbers | undefined): Stat[] {
  const current = health?.current;
  const day = health?.day;
  const trend = (pick: (h: HealthNumbers["history"][number]) => number | null) => health?.history.map(pick);
  const count = (n: number | null | undefined) => (n == null ? NONE : formatNumber(n));
  const early = day?.checkpointsRequested ?? null;
  const checkpoints = early === null || day?.checkpointsTimed == null ? null : early + day.checkpointsTimed;
  const { archiveEnabled = null, archiveFailing = null } = current ?? {};

  return [
    {
      label: "Cache hit",
      value: current?.cacheHitRatio == null ? NONE : `${current.cacheHitRatio.toFixed(1)}%`,
      note: "since the last reset",
      tone: current?.cacheHitRatio != null && current.cacheHitRatio < 90 ? "warning" : undefined,
      trend: trend((h) => h.cacheHitRatio),
    },
    { label: "Database size", value: current?.dbSizeBytes == null ? NONE : formatBytes(current.dbSizeBytes), trend: trend((h) => h.dbSizeBytes) },
    { label: "Commits", value: count(day?.commits), note: day?.rollbacks == null ? "in 24 hours" : `${plural(day.rollbacks, "rollback")}, 24 h` },
    {
      label: "Deadlocks", value: count(day?.deadlocks), note: "in 24 hours", tone: day?.deadlocks ? "warning" : undefined,
      href: day?.deadlocks ? `/databases/${dbId}/logs?filter=deadlock` : undefined,
    },
    { label: "Temp files", value: day?.tempFileBytes == null ? NONE : formatBytes(day.tempFileBytes), note: "in 24 hours" },
    {
      label: "Checkpoints", value: count(checkpoints),
      note: checkpoints === null ? "in 24 hours" : `${early} early, ${formatMs((day?.checkpointWriteMs ?? 0) + (day?.checkpointSyncMs ?? 0))} writing`,
    },
    {
      label: "WAL written", value: current?.walVelocityMbPerMin == null ? NONE : `${formatNumber(current.walVelocityMbPerMin)} MB`,
      note: "per minute", trend: trend((h) => h.walVelocityMbPerMin),
    },
    {
      label: "WAL archiving",
      value: archiveFailing ? "Failing" : archiveEnabled === null ? NONE : archiveEnabled ? "Works" : "Not used",
      note: archiveEnabled ? `${count(day?.archivedWal)} files, ${count(day?.failedWal)} failed` : undefined,
      tone: archiveFailing ? "critical" : undefined,
    },
    {
      label: "Transaction IDs", value: current?.xidPercentUsed == null ? NONE : `${current.xidPercentUsed.toFixed(1)}%`,
      note: current?.xidAge == null ? undefined : `used, ${formatXids(current.xidAge)}`,
      tone: xidTone(current?.xidAge ?? null, current?.autovacuumFreezeMaxAge ?? null) ?? undefined,
    },
    { label: "Connections", value: count(current?.numBackends), note: "to this database", trend: trend((h) => h.numBackends) },
  ];
}
