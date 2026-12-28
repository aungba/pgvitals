import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import {
  db, dbHealthSnapshots, queryPlanSnapshots, queryStats, replicationSlotSnapshots, replicationSnapshots,
  schemaEvents, sessionsSnapshot, snapshots, tableBloatStats,
} from "@pgvitals/db";
import { compareWindows, queryWindow, type WindowQuery } from "../collector/query-windows.js";
import { rootOf } from "../collector/ai-query-optimizer.js";
import { tableWork, type TableWork } from "../collector/plan-regression-collector.js";
import type { PlanNode } from "../lib/explain-executor.js";
import type { Facts, OpenTransactions, Series, Slots, TableFact, Unit } from "./facts.js";
import { kindOf, subjectOf } from "./groups.js";
import { findChange, type Points } from "./series.js";
import type { IncidentRow } from "./track.js";
import type { IncidentProblems } from "./types.js";

/* ===================================================================
   Measure — reads what was collected around an incident
   =================================================================== */

const COUNT = 80;
const HOUR = 60 * 60_000;
/** The 5-minute checks, with room for a slow one. */
const CHECK_MS = 5 * 60_000;
const MAX_GAP_MS = 2.5 * CHECK_MS;
const DDL = /^\s*(ALTER|CREATE\s+(UNIQUE\s+)?INDEX|DROP|TRUNCATE|LOCK\s+TABLE|REINDEX|CLUSTER|VACUUM\s+FULL|REFRESH)/i;
const OPEN = /^idle in transaction/;

const iso = (date: Date) => sql`${date.toISOString()}::timestamptz`;

/** From an hour before the incident, or longer before a long one, until its end or now. */
export function slotsFor(startedAt: Date, endedAt: Date | null, oldest: Date, now = new Date()): Slots {
  const to = endedAt ? new Date(Math.min(now.getTime(), endedAt.getTime() + 10 * 60_000)) : now;
  const length = Math.max(0, to.getTime() - startedAt.getTime());
  const before = Math.min(24 * HOUR, Math.max(HOUR, length / 2));
  const from = new Date(Math.max(startedAt.getTime() - before, Math.min(oldest.getTime(), startedAt.getTime())));
  const stepMs = Math.max(1, (to.getTime() - from.getTime()) / COUNT);
  const index = (at: Date) => Math.min(COUNT - 1, Math.max(0, Math.floor((at.getTime() - from.getTime()) / stepMs)));
  return { from, to, stepMs, count: COUNT, start: index(startedAt), end: index(endedAt ?? to) };
}

const empty = (): Points => Array(COUNT).fill(null);
const slotOf = (s: Slots, at: number) => Math.floor((at - s.from.getTime()) / s.stepMs);

/** Fills the slots that a value covers. A check says something about the time since the one before. */
function spread(slots: Slots, rows: { from: Date; to: Date; value: number | null }[]): Points {
  const points = empty();
  for (const { from, to, value } of rows) {
    if (value === null) continue;
    const first = Math.max(0, slotOf(slots, from.getTime()));
    const last = Math.min(slots.count - 1, slotOf(slots, to.getTime()));
    for (let i = first; i <= last; i++) points[i] = value;
  }
  return points;
}

/** A value that was read at a moment holds until the next check. */
function hold(slots: Slots, rows: { at: Date; value: number | null }[]): Points {
  return spread(slots, rows.map(({ at, value }, i) => {
    const next = rows[i + 1]?.at.getTime() ?? Infinity;
    return { from: at, to: new Date(Math.min(next - 1, at.getTime() + MAX_GAP_MS)), value };
  }));
}

const series = (slots: Slots, key: string, label: string, source: string, unit: Unit, points: Points, step: number): Series =>
  ({ key, label, source, unit, points, result: findChange(points, { from: slots.start, to: slots.end, step }) });

type Base = Pick<Facts, "series" | "maxConnections" | "services" | "blocker" | "openTransactions">;

