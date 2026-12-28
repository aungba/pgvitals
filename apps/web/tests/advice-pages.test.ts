import { describe, expect, it } from "vitest";
import type { Hint, IndexRecommendation, SettingAdvice } from "../src/app/lib/api";
import { chosenOf, toAlterSystem, toConfFile, toParameterList, toProfile } from "../src/app/lib/config";
import { addressOf, findHint, toCsv } from "../src/app/lib/hints";
import { bloatOf, impactOf, openAdvice, toSql, totalFreed } from "../src/app/lib/indexAdvice";
import { comparePlans, flatten, parametersOf, parsePlan, toParameters } from "../src/app/lib/plans";

const node = (type: string, cost: number, rest: object = {}, ...Plans: object[]) => ({ "Node Type": type, "Total Cost": cost, "Plan Rows": 10, ...rest, ...(Plans.length && { Plans }) });
const plan = (root: object) => parsePlan([{ Plan: root }])!;

describe("plans", () => {
  it("gives each step only its own cost", () => {
    const root = plan(node("Hash Join", 1000, { "Join Type": "Left" },
      node("Seq Scan", 800, { "Relation Name": "orders", Alias: "o", Filter: "(total > 5)" }),
      node("Hash", 100, {}, node("Index Scan", 90, { "Relation Name": "customers", Alias: "customers", "Index Name": "customers_pkey" }))));
    const steps = flatten(root);
    expect(steps.map((s) => [s.name, s.ownCost, s.share])).toEqual([
      ["Hash Left Join", 100, 0.1], ["Seq Scan", 800, 0.8], ["Hash", 10, 0.01], ["Index Scan", 90, 0.09],
    ]);
    expect(steps[1]).toMatchObject({ key: "0.0", depth: 1, alias: "o", conditions: [["Filter", "(total > 5)"]] });
    expect(steps[3].alias).toBeNull();
  });

  it("adds up to 100% when a LIMIT stops early, and prefers measured time", () => {
    const limited = flatten(plan(node("Limit", 5, {}, node("Seq Scan", 1000, { "Relation Name": "a" }))));
    expect(limited.map((s) => s.share)).toEqual([0, 1]);
    const measured = flatten(plan(node("Nested Loop", 10, { "Actual Total Time": 100, "Actual Rows": 5, "Actual Loops": 1 },
      node("Index Scan", 9, { "Relation Name": "a", "Actual Total Time": 2, "Actual Rows": 1, "Actual Loops": 40 }))));
    expect(measured.map((s) => [s.actual!.ownMs, s.actual!.rows, s.share])).toEqual([[20, 5, 0.2], [80, 40, 0.8]]);
  });

  it("reads what psql and drivers return, and refuses other JSON", () => {
    const root = node("Result", 1);
    for (const json of [root, { Plan: root }, [{ Plan: root }], [{ "QUERY PLAN": [{ Plan: root }] }]]) expect(parsePlan(json)?.name).toBe("Result");
    for (const json of [null, [], {}, "text", [{ a: 1 }], { Plan: null }]) expect(parsePlan(json)).toBeNull();
  });

  it("names what changed: scan, index, rows and cost", () => {
    const before = plan(node("Sort", 60, {}, node("Index Scan", 50, { "Relation Name": "orders", "Index Name": "orders_customer" })));
    const after = plan(node("Limit", 9000, {}, node("Seq Scan", 9000, { "Relation Name": "orders", "Plan Rows": 5000 })));
    expect(comparePlans(before, after)).toEqual([
      { what: "How orders is read", before: "Index Scan, orders_customer", after: "Seq Scan" },
      { what: "Rows from orders", before: "10", after: "5,000" },
      { what: "Cost of reading orders", before: "50", after: "9,000" },
      { what: "Sort", before: "Yes", after: "No" },
      { what: "Limit", before: "No", after: "Yes" },
    ]);
    expect(comparePlans(before, before)).toEqual([]);
    const bitmap = (index: string) => plan(node("Bitmap Heap Scan", 50, { "Relation Name": "a" }, node("Bitmap Index Scan", 5, { "Index Name": index })));
    expect(comparePlans(bitmap("a_x"), bitmap("a_y"))).toEqual([{ what: "How a is read", before: "Bitmap Heap Scan, a_x", after: "Bitmap Heap Scan, a_y" }]);
  });

  it("quotes typed values, and leaves out empty ones", () => {
    expect(parametersOf("SELECT '$9' WHERE a = $10 AND b = $2 AND c = $2")).toEqual(["$2", "$10"]);
    expect(toParameters({ $1: "42", $2: " ", $3: "O'Brien", $4: "'done'", $5: "NULL", $6: "ARRAY[1,2]", $7: "now()", $8: "'2026-01-01'::date" })).toEqual({
      $1: "'42'", $3: "'O''Brien'", $4: "'done'", $5: "NULL", $6: "ARRAY[1,2]", $7: "now()", $8: "'2026-01-01'::date",
    });
  });
});

