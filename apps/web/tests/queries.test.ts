import { describe, expect, it } from "vitest";
import type { QueryStat, QuerySuggestion } from "../src/app/lib/api";
import { detailsOf, distinctions, formatSql, hasTrend, isSlower, mostSlower, parseFilter, selectQueries, shortSql, sqlParts, tableOf } from "../src/app/lib/queries";

const query = (queryid: number, queryText: string, more: Partial<QueryStat> = {}): QueryStat => ({
  id: String(queryid), monitoredDbId: "db", capturedAt: "", queryid, queryText, calls: 10, totalTimeMs: 100, meanTimeMs: 10, maxTimeMs: null,
  minTimeMs: null, rowsReturned: 10, rowsPerCall: 1, sharedBlksHit: 1, sharedBlksRead: 0, tempBlksWritten: 0, pctOfTotalTime: 1, meanTimeTrend: null, ...more,
});
const change = (status: "slower" | "more_calls" | "new" | null, extraMsPerMin: number, meanTimePct: number | null = 0) =>
  ({ status, extraMsPerMin, meanTimePct, previousMeanTimeMs: 1, previousCallsPerMin: 1, comparedWith: "period" as const });

describe("SQL", () => {
  it("puts each clause on its own line, but not the text in quotes", () => {
    expect(formatSql("select a from t left join u on t.id = u.id where x = 'from where' group by a order by a limit 5")).toBe(
      "SELECT a\nFROM t\nLEFT JOIN u on t.id = u.id\nWHERE x = 'from where'\nGROUP BY a\nORDER BY a\nLIMIT 5"
    );
    expect(formatSql('SELECT "limit" FROM t')).toBe('SELECT "limit"\nFROM t');
    expect(formatSql("COMMIT")).toBe("COMMIT");
  });

  it("finds the table", () => {
    expect(["SELECT 1", 'SELECT * FROM public."Orders" o', "UPDATE users SET a = 1", "INSERT INTO logs VALUES (1)"].map(tableOf)).toEqual([null, "Orders", "users", "logs"]);
  });
});

describe("a statement in one line", () => {
  it("leaves out the columns and values of an INSERT, but not what follows", () => {
    expect(shortSql("INSERT INTO logs (a,\n  b) VALUES ($1, now()), ($3, $4)")).toBe("INSERT INTO logs (…) VALUES (…)");
    expect(shortSql("INSERT INTO logs(a) VALUES($1) ON CONFLICT (a) DO NOTHING")).toBe("INSERT INTO logs(…) VALUES(…) ON CONFLICT (a) DO NOTHING");
    expect(shortSql("insert into logs values ($1) returning id")).toBe("insert into logs values (…) returning id");
    // PG Vitals saves the first 2,000 characters
    expect(shortSql("INSERT INTO logs (a, b) VALUES ($1, $2), ($3")).toBe("INSERT INTO logs (…) VALUES (…)");
    expect(shortSql("INSERT INTO logs (a) SELECT f(a) FROM old")).toBe("INSERT INTO logs (…) SELECT f(a) FROM old");
    expect(shortSql("SELECT (a)\n FROM t")).toBe("SELECT (a) FROM t");
  });

  it("splits off keywords, and loses no text", () => {
    const sql = `SELECT "from", 'x or y' FROM orders`;
    expect(sqlParts(sql).filter((p) => p.keyword).map((p) => p.text)).toEqual(["SELECT", "FROM"]);
    expect(sqlParts(sql).map((p) => p.text).join("")).toBe(sql);
  });

  it("says what tells similar ones apart", () => {
    const insert = "INSERT INTO logs (a) VALUES ($1), ($2)";
    const long = `SELECT ${"a, ".repeat(20)}`;
    const notes = distinctions([
      query(-1111111111, insert, { calls: 2, rowsReturned: 200 }),
      query(2222222222, insert, { calls: 2, rowsReturned: 1000 }),
      query(3333333333, `${long} b`), query(-4444444444, `${long} c`),
      query(5555555555, "SELECT 1"), query(6666666666, "INSERT INTO logs (a) VALUES ($1)"),
    ]);
    expect([...notes.values()]).toEqual(["100 rows per call", "500 rows per call", "#333333", "#444444", "", ""]);
  });

  it("draws a trend from six points", () => {
    expect(hasTrend(query(1, "", { trend: [null, 1, 2, 3, 4, 5] }))).toBe(false);
    expect(hasTrend(query(1, "", { trend: [null, 1, 2, 3, 4, 5, 6] }))).toBe(true);
    expect(hasTrend(query(1, ""))).toBe(false);
  });
});

