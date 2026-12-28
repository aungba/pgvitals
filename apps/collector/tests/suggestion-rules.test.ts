import { describe, expect, it } from "vitest";
import type { WindowQuery } from "../src/collector/query-windows.js";
import { indexFor, keyColumns, pickSuggestions, suggestionsFor, type TableFacts } from "../src/collector/suggestion-rules.js";

const HOURS = 60;
const orders: TableFacts = {
  schema: "public", table: "orders", rows: 1e6, columns: ["id", "customer_id", "status", "created_at", "Total"],
  indexes: ["CREATE UNIQUE INDEX orders_pkey ON public.orders USING btree (id)", "CREATE INDEX orders_status ON public.orders USING btree (status)"],
};
const LOOKUP = "SELECT total FROM orders WHERE customer_id = $1 AND status = $2";
/** Per hour. 1,000 pages and one row per call unless told otherwise. */
const query = (values: Partial<WindowQuery> = {}): WindowQuery => {
  const calls = values.calls ?? 100;
  return {
    queryid: 1, queryText: LOOKUP, calls, timeMs: calls * 10, meanTimeMs: 10, pctOfTotalTime: 5, rows: calls,
    blksHit: calls * 1000, blksRead: 0, tempBlksWritten: 0, change: null, ...values,
  };
};
const types = (values: Partial<WindowQuery>, tables = [orders]) => suggestionsFor(query(values), HOURS, tables).map((s) => s.suggestionType);
const ddl = (sql: string, table: Partial<TableFacts> = {}) => indexFor(sql, [{ ...orders, ...table }])?.ddl ?? null;

describe("an index", () => {
  it("is suggested when a call reads much more than it returns", () => {
    const [s] = suggestionsFor(query(), HOURS, [orders]);
    expect(s).toMatchObject({
      suggestionType: "missing_index", severity: "info", title: "Reads 7.8 MB of orders to find one row",
      metadata: { recommendedIndexDdl: "CREATE INDEX CONCURRENTLY ON public.orders (customer_id, status);" },
    });
    expect(s.description).toContain("No index has customer_id and status together, only some with a part of them.");
    expect(s.description).toContain("Test it first");
  });

  it("isn't, when the numbers don't speak for it", () => {
    expect(types({ blksHit: 100 * 50 })).toEqual([]);
    expect(types({ rows: 100 * 500 })).toEqual([]);
    expect(types({ pctOfTotalTime: 0.9 })).toEqual([]);
    expect(types({ calls: 4 })).toEqual([]);
    expect(types({ queryText: "SELECT count(*) FROM orders WHERE customer_id = $1" })).toEqual([]);
    expect(types({}, [])).toEqual([]);
  });

  it("isn't, when one exists, the table is small, or a column is unknown", () => {
    const index = (keys: string, end = "") => ({ indexes: [`CREATE INDEX i ON public.orders USING btree (${keys})${end}`] });
    expect(ddl(LOOKUP, index("status, customer_id DESC, id"))).toBeNull();
    expect(ddl(LOOKUP, index("customer_id, status", " WHERE (id > 5)"))).toBeNull();
    expect(ddl(LOOKUP, index("customer_id"))).not.toBeNull();
    expect(ddl(LOOKUP, index("lower(status), customer_id"))).not.toBeNull();
    expect(ddl(LOOKUP, { rows: 9999 })).toBeNull();
    expect(ddl(LOOKUP, { columns: ["customer_id"] })).toBeNull();
    expect(ddl("SELECT * FROM orders WHERE id = $1 AND status = $2")).toBeNull();
  });

  it("isn't, for SQL that is hard to read", () => {
    for (const sql of [
      "SELECT * FROM orders WHERE customer_id = $1 OR status = $2",
      "SELECT * FROM orders o JOIN users u ON u.id = o.customer_id WHERE o.customer_id = $1",
      "SELECT * FROM orders, users WHERE customer_id = $1",
      "SELECT * FROM orders WHERE customer_id = (SELECT id FROM users)",
      "WITH x AS (SELECT 1) SELECT * FROM orders WHERE customer_id = $1",
      `${LOOKUP}${" ".repeat(2000)}`,
      "SELECT * FROM orders WHERE created_at > $1",
      "INSERT INTO orders (customer_id) VALUES ($1)",
    ]) expect(ddl(sql), sql).toBeNull();
  });

  it("names the schema, quotes what needs it, and has at most one range", () => {
    expect(ddl(`SELECT id FROM sales.orders WHERE "Total" = $1 AND created_at > $2 AND customer_id < $3`, { schema: "sales" }))
      .toBe('CREATE INDEX CONCURRENTLY ON sales.orders ("Total", created_at);');
    expect(ddl("SELECT id FROM other.orders WHERE customer_id = $1")).toBeNull();
    expect(indexFor("SELECT id FROM orders WHERE customer_id = $1", [orders, { ...orders, schema: "old" }])).toBeNull();
    expect(ddl("UPDATE orders SET status = $1 WHERE customer_id = $2")).toBe("CREATE INDEX CONCURRENTLY ON public.orders (customer_id);");
  });
});

