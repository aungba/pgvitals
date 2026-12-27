import { and, eq, isNull } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { alertRules, alerts, db } from "@pgvitals/db";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { evaluateAlerts, evaluateHintsForDb } from "../src/alerting/engine.js";
import type { AlertSource } from "../src/alerting/fingerprint.js";
import type { GeneratedHint } from "../src/collector/rules-engine.js";
import { describeError } from "../src/collector/scheduler.js";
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
const all = () => db.select().from(alerts).where(eq(alerts.monitoredDbId, dbId));

beforeAll(async () => {
  before = await orgIds();
});

beforeEach(async () => {
  dbId = await addMonitoredDb((await createOrg("Alerts")).id, TARGET_DB_URL);
  const channels = { pagerduty: { routingKey: "key-1" } };
  await db.insert(alertRules).values(
    (["connection_exhaustion", "replication_slot_stalled", "monitoring_failure", "plan_regression", "pool_exhaustion"] as const).map(
      (alertType) => ({ monitoredDbId: dbId, alertType, thresholdValue: 1, channels })
    )
  );
  events = [];
  respond = () => new Response("{}", { status: 202 });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe("https://events.pagerduty.com/v2/enqueue");
    events.push(JSON.parse(init.body as string));
    return respond();
  });
});

afterEach(() => vi.unstubAllGlobals());
afterAll(() => removeCreatedOrgs(before));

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
    expect(events.map((e) => e.event_action)).toEqual(["trigger", "resolve"]);
  });

  it("ignores info hints, which have no alert level", async () => {
    await check("plans", [hint("plan_regression", { queryid: 1 }, "info")]);
    expect(await all()).toHaveLength(0);
  });
});

describe("PagerDuty", () => {
  it("uses one incident per alert, and closes it when the problem is gone", async () => {
    await connectionCycle([exhaustion]);
    // Cooldown over: a reminder for the same incident
    await db.update(alerts).set({ lastNotifiedAt: new Date(0) }).where(eq(alerts.monitoredDbId, dbId));
    await connectionCycle([exhaustion]);
    await connectionCycle();
    await connectionCycle();

    const key = `conn_exhaust:${dbId}`;
    expect(events.map((e) => [e.event_action, e.dedup_key, e.routing_key])).toEqual([
      ["trigger", key, "key-1"],
      ["trigger", key, "key-1"],
      ["resolve", key, "key-1"],
    ]);
  });

  it("retries once when PagerDuty is unavailable", async () => {
    await connectionCycle([exhaustion]);
    events = [];
    const replies = [503, 202];
    respond = () => new Response("", { status: replies.shift() });
    await connectionCycle();
    expect(events.map((e) => e.event_action)).toEqual(["resolve", "resolve"]);
  });
});

it("monitoring failure alerts don't include the failed query or its values", () => {
  const err = new DrizzleQueryError("insert into t values ($1)", ["jane@example.com"], new Error("disk full"));
  expect(describeError(err)).toBe("disk full");
});