describe("the list of queries", () => {
  const list = [
    query(1, "SELECT * FROM orders", { pctOfTotalTime: 40, change: change("slower", 500, 300) }),
    query(2, "UPDATE orders SET a = 1", { pctOfTotalTime: 5, meanTimeMs: 150, change: change(null, -20, -10) }),
    query(3, "WITH x AS (SELECT 1) SELECT * FROM x", { calls: 0, change: null }),
    query(4, "DELETE FROM logs", { pctOfTotalTime: 8, change: change("slower", 900, 50) }),
  ];
  const ids = (options: Partial<Parameters<typeof selectQueries>[1]>) =>
    selectQueries(list, { search: "", filter: "all", sort: "share", descending: true, ...options }).map((q) => q.queryid);

  it("filters", () => {
    expect(ids({})).toEqual([1, 4, 2, 3]);
    expect(ids({ filter: "select" })).toEqual([1, 3]);
    expect(ids({ filter: "writes" })).toEqual([4, 2]);
    expect(ids({ filter: "slow" })).toEqual([2]);
    expect(ids({ filter: "heavy" })).toEqual([1]);
    expect(ids({ filter: "slower" })).toEqual([1, 4]);
    expect(ids({ search: " ORDERS " })).toEqual([1, 2]);
    expect(ids({ search: "4" })).toEqual([4]);
    expect(ids({ search: "#4" })).toEqual([4]);
  });

  it("sorts, with those that have no value last", () => {
    expect(ids({ sort: "added" })).toEqual([4, 1, 2, 3]);
    expect(ids({ sort: "added", descending: false })).toEqual([2, 1, 4, 3]);
    expect(ids({ sort: "change" })).toEqual([1, 4, 2, 3]);
    expect(ids({ sort: "rowsPerCall" }).at(-1)).toBe(3);
    expect(ids({ sort: "statement", descending: false })).toEqual([4, 1, 2, 3]);
  });

  it("names those that added the most time", () => {
    expect(mostSlower(list).map((q) => q.queryid)).toEqual([4, 1]);
    expect(mostSlower(list, 1)).toHaveLength(1);
    expect(mostSlower([query(5, "SELECT 1", { pctOfTotalTime: 0.2, change: change("slower", 5000) })])).toEqual([]);
  });

  it("uses the trend of 7 days only when there is no period", () => {
    expect(isSlower(query(1, "", { meanTimeTrend: 50 }))).toBe(true);
    expect(isSlower(query(1, "", { meanTimeTrend: 50, change: null }))).toBe(false);
  });

  it("understands the filter in links", () => {
    expect(["dml", "slower", "nonsense", null].map(parseFilter)).toEqual(["writes", "slower", "all", "all"]);
  });
});

describe("suggestions", () => {
  const suggestion = (metadata: Record<string, unknown>) => ({ queryid: 1, metadata }) as unknown as QuerySuggestion;
  const sql = "SELECT * FROM orders WHERE customer_id = $1";

  it("take the SQL, index and share from their own data", () => {
    expect(detailsOf(suggestion({ queryText: sql, recommendedIndexDdl: "CREATE INDEX a", pctOfTotalTime: 3.12 }), [])).toEqual({
      queryText: sql, indexDdl: "CREATE INDEX a", share: 3.12,
    });
  });

  it("find the SQL in the list, but never make up an index", () => {
    expect(detailsOf(suggestion({}), [query(1, sql, { calls: 1e6, meanTimeMs: 36 })])).toEqual({ queryText: sql, indexDdl: null, share: null });
    expect(detailsOf(suggestion({}), [])).toEqual({ queryText: "", indexDdl: null, share: null });
  });
});
