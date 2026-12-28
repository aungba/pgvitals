import { describe, expect, it } from "vitest";
import { judge } from "../src/incidents/analyze.js";
import type { Facts, Series } from "../src/incidents/facts.js";
import { findChange, type Points } from "../src/incidents/series.js";
import { inUtc } from "../src/incidents/types.js";

const repeat = (n: number, ...values: (number | null)[]) => Array.from({ length: n }, (_, i) => values[i % values.length]);

describe("when a number left its normal range", () => {
  const change = (points: Points, from = 20, step = 1) => findChange(points, { from, to: points.length - 1, step });

  it("is where it rose for good, not an earlier short peak", () => {
    expect(change([...repeat(5, 4), 40, ...repeat(10, 4), ...repeat(10, 20)])).toEqual({
      state: "changed", change: { index: 16, before: 4, peak: 20, direction: "up" },
    });
  });
  it("can be long before the incident, and also down", () => {
    expect(change([...repeat(12, 100), ...repeat(18, 10)])).toMatchObject({ change: { index: 12, before: 100, peak: 10, direction: "down" } });
  });
  it("allows for gaps and short returns", () => {
    expect(change([...repeat(18, 5, null), 30, null, null, 5, 31, 30, null, 30])).toMatchObject({ change: { index: 18, before: 5 } });
  });
  it("ignores the noise that was there before", () => {
    expect(change([...repeat(20, 10, 30, 18, 22), ...repeat(8, 32)])).toMatchObject({ state: "steady" });
    expect(change([...repeat(20, 3), ...repeat(8, 5)], 20, 5)).toEqual({ state: "steady", before: 3 });
  });
  it("isn't known without data from before", () => {
    expect(change([...repeat(20, null), ...repeat(8, 30)])).toEqual({ state: "unknown" });
    expect(change(repeat(10, 30), 0)).toEqual({ state: "unknown" });
  });
});

/* One slot is a minute. The incident starts at 60 and goes on */
const START = new Date("2026-03-01T10:00:00Z");
const slots = { from: new Date("2026-03-01T09:00:00Z"), to: new Date("2026-03-01T10:20:00Z"), stepMs: 60_000, count: 80, start: 60, end: 79 };
const series = (key: string, before: number, after: number, at: number, step = 1): Series => {
  const points = [...repeat(at, before), ...repeat(80 - at, after)];
  return { key, label: key, source: key.split(" ")[1] ?? "server", unit: "", points, result: findChange(points, { from: 60, to: 79, step }) };
};
const problem = (ruleType: string, details = {}) => ({
  ruleType, severity: "critical" as const, title: ruleType, description: "", firstSeen: START.toISOString(), lastSeen: START.toISOString(),
  count: 1, most: 1, details, current: [], confirmed: true, over: false,
});
const facts = (rules: string[], rest: Partial<Facts> = {}): Facts => ({
  kind: "sessions", subject: "sessions", slots, startedAt: START, endedAt: null,
  problems: Object.fromEntries(rules.map((r) => [r, problem(r)])),
  series: [], maxConnections: 100, services: [], blocker: null, openTransactions: [], queries: { state: "known", changed: [] },
  schema: [], plan: null, slot: null, replica: null, ...rest,
});
const verdicts = (f: Facts) => Object.fromEntries(judge(f).causes.map((c) => [c.id, c.verdict]));
const blocker = {
  pid: 7, app: "orders", user: "app", openTransaction: false, seconds: 60, query: "UPDATE t SET a = 1", isDdl: false, waiting: 5, at: START, roots: 1,
};
const query = (status: "slower" | "more_calls", extra = {}) => ({
  queryid: 1, text: "SELECT * FROM orders WHERE a = $1", meanMs: 900, beforeMs: 2, callsPerMin: 100, beforeCallsPerMin: 90, extraMsPerMin: 50_000, status, ...extra,
});
const flat = [series("calls", 500, 500, 60), series("elsewhere", 2, 2, 60, 5)];

