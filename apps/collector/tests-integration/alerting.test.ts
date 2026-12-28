import { and, eq, isNull } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { alertRules, alerts, db, incidents } from "@pgvitals/db";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { evaluateAlerts, evaluateHintsForDb } from "../src/alerting/engine.js";
import { generateFingerprint, type AlertSource } from "../src/alerting/fingerprint.js";
import type { GeneratedHint } from "../src/collector/rules-engine.js";
import { describeError } from "../src/lib/describe-error.js";
import { addMonitoredDb, createOrg, log, orgIds, removeCreatedOrgs } from "./helpers.js";

let before: Set<string>;
let dbId: string;
let events: Array<Record<string, any>>;
let respond: () => Response;

const hint = (ruleType: string, metadata = {}, severity: GeneratedHint["severity"] = "critical"): GeneratedHint => ({
  ruleType, severity, title: ruleType, description: `${ruleType} happened`, metadata,
});
const slot = hint("replication_slot_stalled", { slot_name: "s1" });
const exhaustion = hint("connection_exhaustion");

const connectionCycle = (hints: GeneratedHint[] = []) =>
  evaluateAlerts({ monitoredDbId: dbId } as never, hints, log);
const check = (source: AlertSource, hints: GeneratedHint[] = [], keepOpen?: Set<string>) =>
  evaluateHintsForDb(dbId, hints, log, { source, keepOpen });
const open = () =>
  db.select().from(alerts).where(and(eq(alerts.monitoredDbId, dbId), isNull(alerts.resolvedAt)));
const incidentsOf = () => db.select().from(incidents).where(eq(incidents.monitoredDbId, dbId)).orderBy(incidents.startedAt);
const minutesPass = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);
const triggers = () => events.filter((e) => e.event_action === "trigger");
const actions = () => events.map((e) => e.event_action);
const all = () => db.select().from(alerts).where(eq(alerts.monitoredDbId, dbId));

beforeAll(async () => {
  before = await orgIds();
});