/** Sessions of one check per slot, the busiest one, so that a long incident isn't slower to read. */
async function measureSessions(id: string, slots: Slots): Promise<Base> {
  const s = snapshots;
  const inPeriod = and(eq(s.monitoredDbId, id), gte(s.timestamp, slots.from), lte(s.timestamp, slots.to));
  const slot = sql<number>`LEAST(${COUNT - 1}, FLOOR(EXTRACT(EPOCH FROM ${s.timestamp} - ${iso(slots.from)}) * 1000 / ${slots.stepMs}::float8))::int`;
  const [totals, picked] = await Promise.all([
    db.select({
      slot: slot.as("slot"),
      used: sql<number>`MAX(COALESCE(${s.serverConnectionCount}, ${s.connectionCount}))::int`,
      elsewhere: sql<number>`MAX(COALESCE(${s.serverConnectionCount}, ${s.connectionCount}) - ${s.connectionCount})::int`,
      onCpu: sql<number | null>`AVG(${s.onCpuCount})::float8`,
      max: sql<number>`MAX(${s.maxConnections})::int`,
    }).from(s).where(inPeriod).groupBy(sql`1`),
    db.selectDistinctOn([sql`slot`], { slot: slot.as("slot"), id: s.id, timestamp: s.timestamp })
      .from(s).where(inPeriod)
      .orderBy(sql`slot`, sql`${s.activeCount} + ${s.idleInTxnCount} + ${s.idleInTxnAbortedCount} DESC`, desc(s.timestamp)),
  ]);

  const line = (value: (row: (typeof totals)[number]) => number | null) => {
    const points = empty();
    for (const row of totals) points[row.slot] = value(row);
    return points;
  };
  const result: Base = {
    series: [
      series(slots, "connections", "Connections", "Whole server", "", line((r) => r.used), 5),
      series(slots, "elsewhere", "Connections", "Other databases", "", line((r) => Math.max(0, r.elsewhere)), 5),
      series(slots, "cpu", "Queries using CPU", "Whole server", "", line((r) => r.onCpu), 2),
    ],
    maxConnections: totals.length ? Math.max(...totals.map((r) => r.max)) : null,
    services: [], blocker: null, openTransactions: [],
  };
  if (picked.length === 0) return result;

  const t = sessionsSnapshot;
  const mine = and(
    eq(t.monitoredDbId, id), gte(t.timestamp, slots.from), lte(t.timestamp, slots.to),
    inArray(t.snapshotId, picked.map((p) => p.id)), sql`COALESCE(${t.applicationName}, '') NOT LIKE 'pgvitals%'`
  );
  const open = sql`${t.state} LIKE 'idle in transaction%'`;
  const waits = sql`(${t.blockingPid} IS NOT NULL OR ${t.waitEventType} = 'Lock')`;
  const [perApp, blocked] = await Promise.all([
    db.select({
      snapshotId: t.snapshotId,
      app: sql<string | null>`NULLIF(${t.applicationName}, '')`.as("app"),
      connections: sql<number>`COUNT(*)::int`,
      idle: sql<number>`(COUNT(*) FILTER (WHERE ${t.state} = 'idle'))::int`,
      open: sql<number>`(COUNT(*) FILTER (WHERE ${open} AND ${t.stateDurationSeconds} >= 5))::int`,
      waiting: sql<number>`(COUNT(*) FILTER (WHERE ${waits}))::int`,
      longest: sql<number | null>`MAX(${t.stateDurationSeconds}) FILTER (WHERE ${open})`,
      user: sql<string | null>`MODE() WITHIN GROUP (ORDER BY ${t.usename}) FILTER (WHERE ${open})`,
      pids: sql<number[] | null>`ARRAY_AGG(${t.pid} ORDER BY ${t.stateDurationSeconds} DESC) FILTER (WHERE ${open} AND ${t.stateDurationSeconds} >= 5)`,
    }).from(t).where(mine).groupBy(t.snapshotId, sql`2`),
    db.select({ snapshotId: t.snapshotId, pid: t.pid, by: t.blockingPid }).from(t).where(and(mine, sql`${t.blockingPid} IS NOT NULL`)),
  ]);
  const slotOfSnapshot = new Map(picked.map((p) => [p.id, p.slot]));
  const timeOfSnapshot = new Map(picked.map((p) => [p.id, p.timestamp.getTime()]));
  const during = (index: number) => index >= slots.start && index <= slots.end;

  // A slot with a check but none of a service's sessions has zero of them
  const checked = new Set(picked.map((p) => p.slot));
  const points = (rows: typeof perApp, value: (row: (typeof perApp)[number]) => number) => {
    const line = empty().map((_, i) => (checked.has(i) ? 0 : null)) as Points;
    for (const row of rows) line[slotOfSnapshot.get(row.snapshotId)!] = (line[slotOfSnapshot.get(row.snapshotId)!] ?? 0) + value(row);
    return line;
  };
  const apps = [...new Set(perApp.map((r) => r.app))].map((app) => ({ app, rows: perApp.filter((r) => r.app === app) }));
  const most = (rows: typeof perApp, value: (row: (typeof perApp)[number]) => number) =>
    Math.max(0, ...rows.filter((r) => during(slotOfSnapshot.get(r.snapshotId)!)).map(value));

  result.services = apps
    .map(({ app, rows }) => {
      const peak = rows.filter((r) => during(slotOfSnapshot.get(r.snapshotId)!)).sort((a, b) => b.connections - a.connections)[0];
      const key = `connections ${app ?? ""}`;
      const line = series(slots, key, "Connections", app ?? "Unknown service", "", points(rows, (r) => r.connections), 3);
      return { line, app, connections: peak?.connections ?? 0, idle: peak?.idle ?? 0, before: line.result.state === "changed" ? line.result.change.before : line.result.state === "steady" ? line.result.before : null };
    })
    .sort((a, b) => b.connections - a.connections)
    .slice(0, 5)
    .map(({ line, ...service }) => {
      result.series.push(line);
      return service;
    });

  for (const { app, rows } of apps.filter((a) => most(a.rows, (r) => r.open) > 0).sort((a, b) => most(b.rows, (r) => r.open) - most(a.rows, (r) => r.open)).slice(0, 3)) {
    const line = points(rows, (r) => r.open);
    // They are only counted after 5 seconds, but say since when they have been idle
    for (const r of rows.filter((x) => x.open > 0)) {
      const seenAt = slotOfSnapshot.get(r.snapshotId)!;
      const began = slotOf(slots, timeOfSnapshot.get(r.snapshotId)! - (r.longest ?? 0) * 1000);
      for (let i = Math.max(0, began); i < seenAt; i++) if (line[i] === 0) line[i] = 1;
    }
    result.series.push(series(slots, `open ${app ?? ""}`, "Open, idle transactions", app ?? "Unknown service", "", line, 1));
    const seen = rows.filter((r) => during(slotOfSnapshot.get(r.snapshotId)!));
    const top = seen.reduce((a, b) => (b.open > a.open ? b : a));
    const item: OpenTransactions = {
      app, user: top.user, sessions: top.open, longestSeconds: Math.max(0, ...seen.map((r) => r.longest ?? 0)),
      pids: [...new Set(seen.flatMap((r) => r.pids ?? []))],
    };
    result.openTransactions.push(item);
  }
  if (perApp.some((r) => r.waiting > 0)) {
    result.series.push(series(slots, "waiting", "Sessions waiting for a lock", "All services", "", points(perApp, (r) => r.waiting), 1));
  }
  result.blocker = await findBlocker(id, picked.filter((p) => during(p.slot)), blocked);
  return result;
}

