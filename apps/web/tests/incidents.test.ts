import { describe, expect, it } from "vitest";
import { ENDED, OPEN, UNCLEAR, incidentDetail } from "../e2e/helpers/incident-data";
import { clock, describeActivity, differs, fillTimes, formatValue, howLong, pointAt, timeAt, toReport } from "../src/app/lib/incidents";

const span = { from: "2026-01-01T10:00:00.000Z", to: "2026-01-01T11:20:00.000Z" };

describe("the points of the chart", () => {
  it("finds the point of a moment, also outside the chart", () => {
    expect(pointAt(span, 80, span.from)).toBe(0);
    expect(pointAt(span, 80, "2026-01-01T10:30:30.000Z")).toBe(30);
    expect(pointAt(span, 80, span.to)).toBe(79);
    expect(pointAt(span, 80, "2025-01-01T00:00:00.000Z")).toBe(0);
  });
  it("puts the start of a point into it, also when its milliseconds were cut", () => {
    const odd = { from: "2026-12-27T14:33:04.220Z", to: "2026-12-27T15:33:28.159Z" };
    const [from, to] = [Date.parse(odd.from), Date.parse(odd.to)];
    for (let i = 0; i < 80; i++) expect(pointAt(odd, 80, new Date(from + (i * (to - from)) / 80).toISOString())).toBe(i);
  });
  it("goes back and forth without moving", () => {
    for (let i = 0; i < 80; i++) expect(pointAt(span, 80, timeAt(span, 80, i))).toBe(i);
  });
});

describe("texts", () => {
  it("shows the day only when it isn't that of the start", () => {
    const time = clock(new Date(2026, 0, 5, 23, 50).getTime());
    expect(time(new Date(2026, 0, 5, 23, 55).getTime())).toBe("23:55");
    expect(time(new Date(2026, 0, 6, 0, 5).getTime())).toMatch(/6.*, 00:05/);
  });
  it("says how long it was seen, and when that was only once", () => {
    const [startedAt, later] = ["2026-01-01T10:00:00.000Z", "2026-01-01T10:12:00.000Z"];
    expect(howLong({ startedAt, endedAt: startedAt }, 0)).toBe("Seen in one check");
    expect(howLong({ startedAt, endedAt: later }, 0)).toBe("Lasted 12 min");
    expect(howLong({ startedAt, endedAt: null }, Date.parse(later))).toBe("Open for 12 min");
  });
  it("fills in every time", () => {
    expect(fillTimes("From {{a}} to {{b}}.", (t) => t.toUpperCase())).toBe("From A to B.");
  });
  it("formats values by their unit, and a missing one as a dash", () => {
    expect([formatValue(480, "ms"), formatValue(1361, "/min"), formatValue(2048, "bytes"), formatValue(4.25, "s"), formatValue(90, "s"), formatValue(3, "%"), formatValue(null, "ms")])
      .toEqual(["480 ms", "1,361 /min", "2.0 KB", "4.3s", "1m 30s", "3%", "–"]);
  });
  it("only calls a clear difference a change", () => {
    expect([differs(104, 100), differs(120, 100), differs(1, 0), differs(0, 0), differs(null, 1), differs(5, null)]).toEqual([false, true, true, false, false, false]);
  });
  it("doesn't claim that somebody got a message without a channel", () => {
    expect(describeActivity({ at: "", kind: "sent", text: "Slack" })).toBe("Message sent to Slack");
    expect(describeActivity({ at: "", kind: "sent" })).toMatch(/Nobody got a message/);
    expect(describeActivity({ at: "", kind: "joined", text: "wal_retention_risk" })).toBe("Also seen: WAL Retention");
  });
});

describe("report", () => {
  it("has every part of the incident, with times filled in", () => {
    const text = toReport(incidentDetail(OPEN)!, "orders", "https://x/i");
    expect(text.match(/^## .*/gm)).toEqual(["## Likely cause", "## What changed, in order", "## Measurements", "## Causes we checked", "## Problems in this incident", "## Activity and notes", "## What PG Vitals can't see"]);
    expect(text).toContain("  - Against: As many queries ran as before.");
    expect(text).not.toMatch(/\{\{|undefined|null/);
  });
  it("says how it ended, and that no cause was clear or found", () => {
    expect(toReport(incidentDetail(ENDED)!, "o", "l")).toMatch(/- Ended: .*\(lasted 1 hr\)/);
    expect(toReport(incidentDetail(UNCLEAR)!, "o", "l")).toContain("No clear cause was found.");
    const failed = toReport({ ...incidentDetail(OPEN)!, analysis: null }, "o", "l");
    expect(failed).toContain("couldn't read the data");
    expect(failed).not.toContain("## Measurements");
  });
});
