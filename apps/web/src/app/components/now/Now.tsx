"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getAlertsBetween, getIncidents, getOverview, getSchemaEvents, getSessions, getSnapshots, getTrends, type Session } from "../../lib/api";
import { busiest, isFarBelow, toConnectionPoints, toTimePoints } from "../../lib/connectionHistory";
import { formatAge, formatDay, formatTime } from "../../lib/format";
import { describeProblems } from "../../lib/problems";
import { queriesAround } from "../../lib/queryPeriod";
import { blockingTrees, countStates, groupSessions, type GroupBy } from "../../lib/sessions";
import { toMarks } from "../../lib/timeMarks";
import { isLive, parseTimeView, sinceFirst, timeViewToSearch, windowOf } from "../../lib/timeView";
import { useApiToken } from "../../lib/useApiToken";
import BlockingTree from "../ui/BlockingTree";
import { Button, LinkButton } from "../ui/Button";
import Legend from "../ui/Legend";
import { Panel, Row, Screen } from "../ui/Panel";
import Ring from "../ui/Ring";
import SegmentedControl from "../ui/SegmentedControl";
import ShareBars from "../ui/ShareBars";
import StatStrip from "../ui/StatStrip";
import TimeBar from "../ui/TimeBar";
import WideChart, { wideSeries } from "../ui/WideChart";
import { chartSeries } from "../ui/chart";
import { Empty, ErrorNote, Loading } from "../ui/states";
import DatabaseMenu from "./DatabaseMenu";
import Problems from "./Problems";
import Sessions, { type SessionFilter } from "./Sessions";
import { toStats } from "./stats";
import styles from "./Now.module.css";

const REFRESH = 10_000;
const HOUR = 60 * 60_000;
const NO_SESSIONS: Session[] = [];
const STATES = ["Active", "Open transaction", "Waiting", "Idle", "Elsewhere"];
const LAYERS = [
  { key: "elsewhere", label: "Other databases", color: wideSeries[4] },
  { key: "idle", label: "Idle", color: wideSeries[3] },
  { key: "active", label: "Active", color: wideSeries[0] },
  { key: "open", label: "Open transaction", color: wideSeries[1] },
] as const;
const CHANGES: Record<string, string> = {
  create_table: "created", drop_table: "dropped", add_column: "added", drop_column: "dropped",
  create_index: "created", drop_index: "dropped", alter_column: "changed", alter_index: "changed",
};
const GROUPS = [
  { key: "service", label: "Service" },
  { key: "user", label: "User" },
  { key: "client", label: "Client" },
] as const;