/** The session that the others wait for, directly or through each other, when most did. */
async function findBlocker(id: string, checks: { id: string; timestamp: Date }[], blocked: { snapshotId: string; pid: number; by: number | null }[]) {
  const roots = new Set<number>();
  let worst: { check: (typeof checks)[number]; root: number; waiting: number } | null = null;
  for (const check of checks) {
    const waitsFor = new Map(blocked.filter((b) => b.snapshotId === check.id).map((b) => [b.pid, b.by!]));
    const counts = new Map<number, number>();
    for (const pid of waitsFor.keys()) {
      const seen = new Set<number>();
      let root = pid;
      while (waitsFor.has(root) && !seen.has(root)) { seen.add(root); root = waitsFor.get(root)!; }
      if (!waitsFor.has(root)) counts.set(root, (counts.get(root) ?? 0) + 1);
    }
    for (const [root, waiting] of counts) {
      roots.add(root);
      if (!worst || waiting >= worst.waiting) worst = { check, root, waiting };
    }
  }
  if (!worst) return null;
  const t = sessionsSnapshot;
  const { check, root, waiting } = worst;
  const [session] = await db.select().from(t).where(and(
    eq(t.monitoredDbId, id), eq(t.timestamp, check.timestamp), eq(t.snapshotId, check.id), eq(t.pid, root)
  )).limit(1);
  return {
    pid: root, waiting, at: check.timestamp, roots: roots.size,
    app: session?.applicationName || null, user: session?.usename ?? null, seconds: session?.stateDurationSeconds ?? null,
    query: session?.queryText ?? null, openTransaction: OPEN.test(session?.state ?? ""), isDdl: DDL.test(session?.queryText ?? ""),
  };
}

