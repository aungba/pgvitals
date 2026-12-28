import { describe, expect, it } from "vitest";
import type { Problem, Session } from "../src/app/lib/api";
import { describeProblems } from "../src/app/lib/problems";

const problem = (type: string, details: Record<string, unknown> = {}, more: Partial<Problem> = {}): Problem => ({
  id: `${type}-${JSON.stringify(details)}`, type, severity: "warning", title: null, description: null, details, since: null, ...more,
});
const session = (pid: number, more: Partial<Session> = {}): Session => ({
  pid, usename: "app", applicationName: "api", clientAddr: "10.0.0.1", state: "active", stateDurationSeconds: 5,
  queryText: "SELECT 1", queryStart: null, waitEventType: null, waitEvent: null, blockingPid: null, ...more,
});
const chain = (blocked: number, blocking: number, seconds = 10) =>
  problem("blocking_chain", { blocked_pid: blocked, blocking_pid: blocking, duration_seconds: seconds });

describe("blocked sessions", () => {
  it("become one problem that names the session everyone waits for, even through others", () => {
    const sessions = [
      session(100, { state: "idle in transaction", applicationName: "billing", queryText: "UPDATE orders SET paid = true" }),
      session(101, { blockingPid: 100 }), session(102, { blockingPid: 101 }), session(103, { blockingPid: 101 }),
    ];
    const views = describeProblems([chain(101, 100, 372), chain(102, 101), chain(103, 101)], sessions);
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({
      key: "locks",
      title: "Session 100 is blocking 3 others",
      fix: { sql: "SELECT pg_terminate_backend(100);" },
    });
    expect(views[0].steps.map((s) => s.value)).toEqual(["3 sessions waiting", "billing", "Its transaction was left open"]);
    expect(views[0].steps[0].note).toBe("The longest for 6m 12s");
  });

  it("are described without the list of sessions", () => {
    const [view] = describeProblems([
      problem("lock_queue_storm", { root_pid: 7, blocked_count: 12, is_ddl: true, root_query: "ALTER TABLE orders ADD x int" }),
    ]);
    expect(view.title).toBe("Session 7 is blocking 12 others");
    expect(view.steps.at(-1)).toMatchObject({ value: "It is changing a table", note: "ALTER TABLE orders ADD x int" });
  });

  it("don't loop forever when two wait for each other", () => {
    const [view] = describeProblems([chain(1, 2), chain(2, 1)], [session(1, { blockingPid: 2 }), session(2, { blockingPid: 1 })]);
    expect(view.title).toMatch(/^Session [12] is blocking 1 other$/);
  });
});

describe("open transactions", () => {
  const open = (pid: number, app: string, seconds: number) =>
    problem("idle_in_transaction", { pid, application_name: app, duration_seconds: seconds, query_text: "SELECT 1" });

  it("become one problem, which ends the longest first", () => {
    const [view, ...rest] = describeProblems([open(1, "worker", 60), open(2, "worker", 7200), open(3, "api", 90)]);
    expect(rest).toEqual([]);
    expect(view.title).toBe("worker leaves transactions open");
    expect(view.steps[0]).toMatchObject({ value: "3 sessions idle in a transaction", note: "The longest for 2h" });
    expect(view.fix!.sql).toContain("ARRAY[2, 3, 1]");
  });

  it("names a single session", () => {
    const [view] = describeProblems([open(5, "worker", 60)]);
    expect(view).toMatchObject({ title: "worker left a transaction open", fix: { sql: "SELECT pg_terminate_backend(5);" } });
  });
});

describe("connections", () => {
  it("name the service that holds the most and what they do", () => {
    const sessions = [session(1, { state: "idle" }), session(2, { state: "idle" }), session(3, { applicationName: "web" })];
    const [view] = describeProblems([problem("connection_exhaustion", { percent: 90, connection_count: 90, max_connections: 100 })], sessions);
    expect(view.title).toBe("90% of your connections are in use");
    expect(view.steps.map((s) => s.value)).toEqual(["90 of 100 taken", "api has 2", "2 do nothing"]);
    expect(view.fix!.sql).toContain("application_name = 'api'");
  });

  it("doesn't invent numbers when PG Vitals itself was refused", () => {
    const [view] = describeProblems([problem("connection_exhaustion", {})]);
    expect(view.title).toBe("The server has no free connections");
    expect(view.fix).toBeUndefined();
  });

  it("escapes a service name in the SQL to copy", () => {
    const [view] = describeProblems([problem("connection_hog", { application_name: "o'brien'; DROP TABLE x; --", connection_count: 5, max_connections: 10, percent: 50 })]);
    expect(view.fix!.sql).toContain("application_name = 'o''brien''; DROP TABLE x; --'");
  });
});

