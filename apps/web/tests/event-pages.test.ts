import { describe, expect, it } from "vitest";
import type { Alert, AlertSettings, LogInsight, SchemaEvent } from "../src/app/lib/api";
import { ALERT_TYPES, alertName, lasted, measurements, seenOnce, ruleError, savedValues } from "../src/app/lib/alerts";
import { eventTitle, toEvents } from "../src/app/lib/events";
import { formatDay } from "../src/app/lib/format";
import { parsePagePeriod, periodDates, periodParams, withParams } from "../src/app/lib/pagePeriod";
import { byDay, changeOf, describeChange } from "../src/app/lib/schemaChanges";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

describe("the period of a page", () => {
  const parse = (query: string) => parsePagePeriod(new URLSearchParams(query), "7d");

  it("comes from the address, and falls back when that makes no sense", () => {
    expect(parse("range=30d")).toEqual({ range: "30d" });
    expect(parse("range=1y")).toEqual({ range: "7d" });
    expect(parse(`from=${iso(60)}&to=${iso(0)}`)).toEqual({ range: "custom", from: iso(60), to: iso(0) });
    for (const wrong of [`from=${iso(0)}&to=${iso(60)}`, `from=${iso(60)}`, "from=x&to=y"]) expect(parse(wrong)).toEqual({ range: "7d" });
  });

  it("asks the API for its dates, without an end when it ends now", () => {
    expect(periodDates({ range: "24h" }, NOW)).toEqual({ from: iso(24 * 60) });
    expect(periodDates({ range: "custom", from: iso(60), to: iso(0) })).toEqual({ from: iso(60), to: iso(0) });
  });

  it("changes only its own parts of the address", () => {
    const params = new URLSearchParams(`status=active&from=${iso(60)}&to=${iso(0)}`);
    expect(withParams(params, periodParams({ range: "30d" }))).toBe("status=active&range=30d");
    expect(withParams(params, { status: "", from: null, to: null })).toBe("");
  });
});

describe("alert rules", () => {
  const settings: AlertSettings = {
    rules: [{ id: "r", monitoredDbId: "db", alertType: "lock_queue_storm", thresholdValue: 8, cooldownMinutes: 30, enabled: false, createdAt: iso(0), updatedAt: iso(0) }],
    defaults: [{ alertType: "lock_queue_storm", thresholdValue: 5, recommended: true }, { alertType: "blocking_chain", thresholdValue: 30, recommended: true }],
    channels: {}, channelsDiffer: false, access: "edit",
  };

  it("start from what is saved, or else from the recommended threshold, switched off", () => {
    expect(savedValues(settings, "lock_queue_storm")).toEqual({ enabled: false, threshold: "8", cooldown: "30" });
    expect(savedValues(settings, "blocking_chain")).toEqual({ enabled: false, threshold: "30", cooldown: "15" });
  });

  it("refuse empty and impossible numbers", () => {
    const check = (type: string, threshold: string, cooldown = "15", cores = "4") => ruleError(type, { enabled: true, threshold, cooldown }, cores);
    expect(check("connection_exhaustion", "80")).toBeNull();
    expect(check("connection_exhaustion", "")).toBe("Enter a whole number from 1 to 100");
    expect(check("connection_exhaustion", "101")).toBe("Enter a whole number from 1 to 100");
    expect(check("lock_queue_storm", "1")).toBe("Enter a whole number of 2 or more");
    for (const wrong of ["", "0", "1.5", "-3", "10081"]) expect(check("blocking_chain", "30", wrong)).toMatch(/pause of 1 to 10,080/);
    expect(check("cpu_pressure", "90", "15", "")).toBe("Enter the number of CPU cores first");
    expect(ruleError("cpu_pressure", { enabled: false, threshold: "90", cooldown: "15" }, "")).toBeNull();
    // No threshold to get wrong
    expect(check("plan_regression", "0")).toBeNull();
  });

  it("have a readable name, also when the type is new", () => {
    expect(alertName("wal_retention_risk")).toBe("WAL Retention");
    expect(alertName("disk_almost_full")).toBe("Disk almost full");
    expect(Object.values(ALERT_TYPES).every((t) => t.description.endsWith("."))).toBe(true);
  });

  it("show what was measured with units", () => {
    expect(measurements({ blocked_pid: 4101, duration_seconds: 372, retained_bytes: 1536, slot_name: "s", nothing: null, percent: 88 })).toEqual([
      ["Blocked PID", "4101"], ["Duration", "6m 12s"], ["Retained", "1.5 KB"], ["Slot name", "s"], ["Percent", "88"],
    ]);
    expect(measurements(null)).toEqual([]);
  });
});