beforeEach(async () => {
  dbId = await addMonitoredDb((await createOrg("Alerts")).id, TARGET_DB_URL);
  const channels = { pagerduty: { routingKey: "key-1" } };
  await db.insert(alertRules).values(
    (["connection_exhaustion", "replication_slot_stalled", "monitoring_failure", "plan_regression", "pool_exhaustion", "idle_in_transaction"] as const).map(
      (alertType) => ({ monitoredDbId: dbId, alertType, thresholdValue: 1, channels })
    )
  );
  // Only the clock: the database client needs real timers
  vi.useFakeTimers({ toFake: ["Date"] });
  events = [];
  respond = () => new Response("{}", { status: 202 });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe("https://events.pagerduty.com/v2/enqueue");
    events.push(JSON.parse(init.body as string));
    return respond();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
afterAll(() => removeCreatedOrgs(before));

it("an alert keeps the time of the last check that saw it", async () => {
  await check("slots", [slot]);
  const [first] = await all();
  expect(first.lastSeenAt).toEqual(first.firedAt);
  minutesPass(5);
  await check("slots", [slot]);
  const seen = Date.now();
  minutesPass(5);
  // Another kind of check says nothing about it
  await connectionCycle();
  expect((await all())[0].lastSeenAt).toEqual(new Date(seen));
  await check("slots");
  const [over] = await all();
  expect(over.lastSeenAt).toEqual(new Date(seen));
  expect(over.resolvedAt).toEqual(new Date(seen + 5 * 60_000));
});

describe("resolving alerts", () => {
  it("a connection cycle leaves alerts from the 5-minute checks open", async () => {
    await check("slots", [slot]);
    await connectionCycle();
    await check("replication");
    expect(await open()).toHaveLength(1);

    // Still there 5 minutes later: same alert, inside the cooldown, so no reminder
    await check("slots", [slot]);
    expect(await all()).toHaveLength(1);
    expect(events).toHaveLength(1);
  });

  it("the check that raised an alert resolves it", async () => {
    await check("slots", [slot]);
    await check("slots");
    expect(await open()).toHaveLength(0);

    await connectionCycle([exhaustion]);
    await check("slots");
    expect(await open()).toHaveLength(1);
    await connectionCycle();
    expect(await open()).toHaveLength(0);
  });

  it("a successful collection resolves a monitoring failure, but not a plan regression", async () => {
    await evaluateHintsForDb(dbId, [hint("monitoring_failure")], log);
    await check("plans", [hint("plan_regression", { queryid: 1 })]);
    expect(await open()).toHaveLength(2);
    await connectionCycle();
    expect((await open()).map((a) => a.fingerprint)).toEqual([`plan_regress:${dbId}:1`]);
  });

  it("keeps an alert the check couldn't look at", async () => {
    await check("plans", [hint("plan_regression", { queryid: 1 })]);
    await check("plans", [], new Set([`plan_regress:${dbId}:1`]));
    expect(await open()).toHaveLength(1);
  });

  it("resolves open alerts when their rule is turned off", async () => {
    await connectionCycle([exhaustion]);
    await db.update(alertRules).set({ enabled: false }).where(eq(alertRules.monitoredDbId, dbId));
    await connectionCycle([exhaustion]);
    expect(await open()).toHaveLength(0);
    expect(actions()).toEqual(["trigger", "resolve"]);
    // The problem goes on, so its incident does too. But nobody is told any more
    minutesPass(60);
    await connectionCycle([exhaustion]);
    expect((await incidentsOf()).map((i) => i.endedAt)).toEqual([null]);
    expect(events).toHaveLength(2);
  });

  it("ignores info hints, which have no alert level", async () => {
    await check("plans", [hint("plan_regression", { queryid: 1 }, "info")]);
    expect(await all()).toHaveLength(0);
  });
});

describe("messages", () => {
  const stuck = (pids: number[], severity: GeneratedHint["severity"] = "warning") =>
    pids.map((pid) => ({ ...hint("idle_in_transaction_long", { pid }, severity), description: `PID ${pid} is stuck` }));
  const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);

  it("are sent once for all alerts of an incident, of any type", async () => {
    await connectionCycle([...stuck(range(1, 47)), exhaustion]);
    expect(await open()).toHaveLength(48);
    expect(events).toHaveLength(1);
    const [incident] = await incidentsOf();
    expect(new Set((await open()).map((a) => a.incidentId))).toEqual(new Set([incident.id]));
    expect(events[0]).toMatchObject({ dedup_key: `incident:${incident.id}`, payload: { severity: "critical", custom_details: { alert_count: 48 } } });
    expect(events[0].payload.custom_details.root_cause_hint).toBe("connection_exhaustion happened\n\nAnd 47 more alerts in this incident.");
    expect(JSON.stringify(events[0])).toContain(`/databases/${dbId}/incidents?incident=${incident.id}`);
  });

  it("stay quiet while sessions come and go, until the cooldown is over", async () => {
    for (let i = 0; i < 6; i++) await connectionCycle(stuck([i, i + 1]));
    expect(await open()).toHaveLength(2);
    expect(await all()).toHaveLength(7);
    expect(events).toHaveLength(1);

    minutesPass(4);
    await connectionCycle(stuck([6, 7]));
    minutesPass(4);
    await connectionCycle(stuck([6, 7]));
    minutesPass(4);
    await connectionCycle(stuck([6, 7]));
    expect(events).toHaveLength(1);
    minutesPass(4);
    await connectionCycle(stuck([7, 8]));
    expect(actions()).toEqual(["trigger", "trigger"]);
    expect((await incidentsOf())[0].activity).toMatchObject([
      { kind: "opened" }, { kind: "sent", text: "PagerDuty" }, { kind: "reminded", text: "PagerDuty" },
    ]);
  });

  it("are sent at once when it gets worse, and describe the worst", async () => {
    await connectionCycle(stuck([1, 2]));
    await connectionCycle([...stuck([1]), ...stuck([2], "critical")]);
    expect(triggers()).toHaveLength(2);
    expect(events[1].payload).toMatchObject({ severity: "critical", custom_details: { pid: 2 } });
    expect((await open()).find((a) => a.fingerprint.endsWith(":2"))!.severity).toBe("critical");

    await connectionCycle([...stuck([1]), ...stuck([2, 3], "critical")]);
    await connectionCycle(stuck([1]));
    await connectionCycle(stuck([1], "critical"));
    expect(triggers()).toHaveLength(2);
  });

  it("aren't repeated when a problem is back within 5 minutes, but are after it was over", async () => {
    await connectionCycle(stuck([1]));
    await connectionCycle();
    minutesPass(3);
    await connectionCycle(stuck([1]));
    expect(actions()).toEqual(["trigger"]);
    minutesPass(6);
    await connectionCycle();
    expect(actions()).toEqual(["trigger", "resolve"]);
    await connectionCycle(stuck([1]));
    expect(actions()).toEqual(["trigger", "resolve", "trigger"]);
    expect(events[2].dedup_key).not.toBe(events[0].dedup_key);
  });

  it("another problem of the same incident sends none, an unrelated one does", async () => {
    await connectionCycle(stuck([1], "critical"));
    await connectionCycle([...stuck([1], "critical"), exhaustion]);
    expect(events).toHaveLength(1);
    await check("slots", [slot]);
    expect(triggers()).toHaveLength(2);
    expect(await incidentsOf()).toHaveLength(2);
  });

  it("acknowledging stops reminders, but not that it got worse", async () => {
    await connectionCycle(stuck([1]));
    await db.update(incidents).set({ acknowledgedAt: new Date() }).where(eq(incidents.monitoredDbId, dbId));
    minutesPass(60);
    await connectionCycle(stuck([1]));
    expect(events).toHaveLength(1);
    await connectionCycle(stuck([1], "critical"));
    expect(events).toHaveLength(2);
  });

  it("are never sent for problems whose alert is off", async () => {
    await db.update(alertRules).set({ enabled: false }).where(eq(alertRules.monitoredDbId, dbId));
    await connectionCycle(stuck([1]));
    await connectionCycle(stuck([1]));
    expect(await incidentsOf()).toMatchObject([{ severity: "warning", lastNotifiedAt: null }]);
    expect(events).toHaveLength(0);
  });

  it("two checks at the same time send one", async () => {
    await Promise.all([connectionCycle([exhaustion]), check("pooler", [hint("pool_exhaustion", { pool_name: "p" })])]);
    expect(await incidentsOf()).toHaveLength(1);
    expect(events).toHaveLength(1);
  });
});

describe("PagerDuty", () => {
  it("has one incident, closed when ours ends", async () => {
    await connectionCycle([exhaustion]);
    minutesPass(16);
    await connectionCycle([exhaustion]);
    await connectionCycle();
    expect(events).toHaveLength(2);
    minutesPass(6);
    await connectionCycle();
    await connectionCycle();

    const [incident] = await incidentsOf();
    const key = `incident:${incident.id}`;
    expect(events.map((e) => [e.event_action, e.dedup_key, e.routing_key])).toEqual([
      ["trigger", key, "key-1"],
      ["trigger", key, "key-1"],
      ["resolve", key, "key-1"],
    ]);
  });

  it("closes those from before the update, without announcing them again", async () => {
    const at = new Date(Date.now() - 60_000);
    await db.insert(alerts).values({
      monitoredDbId: dbId, alertType: "connection_exhaustion", severity: "critical", details: {}, rootCauseHint: "x",
      fingerprint: generateFingerprint(dbId, exhaustion), firedAt: at, lastNotifiedAt: at,
    });
    await connectionCycle([exhaustion]);
    await connectionCycle([exhaustion]);
    expect(events).toHaveLength(0);
    await connectionCycle();
    expect(events.map((e) => [e.event_action, e.dedup_key])).toEqual([["resolve", `connection_exhaustion:${dbId}`]]);
  });

  it("retries once when it is unavailable", async () => {
    await check("slots", [slot]);
    events = [];
    const replies = [503, 202];
    respond = () => new Response("", { status: replies.shift() });
    await check("slots");
    expect(actions()).toEqual(["resolve", "resolve"]);
  });
});

it("monitoring failure alerts don't include the failed query or its values", () => {
  const err = new DrizzleQueryError("insert into t values ($1)", ["jane@example.com"], new Error("disk full"));
  expect(describeError(err)).toBe("disk full");
});