const toFact = (q: WindowQuery, minutes: number) => ({
  queryid: q.queryid, text: q.queryText, meanMs: q.meanTimeMs, beforeMs: q.change?.previousMeanTimeMs ?? null,
  callsPerMin: q.calls / minutes, beforeCallsPerMin: q.change?.previousCallsPerMin ?? null,
  extraMsPerMin: q.change?.extraMsPerMin ?? 0, status: q.change?.status ?? null,
});

/** How often queries ran and how long they took, compared with the time before. */
async function measureQueries(id: string, slots: Slots, startedAt: Date, only?: number): Promise<Pick<Facts, "queries" | "series">> {
  const q = queryStats;
  const inPeriod = and(
    eq(q.monitoredDbId, id), gte(q.capturedAt, slots.from), lte(q.capturedAt, slots.to), sql`${q.periodStartedAt} IS NOT NULL`
  );
  const half = new Date(slots.from.getTime() + (startedAt.getTime() - slots.from.getTime()) / 2);
  const [early, during, checks] = await Promise.all([
    queryWindow(id, slots.from, half),
    queryWindow(id, startedAt, new Date(Math.max(slots.to.getTime(), startedAt.getTime() + 1))),
    db.select({
      to: q.capturedAt, from: sql<string>`MIN(${q.periodStartedAt})`,
      calls: sql<number>`SUM(${q.periodCalls})::float8`,
    }).from(q).where(inPeriod).groupBy(q.capturedAt).orderBy(q.capturedAt),
  ]);
  if (checks.length === 0) return { queries: { state: "none" }, series: [] };
  const perMinute = (value: number, from: Date, to: Date) => value / Math.max(1 / 60, (to.getTime() - from.getTime()) / 60_000);
  const lines: Series[] = only !== undefined ? [] : [
    series(slots, "calls", "Queries run", "This database", "/min",
      spread(slots, checks.map((c) => ({ from: new Date(c.from), to: c.to, value: perMinute(c.calls, new Date(c.from), c.to) }))), 10),
  ];
  // Without data that old, all of the time before has to do
  const before = early.coveredMinutes > 0 ? early : await queryWindow(id, slots.from, startedAt);
  if (during.coveredMinutes === 0 || before.coveredMinutes === 0) return { queries: { state: during.coveredMinutes === 0 ? "waiting" : "new" }, series: lines };

  const compared = await compareWindows(id, during, before, { sort: "change", limit: only === undefined ? 20 : 5000 });
  const changed = compared.map((c) => toFact(c, during.coveredMinutes));
  const shown = only !== undefined ? changed.filter((c) => c.queryid === only) : changed.filter((c) => c.status && c.extraMsPerMin > 0).slice(0, 2);
  if (shown.length) {
    const rows = await db.select({
      queryid: q.queryid, to: q.capturedAt, from: sql<string>`MIN(${q.periodStartedAt})`,
      calls: sql<number>`SUM(${q.periodCalls})::float8`, ms: sql<number>`SUM(${q.periodTimeMs})::float8`,
    }).from(q).where(and(inPeriod, inArray(q.queryid, shown.map((c) => c.queryid)))).groupBy(q.queryid, q.capturedAt).orderBy(q.capturedAt);
    for (const { queryid, text } of shown) {
      const own = rows.filter((r) => r.queryid === queryid).map((r) => ({ ...r, from: new Date(r.from) }));
      const label = text.replace(/\s+/g, " ").slice(0, 60);
      lines.push(
        series(slots, `mean ${queryid}`, "Average time", label, "ms", spread(slots, own.map((r) => ({ ...r, value: r.calls > 0 ? r.ms / r.calls : null }))), 1),
        series(slots, `calls ${queryid}`, "Calls", label, "/min", spread(slots, own.map((r) => ({ ...r, value: perMinute(r.calls, r.from, r.to) }))), 5)
      );
    }
  }
  return { queries: { state: "known", changed: only !== undefined ? shown : changed }, series: lines };
}

