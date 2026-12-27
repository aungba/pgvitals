import { describe, expect, it } from "vitest";
import { poolerAddressError } from "../src/collector/pooler-collector.js";
import { estimateBloat, walPosition } from "../src/collector/vacuum-health-collector.js";
import { dayTotals } from "../src/routes/health.js";

describe("bloat estimate", () => {
  it("counts row headers and pointers as needed", () => {
    // 1000 rows of 8 bytes need 4 + 32 bytes each
    expect(estimateBloat({ tableSize: 36_000, live: 1000, rowWidth: 8 })).toEqual({ bytes: 0, percent: 0 });
    expect(estimateBloat({ tableSize: 72_000, live: 1000, rowWidth: 8 })).toEqual({ bytes: 36_000, percent: 50 });
  });
  it("says nothing without statistics or rows", () => {
    expect(estimateBloat({ tableSize: 72_000, live: 1000, rowWidth: null }).bytes).toBeNull();
    expect(estimateBloat({ tableSize: 72_000, live: 0, rowWidth: 8 }).bytes).toBeNull();
  });
});

it("reads WAL positions as bytes", () => {
  expect(walPosition("0/10")).toBe(16);
  expect(walPosition("2/1") - walPosition("1/FFFFFFFF")).toBe(2);
});

it("counts what was added in a day, also after a reset", () => {
  const row = (deadlocksCount: number | null, xactCommit: number | null = null) => ({ deadlocksCount, xactCommit }) as never;
  const rows = [row(100), row(103), row(null), row(1, 5), row(2)].map((r) => ({
    xactRollback: null, conflictsCount: null, tempFileBytes: null, checkpointsRequested: null, checkpointsTimed: null,
    checkpointWriteTime: null, checkpointSyncTime: null, archivedWalCount: null, failedWalCount: null, ...(r as object),
  })) as never;
  expect(dayTotals(rows)).toMatchObject({ deadlocks: 3 + 1 + 1, commits: null, failedWal: null });
});

it.each([
  ["postgresql://u:p@host:6432/pgbouncer", true],
  ["postgres://u:p@host/pgbouncer?sslmode=require", true],
  ["postgresql://u:pa/ss@host:6432/pgbouncer", true],
  ["postgresql://u:p@host:6432/shop", false],
  ["postgresql://u:p@pgbouncer", false],
  ["http://host/pgbouncer", false],
  ["", false],
  [42, false],
])("PgBouncer address %s", (address, ok) => {
  expect(poolerAddressError(address) === null).toBe(ok);
});