it("an alert lasted until the last check that saw it", () => {
  const alert = (values: Partial<Alert>) => ({ firedAt: iso(60), resolvedAt: null, lastSeenAt: null, ...values }) as Alert;
  expect(lasted(alert({ lastSeenAt: iso(50), resolvedAt: iso(20) }))).toBe(10 * 60_000);
  expect(lasted(alert({ resolvedAt: iso(20) }))).toBe(40 * 60_000);
  expect(lasted(alert({ lastSeenAt: iso(50) }), NOW)).toBe(60 * 60_000);
  expect([{ lastSeenAt: iso(60) }, { lastSeenAt: iso(60), resolvedAt: iso(59) }, { resolvedAt: iso(59) }].map((v) => seenOnce(alert(v)))).toEqual([false, true, false]);
});

describe("server events", () => {
  const seen = (minutesAgo: number, errorType: string, errorCount: number, severity: LogInsight["severity"] = "warning"): LogInsight =>
    ({ id: `${errorType}-${minutesAgo}`, capturedAt: iso(minutesAgo), errorType, errorCount, severity, share: null, errorMessage: "", sampleQuery: null, databaseName: null, userName: null });

  it("make one event of checks in a row", () => {
    const events = toEvents([seen(0, "deadlock", 1), seen(5, "deadlock", 2, "error"), seen(10, "deadlock", 1), seen(60, "deadlock", 7)]);
    expect(events).toMatchObject([
      { id: "deadlock-10", count: 4, checks: 3, severity: "critical", from: iso(10), to: iso(0) },
      { id: "deadlock-60", count: 7, checks: 1 },
    ]);
  });

  it("don't count a session that is still waiting again at every check", () => {
    expect(toEvents([seen(0, "lock_contention", 2), seen(5, "lock_contention", 4)])).toMatchObject([{ count: 4, checks: 2 }]);
  });

  it("judge rollbacks by their share of all transactions", () => {
    const rolled = (minutesAgo: number, count: number, share: number | null, severity: LogInsight["severity"] = "warning") =>
      ({ ...seen(minutesAgo, "high_rollback_rate", count, severity), share });
    // 100 of 1,000 and 300 of 1,000
    const [both] = toEvents([rolled(0, 300, 30), rolled(5, 100, 10)]);
    expect(both.share).toBeCloseTo(20);
    expect(eventTitle(both)).toBe("20% of transactions rolled back");
    // An event that began before the share was saved still shows it
    const [mixed] = toEvents([rolled(0, 300, 30), rolled(5, 100, 10), rolled(10, 9000, null)]);
    expect([mixed.count, eventTitle(mixed)]).toEqual([9400, "20% of transactions rolled back"]);
    // Saved before the share was: its severity only came from the number
    const [old] = toEvents([rolled(0, 2000, null, "error")]);
    expect([old.severity, eventTitle(old)]).toEqual(["warning", "2,000 transactions rolled back"]);
    expect(toEvents([rolled(0, 300, 30, "error")])[0].severity).toBe("critical");
  });

  it("keep different kinds apart", () => {
    expect(toEvents([seen(0, "deadlock", 1), seen(1, "lock_contention", 1)]).map((e) => e.type)).toEqual(["deadlock", "lock_contention"]);
  });
});

describe("schema changes", () => {
  const event = (id: string, eventType: string, minutesAgo: number, details: SchemaEvent["details"] = null): SchemaEvent =>
    ({ id, eventType, objectName: `public.${id}`, detectedAt: iso(minutesAgo), details });
  const type = event("orders.total", "alter_column", 0, { from: "integer", to: "bigint" });
  const index = event("idx", "create_index", 3 * 1440, { definition: "CREATE INDEX idx ON orders (id)" });

  it("say what was there before", () => {
    expect(describeChange(type)).toEqual({ before: "integer", after: "bigint" });
    expect(describeChange(index)).toEqual({ after: "CREATE INDEX idx ON orders (id)" });
    expect(describeChange(event("c", "add_column", 0, { dataType: "text", nullable: false }))).toEqual({ after: "text NOT NULL" });
    expect(describeChange(event("t", "drop_table", 0))).toEqual({});
    expect(changeOf("rename_view")).toEqual({ label: "rename view", group: "changed" });
  });

  it("are found by any word, and grouped by day", () => {
    expect(byDay([type, index], "").map((d) => d.day)).toEqual([formatDay(type.detectedAt), formatDay(index.detectedAt)]);
    expect(byDay([type, index], "BIGINT orders").flatMap((d) => d.events)).toEqual([type]);
    expect(byDay([type, index], "index created").flatMap((d) => d.events)).toEqual([index]);
    expect(byDay([type, index], "nothing")).toEqual([]);
  });
});
