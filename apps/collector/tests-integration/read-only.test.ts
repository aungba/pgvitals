import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { simulateIndex } from "../src/collector/hypopg-simulator.js";
import { globalClientPool } from "../src/lib/client-pool.js";
import { executeRobustExplain } from "../src/lib/explain-executor.js";
import { safeQuery } from "../src/lib/safe-query.js";
import { log } from "./helpers.js";

const target = postgres(TARGET_DB_URL, { max: 1, onnotice: () => {} });
const rowCount = async () => Number((await target`SELECT count(*) FROM ro_test`)[0].count);

beforeAll(async () => {
  // HypoPG isn't in the test image, so stand-ins let the simulator run
  await target.unsafe(`
    DROP TABLE IF EXISTS ro_test;
    CREATE TABLE ro_test (id int PRIMARY KEY);
    CREATE OR REPLACE FUNCTION hypopg_create_index(ddl text) RETURNS TABLE (indexrelid oid, indexname text)
      LANGUAGE sql AS $$ SELECT 1::oid, ddl $$;
    CREATE OR REPLACE FUNCTION hypopg_reset() RETURNS void LANGUAGE sql AS $$ SELECT $$;
  `);
});

beforeEach(async () => {
  await target`TRUNCATE ro_test`;
  await target`INSERT INTO ro_test SELECT generate_series(1, 3)`;
});

afterAll(async () => {
  await target.unsafe(
    "DROP TABLE ro_test; DROP FUNCTION hypopg_create_index(text); DROP FUNCTION hypopg_reset()"
  );
  await target.end();
  await globalClientPool.closeAll();
});

const ATTACKS = [
  ["an appended statement", "SELECT 1; DELETE FROM ro_test"],
  ["leaving the transaction first", "SELECT 1; COMMIT; DELETE FROM ro_test"],
  ["a data-changing WITH", "WITH d AS (DELETE FROM ro_test RETURNING 1) SELECT * FROM d"],
];

describe("safeQuery", () => {
  it.each(ATTACKS)("blocks %s", async (_name, sql) => {
    await expect(safeQuery(TARGET_DB_URL, sql)).rejects.toThrow();
    expect(await rowCount()).toBe(3);
  });

  it.each(ATTACKS)("blocks %s on a one-off connection", async (_name, sql) => {
    await expect(safeQuery(TARGET_DB_URL, sql, { usePool: false })).rejects.toThrow();
    expect(await rowCount()).toBe(3);
  });

  it("can't be switched to read-write for a later query", async () => {
    await safeQuery(
      TARGET_DB_URL,
      "SELECT set_config('default_transaction_read_only', 'off', false)"
    ).catch(() => {});
    await expect(
      safeQuery(TARGET_DB_URL, "WITH d AS (DELETE FROM ro_test RETURNING 1) SELECT * FROM d")
    ).rejects.toThrow(/read-only transaction/);
    expect(await rowCount()).toBe(3);
  });

  it("still runs normal queries", async () => {
    expect(await safeQuery(TARGET_DB_URL, "SELECT id FROM ro_test ORDER BY id")).toHaveLength(3);
    expect(await safeQuery(TARGET_DB_URL, "SHOW max_connections")).toEqual([{ max_connections: "37" }]);
  });

  it("still terminates sessions", async () => {
    const victim = postgres(TARGET_DB_URL, { max: 1 });
    const [{ pid }] = await victim`SELECT pg_backend_pid() AS pid`;
    expect(await safeQuery(TARGET_DB_URL, `SELECT pg_terminate_backend(${pid}) AS terminated`)).toEqual([
      { terminated: true },
    ]);
    await victim.end();
  });
});

describe("EXPLAIN", () => {
  it.each([
    ["an appended statement", "SELECT 1; DELETE FROM ro_test"],
    ["an appended statement after EXPLAIN of a write", "DELETE FROM ro_test; DELETE FROM ro_test"],
  ])("blocks %s", async (_name, sql) => {
    await expect(executeRobustExplain(TARGET_DB_URL, sql, { log })).rejects.toThrow();
    expect(await rowCount()).toBe(3);
  });

  it("blocks a statement hidden in a parameter value", async () => {
    await expect(
      executeRobustExplain(TARGET_DB_URL, "SELECT * FROM ro_test WHERE id = $1", {
        log,
        customParameters: { $1: "1; DELETE FROM ro_test" },
      })
    ).rejects.toThrow();
    expect(await rowCount()).toBe(3);
  });

  it("still explains an UPDATE without running it", async () => {
    const result = await executeRobustExplain(TARGET_DB_URL, "UPDATE ro_test SET id = id + 10", { log });
    expect(result.planJson).toBeTruthy();
    expect(await target`SELECT max(id) FROM ro_test`).toEqual([{ max: 3 }]);
  });
});

describe("index simulator", () => {
  const DDL = "CREATE INDEX ON ro_test (id)";

  it("blocks a statement appended to the test query", async () => {
    await expect(simulateIndex(TARGET_DB_URL, DDL, "SELECT 1; DELETE FROM ro_test", log)).rejects.toThrow();
    expect(await rowCount()).toBe(3);
  });

  it("treats the index definition as a value", async () => {
    const ddl = `${DDL}'); DELETE FROM ro_test; --`;
    await simulateIndex(TARGET_DB_URL, ddl, "SELECT * FROM ro_test", log).catch(() => {});
    expect(await rowCount()).toBe(3);
  });

  it("still runs a simulation", async () => {
    const result = await simulateIndex(TARGET_DB_URL, DDL, "SELECT * FROM ro_test", log);
    expect(result?.tableName).toBe("ro_test");
  });
});

describe("the index test", () => {
  it("measures how much cheaper a stored query gets", async () => {
    // Stand-ins that create a real index, so the second plan can use it
    await target.unsafe(`
      CREATE TABLE sim_test AS SELECT i AS id, i % 5000 AS customer_id FROM generate_series(1, 50000) i;
      ANALYZE sim_test;
      CREATE OR REPLACE FUNCTION hypopg_create_index(ddl text) RETURNS TABLE (indexrelid oid, indexname text)
        LANGUAGE plpgsql AS $$ BEGIN EXECUTE ddl; RETURN QUERY SELECT 1::oid, ddl; END $$`);
    try {
      const result = await simulateIndex(
        TARGET_DB_URL,
        'CREATE INDEX CONCURRENTLY sim_idx ON "sim_test" (customer_id);',
        "SELECT * FROM sim_test WHERE customer_id = $1 LIMIT $2",
        log
      );
      expect(result!.costBefore).toBeGreaterThan(100);
      expect(result!.costAfter).toBeLessThan(result!.costBefore / 2);
      expect(result!.costReductionPct).toBeGreaterThan(50);
    } finally {
      await target`DROP TABLE sim_test`;
    }
  });
});