describe("sessions and connections", () => {
  const stuck = { app: "orders", user: "app", sessions: 12, longestSeconds: 400, pids: [7, 8] };
  const outage = facts(["idle_in_transaction_long", "connection_exhaustion", "blocking_chain_long"], {
    series: [series("open orders", 0, 40, 50), series("connections orders", 10, 60, 50, 3), series("connections", 30, 85, 50, 5), series("waiting", 0, 6, 55), ...flat],
    openTransactions: [stuck], blocker: { ...blocker, openTransaction: true },
    services: [{ app: "orders", connections: 60, idle: 5, before: 10 }],
  });

  it("open transactions that explain the locks and the connections are the likely cause", () => {
    const { cause, strength, causes, steps } = judge(outage);
    expect(cause).toMatchObject({ title: "orders leaves transactions open", verdict: "likely" });
    expect(strength).toBe("strong");
    expect(cause!.now!.sql).toContain("application_name = 'orders'\n  AND state LIKE 'idle in transaction%'");
    // The same thing isn't listed twice
    expect(causes.map((c) => [c.id, c.verdict])).toEqual([
      ["open_transactions orders", "likely"], ["slow_query", "ruled_out"], ["traffic", "ruled_out"], ["other_databases", "ruled_out"],
    ]);
    expect(steps.map((s) => [s.role, s.at.slice(11, 16), s.text])).toEqual([
      ["first", "09:50", "orders leaves transactions open"], ["effect", "09:50", "Connections climb to 85"],
      ["effect", "09:55", "Sessions wait for a lock"], ["noticed", "10:00", expect.any(String)],
    ]);
  });
  it("once it is over, SQL that ends sessions isn't offered", () => {
    expect(judge({ ...outage, endedAt: START }).cause!.now).toBeUndefined();
    expect(judge({ ...outage, endedAt: START }).cause!.later).toBeDefined();
  });
  it("who holds the lock stays the cause when connections drifted before, or a pool is full", () => {
    const f = facts(["blocking_chain_long", "pool_exhaustion"], {
      series: [
        series("open orders", 0, 7, 58), series("open other", 0, 1, 58), series("waiting", 0, 3, 58), series("connections", 14, 25, 48, 5),
        series("connections orders", 0, 11, 58, 3), series("connections web", 0, 4, 58, 3), ...flat,
      ],
      openTransactions: [{ ...stuck, sessions: 7 }, { ...stuck, app: "other", sessions: 1, longestSeconds: 9, pids: [9] }],
      blocker: { ...blocker, openTransaction: true, waiting: 3 },
      services: [{ app: "orders", connections: 11, idle: 4, before: 0 }, { app: "web", connections: 4, idle: 3, before: 0 }],
    });
    const { cause, causes, steps } = judge(f);
    expect(cause).toMatchObject({ id: "open_transactions orders", verdict: "likely", why: "7 of its sessions ran a query and never committed. One of them, 7, holds a lock that 3 other sessions need." });
    expect(causes.filter((c) => c.id.startsWith("connections"))).toEqual([]);
    expect(steps.map((s) => s.text)).not.toContain("other leaves transactions open");
  });
  it("shares of the new connections don't add up to more than all", () => {
    const worker = { app: "worker", connections: 40, idle: 0, before: 0 };
    expect(verdicts(facts(["connection_exhaustion"], {
      services: [worker, { ...worker, app: "web" }],
      series: [series("connections", 30, 60, 57, 5), series("connections worker", 0, 40, 57, 3), series("connections web", 0, 40, 57, 3), ...flat],
    }))).toMatchObject({ "connections worker": "possible", "connections web": "possible" });
  });
  it("open transactions that began after the trouble aren't its cause", () => {
    expect(verdicts(facts(["connection_exhaustion"], {
      series: [series("open orders", 0, 12, 70), series("connections", 30, 85, 50, 5), ...flat], openTransactions: [stuck],
    }))).toMatchObject({ "open_transactions orders": "ruled_out" });
    // Nobody should end sessions that aren't the cause
    expect(judge(facts(["connection_exhaustion"], {
      series: [series("open orders", 0, 12, 70), series("connections", 30, 85, 50, 5)], openTransactions: [stuck],
    })).causes.find((c) => c.id === "open_transactions orders")!.now).toBeUndefined();
  });
  it("names with quotes can't break out of the SQL", () => {
    const f = { ...outage, openTransactions: [{ ...stuck, app: "x'; DROP TABLE t; --", user: 'a"b' }] };
    const { now, later } = judge(f).causes.find((c) => c.id.startsWith("open_"))!;
    expect(now!.sql ?? "").toContain("'x''; DROP TABLE t; --'");
    expect(later!.sql).toContain('ALTER ROLE "a""b"');
  });

  it("a schema change that everyone waits for", () => {
    const { cause } = judge(facts(["lock_queue_storm"], { blocker: { ...blocker, isDdl: true, query: "ALTER TABLE t ADD c int" }, series: [series("waiting", 0, 6, 59), ...flat] }));
    expect(cause).toMatchObject({ id: "lock", verdict: "likely", title: "A schema change in orders locks a table" });
    expect(cause!.now!.sql).toContain("WHERE pid = 7\n  AND application_name = 'orders'\n  AND backend_start <");
  });
  it("many short locks aren't blamed on one session", () => {
    expect(verdicts(facts(["lock_queue_storm"], { blocker: { ...blocker, roots: 6 }, series: flat }))).toMatchObject({ hot_rows: "possible" });
  });
  it("a lock whose holder wasn't seen can't be told", () => {
    expect(verdicts(facts(["blocking_chain_long"], { series: flat }))).toMatchObject({ lock: "unknown", open_transactions: "ruled_out" });
  });

  it("a service that opened most of the new connections", () => {
    const service = { app: "worker", connections: 60, idle: 55, before: 5 };
    const f = facts(["connection_exhaustion"], { services: [service], series: [series("connections worker", 5, 60, 57, 3), series("connections", 30, 85, 57, 5), ...flat] });
    expect(judge(f).cause).toMatchObject({ id: "connections worker", verdict: "likely" });
    // The same growth, because its sessions hang behind a lock
    expect(verdicts({ ...f, blocker, series: [...f.series, series("waiting", 0, 9, 56)] })).toMatchObject({ lock: "likely", "connections worker": "possible" });
  });
  it("another database on the server", () => {
    expect(judge(facts(["connection_exhaustion"], { series: [series("connections", 30, 85, 57, 5), series("elsewhere", 2, 57, 57, 5), series("calls", 500, 500, 60)] })).cause)
      .toMatchObject({ id: "other_databases", verdict: "likely" });
  });

  it("CPU: more calls, or a slower query", () => {
    expect(judge(facts(["cpu_pressure"], { queries: { state: "known", changed: [query("more_calls")] }, series: [series("calls", 500, 5000, 58, 10)] })).cause)
      .toMatchObject({ id: "traffic", title: "One query runs much more often", verdict: "likely" });
    expect(judge(facts(["cpu_pressure"], { queries: { state: "known", changed: [query("slower")] }, series: flat })).cause)
      .toMatchObject({ id: "slow_query 1", verdict: "likely" });
  });
  it("a query that is slow because it waits for a lock is an effect", () => {
    expect(verdicts(facts(["blocking_chain_long"], { blocker, queries: { state: "known", changed: [query("slower")] }, series: flat }))).toMatchObject({ slow_query: "ruled_out", lock: "likely" });
  });
  it("a slower query whose index was dropped says so, and how to get it back", () => {
    const drop = { type: "drop_index", object: "orders_a", table: "orders", at: START, since: null, definition: "CREATE UNIQUE INDEX orders_a ON public.orders USING btree (a)" };
    expect(judge(facts(["cpu_pressure"], { schema: [drop], queries: { state: "known", changed: [query("slower")] }, series: flat })).cause)
      .toMatchObject({ title: "A query got slower because its index is gone", now: { sql: "CREATE UNIQUE INDEX CONCURRENTLY orders_a ON public.orders USING btree (a);" } });
  });

  it("no clear cause when nothing fits", () => {
    const result = judge(facts(["connection_exhaustion"], { series: [series("connections", 80, 80, 60, 5), ...flat] }));
    expect(result).toMatchObject({ cause: null, strength: null });
    expect(result.causes.every((c) => c.verdict === "ruled_out")).toBe(true);
  });
  it.each([["plan", "query history"], ["waiting", "every 5 minutes"], ["none", "pg_stat_statements"]] as const)("without query data (%s) traffic can't be told", (state, text) => {
    const cause = judge(facts(["cpu_pressure"], { queries: { state } })).causes.find((c) => c.id === "traffic")!;
    expect(cause.verdict).toBe("unknown");
    expect(cause.evidence[0].text).toContain(text);
  });
});