/** Schema changes shortly before the incident or during it. */
async function measureSchema(id: string, slots: Slots, startedAt: Date): Promise<Facts["schema"]> {
  const e = schemaEvents;
  const rows = await db.select().from(e).where(and(
    eq(e.monitoredDbId, id), gte(e.detectedAt, new Date(startedAt.getTime() - 6 * HOUR)), lte(e.detectedAt, new Date(Math.min(slots.to.getTime(), startedAt.getTime() + 2 * CHECK_MS)))
  )).orderBy(desc(e.detectedAt)).limit(200);
  return rows.map((r) => {
    const d = (r.details ?? {}) as Record<string, unknown>;
    const parts = r.objectName.split(".");
    const isIndex = r.eventType.endsWith("_index");
    return {
      type: r.eventType, object: isIndex ? parts.slice(1).join(".") : r.objectName, at: r.detectedAt,
      table: isIndex ? (d.tableName as string | undefined) ?? null : parts[1] ?? null,
      since: typeof d.since === "string" ? new Date(d.since) : null,
      definition: typeof d.definition === "string" ? d.definition : typeof d.from === "string" && isIndex ? d.from : null,
    };
  });
}

const walk = (node: PlanNode | null, visit: (n: PlanNode) => void) => {
  if (!node) return;
  visit(node);
  node.Plans?.forEach((p) => walk(p, visit));
};
const namesIn = (planJson: unknown, key: "Index Name" | "Relation Name") => {
  const names = new Set<string>();
  walk(rootOf(planJson) as PlanNode | null, (n) => {
    const name = (n as unknown as Record<string, unknown>)[key];
    if (typeof name === "string") names.add(name);
  });
  return [...names];
};

/** Partitions, by the name of their table in the plan: PostgreSQL lists them under one step as gps_1, gps_2 and so on. */
function partitionsIn(planJson: unknown) {
  const groups = new Map<string, Set<string>>();
  walk(rootOf(planJson) as PlanNode | null, (append) => {
    if (!["Append", "Merge Append"].includes(append["Node Type"])) return;
    walk(append, (n) => {
      const parent = n.Alias?.match(/^(.+)_\d+$/)?.[1];
      if (parent && n["Relation Name"]) groups.set(parent, (groups.get(parent) ?? new Set()).add(n["Relation Name"]));
    });
  });
  return new Map([...groups].flatMap(([parent, names]) => (names.size > 1 ? [...names].map((n) => [n, parent] as const) : [])));
}

/** Whether a plan reads a table in another way, or expects clearly more or less work with it. */
function workChanged(before: TableWork | undefined, after: TableWork | undefined) {
  if (!before || !after) return true;
  const differs = (a: number, b: number) => Math.abs(a - b) > 0.2 * Math.max(a, b);
  return before.steps !== after.steps || differs(before.cost, after.cost) || differs(before.rows, after.rows);
}

