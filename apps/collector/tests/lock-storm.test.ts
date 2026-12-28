import { describe, expect, it } from "vitest";
import type { SessionRow } from "../src/collector/connection-collector.js";
import { checkMicroQueryLockStorm, isManyMore } from "../src/collector/rules-engine.js";

const session = (pid: number, waits: string | null, query_text = "UPDATE inventory SET stock = stock - $1 WHERE item_id = $2") =>
  ({ pid, application_name: "order_worker", state: "active", query_text, wait_event_type: waits, wait_event: null }) as SessionRow;
const sessions = (waiting: number, running: number) => [
  ...Array.from({ length: waiting }, (_, i) => session(i, "Lock")),
  ...Array.from({ length: running }, (_, i) => session(100 + i, i % 2 ? "LWLock" : null)),
];

describe("many writes to the same rows", () => {
  it("count only when sessions wait for a lock, however many run the same statement", () => {
    expect(checkMicroQueryLockStorm(sessions(0, 40))).toEqual([]);
    expect(checkMicroQueryLockStorm(sessions(2, 40))).toEqual([]);
    expect(checkMicroQueryLockStorm(sessions(3, 1))).toMatchObject([
      { severity: "warning", metadata: { concurrent_sessions: 4, lock_waiting_sessions: 3, applications: "order_worker" } },
    ]);
  });

  it("are critical from 10 that wait", () => {
    expect(checkMicroQueryLockStorm(sessions(9, 9))[0].severity).toBe("warning");
    expect(checkMicroQueryLockStorm(sessions(10, 0))[0].severity).toBe("critical");
  });

  it("must be the same statement, and one that writes", () => {
    expect(checkMicroQueryLockStorm([1, 2, 3].map((n) => session(n, "Lock", `UPDATE t${n} SET a = $1`)))).toEqual([]);
    expect(checkMicroQueryLockStorm([1, 2, 3].map((n) => session(n, "Lock", "SELECT 1")))).toEqual([]);
  });
});

it("a jump in connections has to matter for the server", () => {
  expect([isManyMore(9, 100), isManyMore(10, 100)]).toEqual([false, true]);
  // 2% of a high limit
  expect([isManyMore(7, 3421), isManyMore(68, 3421), isManyMore(69, 3421)]).toEqual([false, false, true]);
});
