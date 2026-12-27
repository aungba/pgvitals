import { describe, expect, it } from "vitest";
import type { Session } from "../src/app/lib/api";
import { blockingTrees, countBlocked, countStates, groupSessions, sessionsToLookAt, stateOf } from "../src/app/lib/sessions";

const session = (pid: number, more: Partial<Session> = {}): Session => ({
  pid, usename: "app", applicationName: "api", clientAddr: "10.0.0.1", state: "active", stateDurationSeconds: 1,
  queryText: "SELECT 1", queryStart: null, waitEventType: null, waitEvent: null, blockingPid: null, ...more,
});

describe("the state of a session", () => {
  it("tells blocking, waiting and open transactions apart", () => {
    const list = [
      session(1, { state: "idle in transaction" }), session(2, { blockingPid: 1 }), session(3, { waitEventType: "Lock" }),
      session(4, { state: "idle in transaction (aborted)" }), session(5), session(6, { state: "idle" }), session(7, { state: "disabled" }),
    ];
    const blocked = countBlocked(list);
    expect(list.map((s) => stateOf(s, blocked))).toEqual(["blocking", "waiting", "waiting", "open", "active", "idle", "unknown"]);
    // The ring counts the blocker as what it does itself
    expect(countStates(list)).toEqual([1, 2, 2, 1, 1]);
  });
});

describe("sessions to look at", () => {
  it("lists the cause first, and leaves out short and idle ones", () => {
    const list = [
      session(1, { stateDurationSeconds: 90 }), session(2, { stateDurationSeconds: 3 }),
      session(3, { state: "idle", stateDurationSeconds: 9000 }), session(4, { state: "idle in transaction", stateDurationSeconds: 45 }),
      session(11, { blockingPid: 10 }), session(12, { blockingPid: 11 }), session(13, { blockingPid: 11 }),
      session(10, { state: "idle in transaction" }),
    ];
    // 11 blocks more sessions than 10, but waits for 10 itself
    expect(sessionsToLookAt(list).map((s) => s.pid)).toEqual([10, 11, 12, 13, 4, 1]);
  });
});

describe("blocking trees", () => {
  it("puts each waiting session below the one it waits for, the biggest tree first", () => {
    const trees = blockingTrees([
      session(20), session(21, { blockingPid: 20 }),
      session(10, { state: "idle in transaction", stateDurationSeconds: 372 }),
      session(11, { blockingPid: 10 }), session(12, { blockingPid: 11, stateDurationSeconds: 5 }), session(13, { blockingPid: 11, stateDurationSeconds: 50 }),
    ]);
    expect(trees.map((t) => [t.pid, t.total])).toEqual([[10, 3], [20, 1]]);
    expect(trees[0]).toMatchObject({ service: "api", time: "6m 12s", state: "idle in transaction" });
    expect(trees[0].blocks![0].blocks!.map((b) => b.pid)).toEqual([13, 12]);
  });

  it("shows two sessions that block each other once", () => {
    const [tree, ...rest] = blockingTrees([session(1, { blockingPid: 2 }), session(2, { blockingPid: 1 })]);
    expect(rest).toEqual([]);
    expect(tree.total).toBe(1);
    expect(tree.blocks![0].blocks).toEqual([]);
  });

  it("shows a blocker of another database, which isn't in the list", () => {
    expect(blockingTrees([session(1, { blockingPid: 99 })])[0]).toMatchObject({ pid: 99, service: "Not in this database", total: 1 });
  });

  it("is empty when nothing waits", () => {
    expect(blockingTrees([session(1), session(2)])).toEqual([]);
  });
});

describe("who holds the connections", () => {
  it("groups by service, user or address, and adds up the smallest", () => {
    const list = [
      session(1), session(2), session(3, { applicationName: "", usename: "bob", clientAddr: "" }),
      session(4, { applicationName: "c" }), session(5, { applicationName: "d" }),
    ];
    expect(groupSessions(list, "service", 3).map((g) => g.label)).toEqual(["api", "(no name)", "2 others"]);
    expect(groupSessions(list, "service", 3)[2].parts).toEqual([2, 0, 0, 0, 0]);
    expect(groupSessions(list, "user").map((g) => g.label)).toEqual(["app", "bob"]);
    expect(groupSessions(list, "client").map((g) => g.label)).toEqual(["10.0.0.1", "(local)"]);
  });
});