/** The plans before and after, and the state of the tables that the query reads. */
async function measurePlan(id: string, slots: Slots, startedAt: Date, endedAt: Date | null, queryid: number, oldShape?: string): Promise<Pick<Facts, "plan" | "series">> {
  const p = queryPlanSnapshots;
  const mine = and(eq(p.monitoredDbId, id), eq(p.queryid, queryid));
  const [[after], [query]] = await Promise.all([
    db.select().from(p).where(and(mine, lte(p.capturedAt, endedAt ?? slots.to))).orderBy(desc(p.capturedAt)).limit(1),
    db.select({ text: queryStats.queryText }).from(queryStats).where(and(eq(queryStats.monitoredDbId, id), eq(queryStats.queryid, queryid))).orderBy(desc(queryStats.capturedAt)).limit(1),
  ]);
  // The plan it is compared with, which the alert remembers by its shape. A plan that only costs more has the same one
  const [before] = await db.select().from(p).where(and(
    mine,
    oldShape && oldShape !== after?.planShapeHash ? eq(p.planShapeHash, oldShape) : undefined,
    lte(p.capturedAt, new Date(startedAt.getTime() - (oldShape && oldShape !== after?.planShapeHash ? 0 : CHECK_MS / 2)))
  )).orderBy(desc(p.capturedAt)).limit(1);
  const names = [...new Set([...namesIn(after?.planJson, "Relation Name"), ...namesIn(before?.planJson, "Relation Name")])];
  const [workBefore, workAfter] = [tableWork(before?.planJson), tableWork(after?.planJson)];
  const partitions = new Map([...partitionsIn(before?.planJson), ...partitionsIn(after?.planJson)]);
  const lines: Series[] = [];
  const tables: TableFact[] = [];
  if (names.length) {
    const b = tableBloatStats;
    const rows = await db.select().from(b).where(and(
      eq(b.monitoredDbId, id), inArray(b.tableName, names), gte(b.capturedAt, slots.from), lte(b.capturedAt, slots.to)
    )).orderBy(b.capturedAt);
    for (const name of names) {
      const own = rows.filter((r) => r.tableName === name);
      const last = own.at(-1);
      if (!last) continue;
      const early = own.filter((r) => r.capturedAt < startedAt)[0];
      const pct = (r: typeof last) => (r.nLiveTup + r.nDeadTup > 0 ? (r.nDeadTup / (r.nLiveTup + r.nDeadTup)) * 100 : 0);
      const planChanged = workBefore.size && workAfter.size ? workChanged(workBefore.get(name), workAfter.get(name)) : null;
      tables.push({
        name, live: last.nLiveTup, liveBefore: early?.nLiveTup ?? null, deadPct: pct(last), deadPctBefore: early ? pct(early) : null,
        analyzedAt: [last.lastAnalyze, last.lastAutoanalyze].flatMap((d) => (d ? [d] : [])).sort((x, y) => y.getTime() - x.getTime())[0] ?? null,
        changedRows: last.nModSinceAnalyze, planChanged, partitionOf: partitions.get(name) ?? null,
      });
      if (planChanged !== false) lines.push(series(slots, `dead ${name}`, "Dead rows", name, "%", hold(slots, own.map((r) => ({ at: r.capturedAt, value: pct(r) }))), 5));
    }
  }
  const costs = await db.select({ at: p.capturedAt, value: p.estimatedCost }).from(p)
    .where(and(mine, gte(p.capturedAt, slots.from), lte(p.capturedAt, slots.to))).orderBy(p.capturedAt);
  lines.unshift(series(slots, "cost", "Estimated cost", "This query", "", hold(slots, costs), 1));
  return {
    plan: { text: query?.text ?? "", oldIndexes: namesIn(before?.planJson, "Index Name"), newIndexes: namesIn(after?.planJson, "Index Name"), tables },
    series: lines,
  };
}

async function measureWal(id: string, slots: Slots) {
  const h = dbHealthSnapshots;
  const rows = await db.select({ at: h.capturedAt, value: h.walVelocityMbPerMin }).from(h)
    .where(and(eq(h.monitoredDbId, id), gte(h.capturedAt, slots.from), lte(h.capturedAt, slots.to))).orderBy(h.capturedAt);
  // Measured since the check before
  return series(slots, "wal", "WAL written", "Whole server", "MB/min",
    spread(slots, rows.map((r, i) => ({ from: rows[i - 1]?.at ?? r.at, to: r.at, value: r.value }))), 1);
}

