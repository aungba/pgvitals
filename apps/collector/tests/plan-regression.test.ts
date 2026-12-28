import { describe, it, expect } from "vitest";
import {
  analyzePlanRegression,
  costliestTable,
  detectPlanFlags,
  stepsOf,
  tableWork,
} from "../src/collector/plan-regression-collector.js";

describe("Plan Regression Detection Engine", () => {
  it("detects index scan to seq scan degradation as critical", () => {
    const oldPlan = {
      topNodeType: "Index Scan",
      planShapeHash: "abc12345",
      estimatedCost: 12.5,
      planFlags: {},
    };

    const newPlan = {
      topNodeType: "Seq Scan",
      planShapeHash: "def67890",
      estimatedCost: 450.0,
      planFlags: {
        seq_scan_large_table: true,
        seq_scan_table: "users",
        seq_scan_rows: 50000,
      },
    };

    const result = analyzePlanRegression(oldPlan, newPlan);
    expect(result).not.toBeNull();
    expect(result?.isRegression).toBe(true);
    expect(result?.severity).toBe("critical");
    expect(result?.summary).toBe("Index Scan → Seq Scan");
    expect(result?.remediationSql).toBe("ANALYZE users;");
  });

  it("detects hash join to nested loop degradation", () => {
    const oldPlan = {
      topNodeType: "Hash Join",
      planShapeHash: "hashjoin1",
      estimatedCost: 80.0,
      planFlags: {},
    };

    const newPlan = {
      topNodeType: "Nested Loop",
      planShapeHash: "nestedloop1",
      estimatedCost: 180.0,
      planFlags: {
        nested_loop_high_rows: true,
        nested_loop_rows: 25000,
      },
    };

    const result = analyzePlanRegression(oldPlan, newPlan);
    expect(result).not.toBeNull();
    expect(result?.isRegression).toBe(true);
    expect(result?.severity).toBe("warning");
    expect(result?.summary).toContain("Nested Loop");
  });

  it("detects significant cost surges (>= 30%) even with similar top node", () => {
    const oldPlan = {
      topNodeType: "Seq Scan",
      planShapeHash: "seqscan1",
      estimatedCost: 100.0,
      planFlags: {},
    };

    const newPlan = {
      topNodeType: "Seq Scan",
      planShapeHash: "seqscan2",
      estimatedCost: 240.0, // +140%
      planFlags: {},
    };

    const result = analyzePlanRegression(oldPlan, newPlan);
    expect(result).not.toBeNull();
    expect(result?.isRegression).toBe(true);
    expect(result?.severity).toBe("critical");
    expect(result?.summary).toContain("+140%");
  });

  it("doesn't call a cheaper plan a regression, whatever its shape", () => {
    const old = { topNodeType: "Index Scan", planShapeHash: "a", estimatedCost: 100 };
    expect(analyzePlanRegression(old, { topNodeType: "Seq Scan", planShapeHash: "b", estimatedCost: 40 })).toBeNull();
    expect(analyzePlanRegression(old, { topNodeType: "Bitmap Heap Scan", planShapeHash: "c", estimatedCost: 105 })).toBeNull();
  });

  it("names one real table to analyze, or gives no SQL", () => {
    const old = { topNodeType: "Sort", planShapeHash: "a", estimatedCost: 100 };
    const now = { topNodeType: "Sort", planShapeHash: "b", estimatedCost: 300 };
    expect(analyzePlanRegression(old, now)).not.toHaveProperty("remediationSql");
    expect(analyzePlanRegression(old, { ...now, table: "Order Items" })?.remediationSql).toBe('ANALYZE "Order Items";');
    const plan = [{ Plan: { "Node Type": "Hash Join", "Total Cost": 1000, Plans: [
      { "Node Type": "Seq Scan", "Relation Name": "small", "Total Cost": 100 },
      { "Node Type": "Seq Scan", "Relation Name": "big", "Total Cost": 800 },
    ] } }];
    expect(costliestTable(plan)).toBe("big");
    expect(costliestTable(null)).toBeNull();
  });

  // Measured on a real server: 178 rows, updated all the time
  const scan = (cost: number, rows: number, index = "events_t1") => [{ Plan: { "Node Type": "Seq Scan", "Relation Name": "devices", "Total Cost": cost, "Plan Rows": rows, Plans: [
    { "Node Type": "Index Only Scan", "Relation Name": "events", "Index Name": index, "Total Cost": 15.43, "Plan Rows": 100 },
  ] } }];
  const facts = (json: ReturnType<typeof scan>) => ({ topNodeType: "Seq Scan", planShapeHash: "same", estimatedCost: json[0].Plan["Total Cost"], steps: stepsOf(json) });

  it("the same plan with a higher estimate is only worse if the query got slower", () => {
    const [before, after] = [facts(scan(2731.7, 69)), facts(scan(3753.37, 135))];
    expect(analyzePlanRegression(before, after)).toBeNull();
    expect(analyzePlanRegression(before, after, true)).toMatchObject({ severity: "warning", summary: "Cost +37%", reason: expect.stringContaining("the query got slower") });
    // Saved before the steps were compared
    expect(analyzePlanRegression({ ...before, steps: null }, after)).toBeNull();
  });

  it("another index is another plan, even with the same kinds of steps", () => {
    expect(analyzePlanRegression(facts(scan(2731.7, 69)), facts(scan(3753.37, 135, "events_t2")))).toMatchObject({ summary: "Cost +37%" });
  });

  it("names the table whose part got more expensive", () => {
    const plan = (big: number, small: number) => [{ Plan: { "Node Type": "Hash Join", "Total Cost": 2000, Plans: [
      { "Node Type": "Seq Scan", "Relation Name": "big", "Total Cost": big }, { "Node Type": "Seq Scan", "Relation Name": "small", "Total Cost": small },
    ] } }];
    expect(costliestTable(plan(900, 500), plan(900, 10))).toBe("small");
    expect(tableWork(scan(3753.37, 135)).get("devices")).toMatchObject({ rows: 135, cost: 3753.37 - 15.43 });
  });

  it("returns null for stable plans", () => {
    const oldPlan = {
      topNodeType: "Index Scan",
      planShapeHash: "stablehash",
      estimatedCost: 15.0,
      planFlags: {},
    };

    const newPlan = {
      topNodeType: "Index Scan",
      planShapeHash: "stablehash",
      estimatedCost: 15.2,
      planFlags: {},
    };

    const result = analyzePlanRegression(oldPlan, newPlan);
    expect(result).toBeNull();
  });
});

describe("detectPlanFlags", () => {
  it("flags large table sequential scans", () => {
    const rootNode = {
      "Node Type": "Seq Scan",
      "Plan Rows": 15000,
      "Relation Name": "orders",
    };

    const flags = detectPlanFlags(rootNode);
    expect(flags.seq_scan_large_table).toBe(true);
    expect(flags.seq_scan_table).toBe("orders");
    expect(flags.seq_scan_rows).toBe(15000);
  });

  it("flags unindexed filters in sequential scans", () => {
    const rootNode = {
      "Node Type": "Seq Scan",
      "Plan Rows": 2000,
      "Relation Name": "audit_logs",
      "Filter": "(created_at > '2026-01-01'::timestamp)",
    };

    const flags = detectPlanFlags(rootNode);
    expect(flags.unindexed_filter).toBe(true);
  });
});