describe("a worse plan", () => {
  const table = { name: "orders", liveBefore: 1000, live: 1000, deadPct: 1, deadPctBefore: 1, analyzedAt: START, changedRows: 10 as number | null, planChanged: true as boolean | null, partitionOf: null as string | null };
  const plan = { text: "", oldIndexes: ["orders_a"], newIndexes: [], tables: [table] };
  const drop = { type: "drop_index", object: "orders_a", table: "orders", at: START, since: null, definition: "CREATE INDEX orders_a ON orders (a)" };
  const about = (rest: Partial<Facts>) => facts(["plan_regression"], { kind: "plan", subject: "1", plan, ...rest });

  it("whose index was dropped", () => {
    expect(judge(about({ schema: [drop] })).cause).toMatchObject({ id: "index", verdict: "likely", now: { sql: "CREATE INDEX CONCURRENTLY orders_a ON orders (a);" } });
  });
  it("is only possibly another index of the same table", () => {
    expect(verdicts(about({ schema: [{ ...drop, object: "orders_b" }] }))).toMatchObject({ index: "possible" });
  });
  it("with many dead rows", () => {
    expect(verdicts(about({ plan: { ...plan, oldIndexes: [], tables: [{ ...table, deadPct: 45 }] } }))).toEqual({ index: "ruled_out", "statistics orders": "possible" });
  });
  const causesOf = (...tables: Partial<typeof table>[]) =>
    judge(about({ plan: { ...plan, oldIndexes: [], tables: tables.map((t) => ({ ...table, ...t })) } })).causes.filter((c) => c.id.startsWith("statistics"));
  const LONG_AGO = new Date(START.getTime() - 60 * 24 * 3600_000);

  it("calls statistics old by the changes since, not by their age", () => {
    expect(causesOf({ live: 200_000, liveBefore: 200_000, changedRows: 0, analyzedAt: LONG_AGO })).toMatchObject([{ id: "statistics", verdict: "ruled_out" }]);
    expect(causesOf({ live: 200_000, liveBefore: 200_000, changedRows: 90_000 })).toMatchObject([{ title: "The statistics of orders are old", now: { sql: "ANALYZE orders;" } }]);
    // Saved before this was measured
    expect(causesOf({ changedRows: null, analyzedAt: LONG_AGO })).toMatchObject([{ verdict: "ruled_out" }]);
    expect(causesOf({ changedRows: null, analyzedAt: null })[0].evidence[0].text).toBe("orders: 1% dead rows, never analyzed.");
  });
  it("doesn't blame small tables, or those whose part of the plan is the same", () => {
    expect(causesOf({ live: 178, liveBefore: 100, deadPct: 40, changedRows: 900 })).toMatchObject([{ verdict: "ruled_out" }]);
    expect(causesOf({ deadPct: 45, planChanged: false })).toMatchObject([{ verdict: "ruled_out", evidence: [{ text: "orders: its part of the plan is the same as before." }] }]);
  });
  it("gives no SQL for a table that only grew", () => {
    const [cause] = causesOf({ live: 2000 });
    expect(cause).toMatchObject({ title: "orders grew", verdict: "possible" });
    expect(cause.now).toBeUndefined();
  });
  it("shows partitions of one table as one cause", () => {
    const months = ["01", "02", "03", "04", "05"].map((m) => ({ name: `gps_p${m}`, partitionOf: "gps", live: 50_000, liveBefore: 50_000, changedRows: 30_000 }));
    const causes = causesOf(...months);
    expect(causes).toHaveLength(1);
    expect(causes[0].title).toBe("The statistics of gps_p01 and 4 more partitions are old");
    expect(causes[0].now!.sql.split("\n")).toEqual(months.map((m) => `ANALYZE ${m.name};`));
    expect(causes[0].evidence.at(-1)!.text).toBe("2 more partitions look the same.");
  });
  it("has no clear cause when table and indexes are fine", () => {
    expect(judge(about({ plan: { ...plan, oldIndexes: [] } })).cause).toBeNull();
  });
});