it("reads the columns of an index", () => {
  expect(keyColumns('CREATE INDEX i ON public.t USING btree (a, "B, c" DESC NULLS LAST, d) INCLUDE (e) WHERE (f IS NULL)')).toEqual(["a", "B, c", "d"]);
  expect(keyColumns("CREATE INDEX i ON public.t USING btree (a, lower((b)::text), c)")).toEqual(["a"]);
  expect(keyColumns("CREATE INDEX i ON public.t USING gin (a)")).toEqual([]);
});

describe("other suggestions", () => {
  const small = { blksHit: 0 };

  it("many fast calls count only when they add up", () => {
    const many = { ...small, calls: 90_000, meanTimeMs: 0.1 };
    const [s] = suggestionsFor(query(many), HOURS, []);
    expect(s).toMatchObject({ suggestionType: "n_plus_one", severity: "info", title: "Runs 25 times a second, for one row or none each time" });
    expect(types({ ...many, pctOfTotalTime: 2 })).toEqual([]);
    expect(types({ ...many, calls: 60_000 })).toEqual([]);
    expect(types({ ...many, rows: 90_000 * 5 })).toEqual([]);
    expect(types({ ...many, queryText: "-- note\nINSERT INTO logs VALUES ($1)" })).toEqual(["unbatched_insert"]);
    expect(types({ ...many, queryText: "UPDATE logs SET a = $1" })).toEqual(["unbatched_update"]);
    expect(types({ ...many, queryText: "DELETE FROM logs WHERE a = $1" })).toEqual(["unbatched_delete"]);
    expect(types({ ...many, queryText: "COMMIT" })).toEqual([]);
  });

  it("temporary files and disk reads need a size that matters", () => {
    expect(types({ ...small, tempBlksWritten: 100 * 127 })).toEqual([]);
    const [spill] = suggestionsFor(query({ ...small, tempBlksWritten: 100 * 305 }), HOURS, []);
    expect(spill.title).toBe("Writes 2.4 MB of temporary files per call");
    expect(types({ blksHit: 9_000, blksRead: 9_999 }, [])).toEqual([]);
    expect(types({ blksHit: 9_000, blksRead: 11_000 }, [])).toEqual(["cache_miss"]);
  });

  it("slower needs a period to compare with", () => {
    const change = { status: "slower" as const, previousMeanTimeMs: 4, previousCallsPerMin: 1, meanTimePct: 150, extraMsPerMin: 9, comparedWith: "period" as const };
    expect(suggestionsFor(query({ ...small, change }), HOURS, [])[0]).toMatchObject({ suggestionType: "regression", severity: "warning" });
    expect(types({ ...small, change: { ...change, comparedWith: "history" } })).toEqual([]);
  });

  it("only a heavy query is a warning, and nothing is critical or promises a saving", () => {
    const all = [5, 60].flatMap((pctOfTotalTime) => suggestionsFor(query({ pctOfTotalTime, tempBlksWritten: 90_000 * 200, calls: 90_000, meanTimeMs: 1 }), HOURS, [orders]));
    expect(all.length).toBeGreaterThanOrEqual(6);
    expect(all.map((s) => s.severity)).toEqual(all.map((s) => ((s.metadata.pctOfTotalTime as number) >= 10 ? "warning" : "info")));
    for (const s of all) expect(`${s.title} ${s.description}`).not.toMatch(/sav(e|ing)|reduc/i);
  });
});

describe("picking", () => {
  const of = (queryid: number, queryText = LOOKUP, more: Partial<WindowQuery> = {}) => suggestionsFor(query({ queryid, queryText, ...more }), HOURS, [orders]);

  it("shows one for each query, and the next one when it is dismissed", () => {
    const both = of(1, LOOKUP, { tempBlksWritten: 1e6 });
    expect(both.map((s) => s.suggestionType)).toEqual(["missing_index", "temp_spill"]);
    expect(pickSuggestions([both], () => false)).toEqual([both[0]]);
    expect(pickSuggestions([both], (s) => s === both[0])).toEqual([both[1]]);
  });

  it("shows an index once, when it serves several queries", () => {
    const shorter = of(2, "SELECT total FROM orders WHERE customer_id = $1");
    expect(pickSuggestions([of(1), shorter], () => false).map((s) => s.queryid)).toEqual([1]);
    expect(pickSuggestions([shorter, of(1)], () => false).map((s) => s.queryid)).toEqual([2]);
  });

  it("shows ten at most", () => {
    expect(pickSuggestions(Array.from({ length: 20 }, (_, i) => of(i, LOOKUP, { tempBlksWritten: 1e6, blksHit: 0 })), () => false)).toHaveLength(10);
  });
});