/** The state of one database: now, or at a moment chosen on the time bar. */
export default function Now({ dbId }: { dbId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { isReady } = useApiToken();

  const view = parseTimeView(params);
  const live = isLive(view);
  // Without a chosen moment, a finished period shows its end
  const at = view.at ?? view.to;

  const [paused, setPaused] = useState(false);
  const [problem, setProblem] = useState(params.get("problem"));
  // The Slack message about a blocked session links to its sessions
  const [filter, setFilter] = useState<SessionFilter>(params.get("filter") === "blocked" ? "blocked" : "look");
  const [groupBy, setGroupBy] = useState<GroupBy>("service");

  // The page to add a database leads here
  const [added, setAdded] = useState(params.get("added") === "1");

  // The clock starts in the browser, whose time zone the server doesn't know
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (paused && now !== null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), REFRESH);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused]);

  const every = (ms: number) => (live && !paused ? ms : false);
  const overview = useQuery({
    queryKey: ["overview", dbId, at ?? "now"],
    queryFn: () => getOverview(dbId, at),
    enabled: isReady,
    refetchInterval: every(REFRESH),
    placeholderData: keepPreviousData,
  });
  const { snapshot, utilization, stale } = overview.data ?? {};
  const sessionList = useQuery({
    queryKey: ["sessions", dbId, snapshot?.id],
    queryFn: () => getSessions(dbId, undefined, undefined, snapshot!.id),
    enabled: !!snapshot,
    // A snapshot doesn't change
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });

  // A window that ends now moves on its own, so only its length identifies it
  const whole = windowOf(view, now ?? 0);
  const window = sinceFirst(whole, overview.data?.firstCheckAt);
  const isYoung = window !== whole;
  const moving = window.to === now;
  const period = { from: new Date(window.from).toISOString(), ...(!moving && { to: new Date(window.to).toISOString() }) };
  const windowKey = moving && view.range !== "custom" ? [view.range, isYoung] : [period.from, period.to];
  const ready = isReady && now !== null;
  const slow = window.to - window.from > HOUR ? 60_000 : REFRESH;
  const history = useQuery({
    queryKey: ["snapshots", dbId, ...windowKey],
    queryFn: () => getSnapshots(dbId, 500, period.from, period.to),
    enabled: ready,
    refetchInterval: every(slow),
    placeholderData: keepPreviousData,
  });
  const trends = useQuery({
    queryKey: ["trends", dbId, ...windowKey],
    queryFn: () => getTrends(dbId, period),
    enabled: ready,
    refetchInterval: every(60_000),
    placeholderData: keepPreviousData,
  });
  const alerts = useQuery({
    queryKey: ["alerts-between", dbId, ...windowKey],
    queryFn: () => getAlertsBetween(dbId, period),
    enabled: ready,
    refetchInterval: every(30_000),
    placeholderData: keepPreviousData,
  });
  const schema = useQuery({
    queryKey: ["schema-events", dbId],
    queryFn: () => getSchemaEvents(dbId),
    enabled: isReady,
    staleTime: 5 * 60_000,
  });

  // When nothing is wrong, the last thing that was
  const calm = overview.data?.problems.length === 0;
  const incidents = useQuery({
    queryKey: ["last-incident", dbId, at ?? "now"],
    queryFn: () => getIncidents(dbId, { from: new Date((at ? Date.parse(at) : Date.now()) - 7 * 24 * HOUR).toISOString(), ...(at && { to: at }) }),
    enabled: isReady && calm,
    refetchInterval: every(60_000),
  });
  const last = incidents.data?.incidents.find((i) => i.endedAt && (!at || i.endedAt <= new Date(at).toISOString())) ?? null;

  const sessions = snapshot && sessionList.data ? sessionList.data.sessions : NO_SESSIONS;
  const problems = useMemo(() => describeProblems(overview.data?.problems ?? [], sessions), [overview.data, sessions]);
  const trees = useMemo(() => blockingTrees(sessions), [sessions]);
  const points = useMemo(() => toTimePoints(history.data ?? []), [history.data]);
  const layers = useMemo(() => toConnectionPoints(history.data ?? []), [history.data]);

  const name = overview.data?.database.name ?? "";
  if (now === null || (overview.isPending && !overview.error)) {
    return <Screen title="Now"><Panel title="Now" flush><Loading label="Loading the database" lines={5} /></Panel></Screen>;
  }
  if (!overview.data) {
    return (
      <Screen title="Now">
        <Panel title="Now" flush>
          <ErrorNote onRetry={() => overview.refetch()}>Couldn&apos;t load this database. {overview.error?.message}</ErrorNote>
        </Panel>
      </Screen>
    );
  }

  const moment = snapshot ? Date.parse(snapshot.timestamp) : at ? Date.parse(at) : now;
  // The counts are kept even when the list of sessions is missing
  const listMissing = !!snapshot && !!sessionList.data && !sessionList.isPlaceholderData && sessions.length === 0 && snapshot.connectionCount > 0;
  const parts = listMissing || !sessionList.data
    ? [snapshot?.activeCount ?? 0, (snapshot?.idleInTxnCount ?? 0) + (snapshot?.idleInTxnAbortedCount ?? 0), 0, snapshot?.idleCount ?? 0, 0]
    : countStates(sessions);
  const inOthers = snapshot && utilization ? utilization.connectionCount - snapshot.connectionCount : 0;
  if (utilization) parts[4] = Math.max(0, utilization.connectionCount - parts[0] - parts[1] - parts[2] - parts[3]);
  const peak = busiest(history.data ?? []);
  const limit = Math.max(utilization?.maxConnections ?? 0, peak?.maxConnections ?? 0, 1);
  const far = !!peak && isFarBelow(peak.peakConnectionCount, limit);
  const blockedCount = trees.reduce((sum, t) => sum + t.total, 0);

  return (
    <Screen title={`${name}: ${live ? "now" : `${formatDay(moment)}, ${formatTime(moment)}`}`}>
      <TimeBar
        view={view}
        now={now}
        points={points}
        first={overview.data.firstCheckAt}
        marks={toMarks(alerts.data ?? [], window)}
        paused={paused}
        aside={<DatabaseMenu dbId={dbId} name={name} updated={snapshot?.timestamp ?? null} paused={paused} onPause={setPaused} />}
        onChange={(next) => router.replace(`${pathname}?${timeViewToSearch(next)}`, { scroll: false })}
      />
      {added && (
        <p role="status" className={styles.added}>
          <span><strong>PG Vitals now watches {name}.</strong> Choose where it tells you about problems. Until then they only show here.</span>
          <LinkButton href={`/databases/${dbId}/alerts`}>Set up notifications</LinkButton>
          <Button onClick={() => setAdded(false)}>Close</Button>
        </p>
      )}
      {history.error && <ErrorNote onRetry={() => history.refetch()}>Couldn&apos;t load the history. {history.error.message}</ErrorNote>}
      {overview.error && <ErrorNote onRetry={() => overview.refetch()}>Couldn&apos;t refresh. {overview.error.message}</ErrorNote>}
      {stale && (
        <p role="status" className={styles.stale}>
          <strong>No data for {formatAge(now - moment)}.</strong> These numbers are from {formatDay(moment)}, {formatTime(moment)}.
        </p>
      )}

      <div className={styles.moment} aria-busy={overview.isPlaceholderData || undefined}>
        <Row>
          {snapshot && utilization ? (
            <Ring
              used={utilization.connectionCount}
              limit={utilization.maxConnections}
              small={problems.length === 0}
              label={`of ${utilization.maxConnections.toLocaleString()} connections`}
              parts={STATES.map((label, i) => ({ label, value: parts[i], color: chartSeries[i] }))}
            />
          ) : null}
          {snapshot || problems.length > 0 ? (
            <Problems dbId={dbId} problems={problems} chosen={problem} onChoose={setProblem} moment={moment} now={now} isPast={!live} waiting={blockedCount} rollbacks={overview.data.rollbacks} last={last} />
          ) : (
            <Panel title={live ? "Waiting for the first check" : "No data at this moment"} flush>
              <Empty>
                {live
                  ? "PG Vitals has just started to watch this database. The first numbers appear in a few seconds."
                  : "PG Vitals didn't check this database then. Choose a moment with bars on the time bar."}
              </Empty>
            </Panel>
          )}
        </Row>

        {snapshot && (
          <>
            <StatStrip stats={toStats({ dbId, sessions, health: overview.data.health, trends: trends.data, moment, range: view.range })} />
            {sessionList.error ? (
              <Panel title="Sessions" flush>
                <ErrorNote onRetry={() => sessionList.refetch()}>Couldn&apos;t load the sessions. {sessionList.error.message}</ErrorNote>
              </Panel>
            ) : !sessionList.data ? (
              <Panel title="Sessions" flush><Loading label="Loading the sessions" /></Panel>
            ) : (
              <>
                <Row>
                  {trees.length > 0 && (
                    <Panel title={`${blockedCount} ${blockedCount === 1 ? "session waits" : "sessions wait"} for another`} width={320}>
                      {trees.slice(0, 3).map((t) => <BlockingTree key={t.pid} root={t} />)}
                      {trees.length > 3 && <p className={styles.note}>And {trees.length - 3} smaller groups. Choose Locks in the list of sessions.</p>}
                    </Panel>
                  )}
                  <Panel
                    title="Who holds the connections"
                    width={420}
                    aside={
                      <>
                        <Legend items={STATES.slice(0, 4).map((label, i) => ({ label, color: chartSeries[i] }))} />
                        <SegmentedControl label="Group by" options={GROUPS} value={groupBy} onChange={setGroupBy} />
                      </>
                    }
                  >
                    {sessions.length ? (
                      <ShareBars colors={chartSeries} rows={groupSessions(sessions, groupBy)} />
                    ) : (
                      <p className={styles.note}>{listMissing ? "The list of sessions wasn't kept for this moment." : "No connections to this database."}</p>
                    )}
                    {inOthers > 0 && (
                      <p className={styles.note}>
                        {inOthers.toLocaleString()} more {inOthers === 1 ? "is" : "are"} open to other databases on this server.
                      </p>
                    )}
                  </Panel>
                </Row>
                {!listMissing && <Sessions sessions={sessions} filter={filter} onFilter={setFilter} isPast={!live} />}
              </>
            )}
          </>
        )}
      </div>

      {layers.length > 1 && peak && (
        <WideChart
          title="Connections over time"
          text={`${isYoung ? `Since ${formatTime(window.from)}, when PG Vitals started to watch. ` : ""}Highest at ${window.to - window.from > 24 * HOUR ? `${formatDay(peak.timestamp)}, ` : ""}${formatTime(peak.timestamp)}. ${far ? `Far below the limit of ${limit.toLocaleString()}` : "The dotted line is the limit"} for every database on this server.`}
          figure={{ value: peak.peakConnectionCount.toLocaleString(), label: `of ${peak.maxConnections.toLocaleString()} at most` }}
          actions={<LinkButton href={queriesAround(dbId, new Date(moment).toISOString())}>Queries at this time</LinkButton>}
          data={layers}
          layers={[...LAYERS]}
          // Half the height, so the words above stay readable
          limit={far ? peak.peakConnectionCount * 2 : limit}
          showLimit={!far}
          top={far ? peak.peakConnectionCount : undefined}
          period={window}
          marks={(schema.data?.events ?? []).map((e) => ({
            at: Date.parse(e.detectedAt),
            label: `${e.objectName} ${CHANGES[e.eventType] ?? "changed"}`,
          }))}
          moment={live ? undefined : moment}
        />
      )}
    </Screen>
  );
}