describe("hints", () => {
  const incident = (values: Partial<Hint> = {}): Hint => ({
    id: "1", problem: "p", type: "x", ruleType: "x", severity: "warning", title: "T", description: "D", details: {}, checks: 3, ongoing: false,
    firstSeen: "2026-12-01T10:00:00.000Z", lastSeen: "2026-12-01T10:05:00.000Z", ...values,
  });

  it("exports text that a spreadsheet doesn't run", () => {
    const [head, row] = toCsv([incident({ title: '=HYPERLINK("x")', description: "a, b", details: { pid: 4 } })]).split("\r\n");
    expect(head.split(",")).toHaveLength(10);
    expect(row).toBe(`2026-12-01T10:00:00.000Z,2026-12-01T10:05:00.000Z,300,3,false,warning,x,"'=HYPERLINK(""x"")","a, b","{""pid"":4}"`);
  });

  it("keeps the chosen incident while it goes on", () => {
    const address = addressOf(incident());
    const later = [incident({ id: "9", firstSeen: "2026-12-01T12:00:00Z", lastSeen: "2026-12-01T12:01:00Z" }), incident({ id: "2", lastSeen: "2026-12-01T11:00:00Z" })];
    expect(findHint(later, address)?.id).toBe("2");
    expect(findHint(later, null)).toBeUndefined();
    expect(findHint([incident({ problem: "other" })], address)).toBeUndefined();
  });
});

describe("index advice", () => {
  it("adds or removes CONCURRENTLY", () => {
    for (const sql of ['DROP INDEX CONCURRENTLY "a"."b";', "REINDEX INDEX CONCURRENTLY b;", "CREATE UNIQUE INDEX CONCURRENTLY i ON t (a);"]) {
      expect(toSql(sql, false)).not.toContain("CONCURRENTLY");
      expect(toSql(toSql(sql, false), true)).toBe(sql);
      expect(toSql(sql, true)).toBe(sql);
    }
  });

  const r = (type: string, metadata: object, indexName: string | null = "i", values: object = {}) =>
    ({ recommendationType: type, indexName, impact: "medium", dismissed: false, metadata: { schemaname: "public", ...metadata }, ...values }) as unknown as IndexRecommendation;

  it("has one row per index, and bloat again once the other advice is dismissed", () => {
    const [unused, bloat, other, missing] = [r("unused", {}), r("bloat", { bloat_bytes: 5 }), r("bloat", { schemaname: "audit" }), r("missing", {}, null)];
    expect(openAdvice([bloat, unused, other, missing])).toEqual([unused, other, missing]);
    expect(bloatOf(unused, [bloat, other])).toBe(bloat);
    expect(bloatOf(missing, [bloat])).toBeUndefined();
    expect(openAdvice([{ ...unused, dismissed: true }, bloat])).toEqual([bloat]);
    expect(openAdvice([unused, { ...bloat, dismissed: true }])).toEqual([unused]);
  });

  it("puts what helps most first", () => {
    const MB = 1024 ** 2;
    const list = [
      r("unused", { index_size_bytes: 9e12 }, "low", { impact: "low" }), r("unused", { index_size_bytes: 10 * MB }, "small"),
      r("bloat", { bloat_bytes: 90 * MB }, "large"), r("missing", { seq_tup_read: 5e10 }, "often"), r("missing", {}, "unknown"),
      r("invalid", {}, "broken"), r("unused", {}, "high", { impact: "high" }),
    ];
    expect(list.sort((a, b) => impactOf(b) - impactOf(a)).map((x) => x.indexName)).toEqual(["high", "broken", "often", "large", "small", "unknown", "low"]);
  });

  it("counts the space of an index once", () => {
    expect(totalFreed([r("unused", { index_size_bytes: 100 }), r("bloat", { bloat_bytes: 60 }), r("redundant", { index_size_bytes: 7 }, "j"), r("missing", { table_size_bytes: 999 }, "k")])).toBe(107);
  });
});

describe("configuration", () => {
  const setting = (name: string, values: Partial<SettingAdvice> = {}): SettingAdvice => ({
    name, category: "memory", current: "1", about: "", restartRequired: false, recommended: "4GB", recommendedRaw: "524288", unit: "8kB", status: "warning", risk: null, ...values,
  });
  const settings = [
    setting("shared_buffers", { restartRequired: true }),
    setting("random_page_cost", { recommended: "1.1", recommendedRaw: "1.1", unit: null }),
    setting("max_wal_size", { risk: "Needs disk space" }),
    setting("work_mem", { status: "optimal", recommended: null, recommendedRaw: null }),
  ];

  it("leaves out risky changes until they are ticked", () => {
    expect(chosenOf(settings, new Set()).map((s) => s.name)).toEqual(["shared_buffers", "random_page_cost"]);
    expect(chosenOf(settings, new Set(["max_wal_size", "work_mem"])).map((s) => s.name)).toEqual(["shared_buffers", "random_page_cost", "max_wal_size"]);
  });

  it("writes commands for each kind of host", () => {
    const chosen = chosenOf(settings, new Set());
    expect(toAlterSystem(chosen)).toBe("ALTER SYSTEM SET shared_buffers = '4GB';  -- after a restart\nALTER SYSTEM SET random_page_cost = 1.1;\nSELECT pg_reload_conf();");
    expect(toConfFile(chosen)).toBe("shared_buffers = '4GB'  # needs a restart\nrandom_page_cost = 1.1");
    expect(toParameterList(chosen)).toBe("shared_buffers = 524288  (8kB, so 4GB)\nrandom_page_cost = 1.1");
  });

  it("only accepts a complete form", () => {
    const form = { totalRamGb: "16", cpuCores: "4", maxConnections: "100", diskType: "ssd", workloadType: "web" } as const;
    expect(toProfile(form)).toEqual({ totalRamGb: 16, cpuCores: 4, maxConnections: 100, diskType: "ssd", workloadType: "web" });
    for (const bad of [{ totalRamGb: "" }, { totalRamGb: "x" }, { cpuCores: "1.5" }, { maxConnections: "0" }]) expect(toProfile({ ...form, ...bad })).toBeNull();
  });
});