describe("replication", () => {
  const slot = { active: false, type: "logical", retainedBytes: 3e9, inactiveSince: START };
  const about = (kind: "slot" | "replica", rest: Partial<Facts>) => facts([kind === "slot" ? "wal_retention_risk" : "replication_lag"], { kind, subject: "cdc", ...rest });
  const steady = series("wal", 10, 10, 60);
  const burst = series("wal", 10, 400, 58);

  it("a slot without a reader", () => {
    expect(judge(about("slot", { slot, series: [steady] }))).toMatchObject({ cause: { id: "reader", now: { sql: "-- Only if the reader is gone for good\nSELECT pg_drop_replication_slot('cdc');" } }, causes: [{}, { id: "writes", verdict: "ruled_out" }] });
  });
  it("a reader that is too slow, or a burst of writes", () => {
    expect(verdicts(about("slot", { slot: { ...slot, active: true }, series: [steady] }))).toEqual({ slow_reader: "likely", writes: "ruled_out" });
    expect(verdicts(about("slot", { slot: { ...slot, active: true }, series: [burst] }))).toEqual({ slow_reader: "possible", writes: "likely" });
  });
  it("a replica: applying, network, writes or not streaming", () => {
    const replica = { state: "streaming", byteLag: 1e8, timeLagSeconds: 90, writeLagMs: 100, replayLagMs: 90_000 };
    expect(verdicts(about("replica", { replica, series: [steady] }))).toEqual({ slow_replay: "likely", network: "ruled_out", writes: "ruled_out" });
    expect(verdicts(about("replica", { replica: { ...replica, writeLagMs: 80_000 }, series: [steady] }))).toEqual({ network: "likely", slow_replay: "ruled_out", writes: "ruled_out" });
    expect(verdicts(about("replica", { replica, series: [burst] }))).toMatchObject({ writes: "likely", slow_replay: "possible" });
    expect(verdicts(about("replica", { replica: { ...replica, writeLagMs: null }, series: [] }))).toEqual({ slow_replay: "unknown", network: "unknown", writes: "unknown" });
    expect(verdicts(about("replica", { replica: { ...replica, state: "catchup" }, series: [] }))).toMatchObject({ not_streaming: "likely" });
  });
});

describe("a database that can't be reached", () => {
  const because = (last_error: string) => judge(facts([], { kind: "unreachable", problems: { monitoring_failure: problem("monitoring_failure", { last_error }) } }));
  it.each([
    ["sorry, too many clients already", "full", "likely"],
    ['password authentication failed for user "x"', "password", "likely"],
    ["connect ECONNREFUSED 10.0.0.1:5432", "refused", "likely"],
    ["getaddrinfo ENOTFOUND db.example.com", "dns", "likely"],
    ["write CONNECT_TIMEOUT 10.0.0.1:5432", "network", "possible"],
  ])("%s", (error, id, verdict) => expect(because(error).cause).toMatchObject({ id, verdict }));
  it("with an unknown error has no clear cause", () => expect(because("something odd")).toMatchObject({ cause: null, causes: [] }));
});

it("times are in UTC in messages", () => {
  expect(inUtc("It began at {{2026-03-01T09:50:00.000Z}}.")).toBe("It began at 09:50 UTC.");
});
