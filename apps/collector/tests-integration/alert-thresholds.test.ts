import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { alertRules, alerts, db } from "@pgvitals/db";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { evaluateHintsForDb } from "../src/alerting/engine.js";
import type { AlertSource, AlertType } from "../src/alerting/fingerprint.js";
import { collectReplicationLag } from "../src/collector/replication-collector.js";
import { collectReplicationSlots } from "../src/collector/replication-slot-collector.js";
import { evaluateRules, type GeneratedHint } from "../src/collector/rules-engine.js";
import { addMonitoredDb, createOrg, log, orgIds, removeCreatedOrgs } from "./helpers.js";

// The test stack has no replica and no gigabytes of WAL, so replace what the server answers
let rows: object[] = [];
vi.mock("../src/lib/safe-query.js", async (original) => ({
  ...(await original<object>()),
  safeQuery: async () => rows,
}));

let before: Set<string>;
let orgId: string;
let dbId: string;
beforeAll(async () => {
  before = await orgIds();
  orgId = (await createOrg("Thresholds")).id;
});
beforeEach(async () => void (dbId = await addMonitoredDb(orgId, TARGET_DB_URL)));
afterAll(() => removeCreatedOrgs(before));

const lag = async (seconds: number, state = "streaming") => {
  rows = [{ application_name: "r1", client_addr: null, state, byte_lag: "0", replay_lag_ms: String(seconds * 1000), lag_ms: String(seconds * 1000) }];
  return (await collectReplicationLag(dbId, log))!;
};
const wal = async (mb: number, wal_status = "extended") => {
  rows = [{ slot_name: "s1", plugin: null, slot_type: "physical", active: true, wal_status, retained_bytes: mb * 1024 * 1024 }];
  return (await collectReplicationSlots(dbId, log))!;
};
const queue = async (blocked: number) =>
  (
    await evaluateRules(
      {
        monitoredDbId: dbId, snapshotId: randomUUID(), sessions: [], serverUsage: [], databaseName: "x", cpuCores: null,
        blockingPairs: Array.from({ length: blocked }, (_, i) => ({ blocked_pid: 100 + i, blocking_pid: 1 })),
        aggregates: { connectionCount: 1, serverConnectionCount: 1, maxConnections: 100, onCpuCount: 0 },
      } as never,
      log
    )
  ).filter((h) => h.ruleType === "lock_queue_storm");

/** Returns whether an alert is open after the check. */
async function alertsWith(type: AlertType, source: AlertSource, threshold: number, hints: () => Promise<GeneratedHint[]>) {
  await db.delete(alertRules).where(eq(alertRules.monitoredDbId, dbId));
  await db.insert(alertRules).values({ monitoredDbId: dbId, alertType: type, thresholdValue: threshold });
  await evaluateHintsForDb(dbId, await hints(), log, { source });
  return (
    (await db.select().from(alerts)
      .where(and(eq(alerts.monitoredDbId, dbId), eq(alerts.alertType, type), isNull(alerts.resolvedAt)))).length > 0
  );
}

it("replication lag alerts from the saved number of seconds", async () => {
  const at = (threshold: number, seconds: number, state?: string) =>
    alertsWith("replication_lag", "replication", threshold, () => lag(seconds, state));
  expect(await at(30, 29)).toBe(false);
  expect(await at(30, 30)).toBe(true);
  expect(await at(10, 12)).toBe(true);
  expect(await at(300, 200)).toBe(false);
  // A replica that isn't streaming has no useful lag
  expect(await at(300, 0, "backup")).toBe(true);
});

it("WAL retention alerts from the saved number of megabytes", async () => {
  const at = (threshold: number, mb: number, status?: string) =>
    alertsWith("wal_retention_risk", "slots", threshold, () => wal(mb, status));
  expect(await at(250, 249)).toBe(false);
  expect(await at(250, 250)).toBe(true);
  expect(await at(50, 60)).toBe(true);
  expect(await at(5000, 2000)).toBe(false);
  // The slot is already broken or about to be
  expect(await at(5000, 1, "lost")).toBe(true);
});

it("lock queues alert from the saved number of sessions, and still show as a hint from 2", async () => {
  const at = (threshold: number, blocked: number) =>
    alertsWith("lock_queue_storm", "connections", threshold, () => queue(blocked));
  expect(await at(5, 4)).toBe(false);
  expect(await at(5, 5)).toBe(true);
  expect(await at(2, 2)).toBe(true);
  expect(await queue(2)).toHaveLength(1);
  expect(await queue(1)).toHaveLength(0);
});