describe("every kind of problem", () => {
  const kinds: [string, Record<string, unknown>, string][] = [
    ["connection_spike", { increase_percent: 80, previous_count: 20, current_count: 36 }, "Connections jumped by 80%"],
    ["cpu_pressure", { average_on_cpu: 12, cpu_cores: 4, percent: 300, top_queries: "8x api: SELECT *\nFROM orders" }, "More queries are running than your CPU can handle"],
    ["micro_query_lock_storm", { concurrent_sessions: 30, lock_waiting_sessions: 20, applications: "api", query_snippet: "UPDATE x" }, "30 sessions write to the same rows"],
    ["replication_lag", { replica_name: "replica-1", time_lag_seconds: 95, byte_lag: 2048 }, "replica-1 is behind"],
    ["replication_lag", { replica_name: "replica-1", replication_state: "catchup", byte_lag: 2048 }, "replica-1 stopped copying"],
    ["wal_retention_risk", { slot_name: "s1", retained_bytes: 5 * 1024 ** 3, active: true }, "s1 holds 5.0 GB of WAL"],
    ["replication_slot_stalled", { slot_name: "s1", retained_bytes: 1024, active: false }, "Nothing reads from s1"],
    ["plan_regression", { queryid: 9, old_cost: 10, new_cost: 900 }, "A query got a worse plan"],
    ["pool_exhaustion", { pool_name: "orders", cl_waiting: 1, sv_active: 20, sv_idle: 0 }, "The pool orders is full"],
    ["monitoring_failure", { consecutive_failures: 3, last_error: "timeout" }, "PG Vitals can't reach this database"],
  ];
  it("doesn't call it another plan when only its cost went up", () => {
    const why = (details: object) => describeProblems([problem("plan_regression", { queryid: 9, ...details })])[0].steps[2].value;
    expect(why({ old_plan_shape: "a", new_plan_shape: "b" })).toBe("PostgreSQL chose another plan");
    expect(why({ old_plan_shape: "a", new_plan_shape: "a" })).toBe("The same plan costs more now");
    expect(why({ old_plan_shape: "a", new_plan_shape: "b", same_plan: true })).toBe("The same plan costs more now");
  });

  it.each(kinds)("%s", (type, details, title) => {
    const [view] = describeProblems([problem(type, details)]);
    expect(view.title).toBe(title);
    expect(view.steps.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(view)).not.toMatch(/undefined|NaN|\[object/);
  });

  it.each(kinds)("%s without its measurements still reads as text", (type) => {
    const [view] = describeProblems([problem(type)]);
    expect(JSON.stringify(view)).not.toMatch(/undefined|NaN|\[object/);
  });

  it("only offers to drop a slot nobody reads", () => {
    const fixOf = (active: boolean) => describeProblems([problem("wal_retention_risk", { slot_name: "s1", active })])[0].fix;
    expect(fixOf(true)).toBeUndefined();
    expect(fixOf(false)!.sql).toBe("SELECT pg_drop_replication_slot('s1');");
  });

  it("shows an unknown kind with its own words", () => {
    const [own] = describeProblems([problem("new_rule", {}, { title: "Something new", description: "Details." })]);
    expect(own).toMatchObject({ title: "Something new", text: "Details.", steps: [] });
    expect(describeProblems([problem("new_rule")])[0].title).toBe("New rule");
  });
});

describe("the list", () => {
  it("puts critical ones first, then causes before what they lead to", () => {
    const views = describeProblems([
      problem("idle_in_transaction", { pid: 1 }), chain(2, 1),
      problem("pool_exhaustion", { pool_name: "a" }, { severity: "critical" }),
    ]);
    expect(views.map((v) => v.key)).toEqual(["pool_exhaustion a", "locks", "idle_in_transaction"]);
  });

  it("keeps two replicas apart, and takes the oldest alert of a group", () => {
    expect(describeProblems([problem("replication_lag", { replica_name: "a" }), problem("replication_lag", { replica_name: "b" })])).toHaveLength(2);
    const [view] = describeProblems([
      { ...chain(2, 1), since: "2026-01-01T02:00:00Z" }, { ...chain(3, 1), since: "2026-01-01T01:00:00Z", severity: "critical" }, chain(4, 1),
    ]);
    expect(view).toMatchObject({ since: "2026-01-01T01:00:00Z", severity: "critical" });
  });
});