async function measureSlot(id: string, slots: Slots, name: string): Promise<Pick<Facts, "slot" | "series">> {
  const r = replicationSlotSnapshots;
  const rows = await db.select().from(r)
    .where(and(eq(r.monitoredDbId, id), eq(r.slotName, name), gte(r.capturedAt, slots.from), lte(r.capturedAt, slots.to))).orderBy(r.capturedAt);
  const last = rows.at(-1);
  let inactiveSince: Date | null = null;
  for (let i = rows.length - 1; i >= 0 && !rows[i].active; i--) inactiveSince = i > 0 ? rows[i].capturedAt : null;
  return {
    slot: last ? { active: last.active, type: last.slotType, retainedBytes: last.retainedBytes, inactiveSince } : null,
    series: [
      series(slots, "active", "Connected readers", name, "", hold(slots, rows.map((x) => ({ at: x.capturedAt, value: x.active ? 1 : 0 }))), 1),
      series(slots, "retained", "WAL kept", name, "bytes", hold(slots, rows.map((x) => ({ at: x.capturedAt, value: x.retainedBytes }))), 16 * 1024 * 1024),
      await measureWal(id, slots),
    ],
  };
}

async function measureReplica(id: string, slots: Slots, name: string): Promise<Pick<Facts, "replica" | "series">> {
  const r = replicationSnapshots;
  const rows = await db.select().from(r)
    .where(and(eq(r.monitoredDbId, id), eq(r.replicaName, name), gte(r.capturedAt, slots.from), lte(r.capturedAt, slots.to))).orderBy(r.capturedAt);
  const last = rows.at(-1);
  return {
    replica: last ? { state: last.replicationState, byteLag: last.byteLag, timeLagSeconds: last.timeLagSeconds, writeLagMs: last.writeLagMs, replayLagMs: last.replayLagMs } : null,
    series: [
      series(slots, "lag", "Behind by", name, "s", hold(slots, rows.map((x) => ({ at: x.capturedAt, value: x.timeLagSeconds }))), 5),
      series(slots, "bytes", "Still to copy", name, "bytes", hold(slots, rows.map((x) => ({ at: x.capturedAt, value: x.byteLag }))), 16 * 1024 * 1024),
      await measureWal(id, slots),
    ],
  };
}

export interface MeasureOptions {
  /** The oldest data the subscription keeps. */
  oldest: Date;
  /** Whether it has query history. */
  queries: boolean;
}

export async function measure(incident: IncidentRow, { oldest, queries }: MeasureOptions): Promise<Facts> {
  const { monitoredDbId: id, groupKey, startedAt, endedAt } = incident;
  const slots = slotsFor(startedAt, endedAt, oldest);
  const kind = kindOf(groupKey);
  const subject = subjectOf(groupKey);
  const facts: Facts = {
    kind, subject, slots, startedAt, endedAt, problems: incident.problems as IncidentProblems,
    series: [], maxConnections: null, services: [], blocker: null, openTransactions: [],
    queries: { state: queries ? "none" : "plan" }, schema: [], plan: null, slot: null, replica: null,
  };
  const add = (part: Partial<Facts> & { series: Series[] }) => {
    const all = [...facts.series, ...part.series];
    Object.assign(facts, part, { series: all });
  };

  if (kind === "slot") add(await measureSlot(id, slots, subject));
  else if (kind === "replica") add(await measureReplica(id, slots, subject));
  else if (kind === "plan") {
    const [plan, own, schema] = await Promise.all([
      measurePlan(id, slots, startedAt, endedAt, Number(subject), facts.problems.plan_regression?.details.old_plan_shape as string | undefined),
      queries ? measureQueries(id, slots, startedAt, Number(subject)) : null,
      measureSchema(id, slots, startedAt),
    ]);
    if (own) add(own);
    add(plan);
    facts.schema = schema;
  } else {
    const [sessions, all, schema] = await Promise.all([
      measureSessions(id, slots),
      queries ? measureQueries(id, slots, startedAt) : null,
      measureSchema(id, slots, startedAt),
    ]);
    add(sessions);
    if (all) add(all);
    facts.schema = schema;
  }
  return facts;
}
