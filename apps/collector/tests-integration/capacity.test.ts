import { and, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alertRules, alerts, db, monitoredDatabases, snapshots } from "@pgvitals/db";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { evaluateAlerts, evaluateHintsForDb } from "../src/alerting/engine.js";
import type { AlertType } from "../src/alerting/fingerprint.js";
import { collectSnapshot } from "../src/collector/connection-collector.js";
import { evaluateRules } from "../src/collector/rules-engine.js";
import { failureHints } from "../src/collector/scheduler.js";
import { globalClientPool } from "../src/lib/client-pool.js";
import alertRoutes from "../src/routes/alerts.js";
import databaseRoutes from "../src/routes/databases.js";
import monitoringRoutes from "../src/routes/monitoring.js";
import { addMonitoredDb, as, buildApp, createOrg, createUser, log, orgIds, removeCreatedOrgs } from "./helpers.js";

const MAX_CONNECTIONS = 37;
let before: Set<string>;
let app: FastifyInstance;
let dbId: string;
let headers: Record<string, string>;
let clients: postgres.Sql[] = [];
const admin = postgres(TARGET_DB_URL, { max: 1 });

const urlFor = (database: string) => {
  const url = new URL(TARGET_DB_URL);
  url.pathname = `/${database}`;
  return url.href;
};

/** Opens connections and leaves them idle. Closed after each test. */
async function hold(count: number, database = "e2e_target") {
  const opened = Array.from({ length: count }, () => postgres(urlFor(database), { max: 1 }));
  clients.push(...opened);
  await Promise.all(opened.map((c) => c`SELECT 1`));
  return opened;
}
const addRule = (alertType: AlertType, thresholdValue: number) =>
  db.insert(alertRules).values({ monitoredDbId: dbId, alertType, thresholdValue });
const open = () =>
  db.select().from(alerts).where(and(eq(alerts.monitoredDbId, dbId), isNull(alerts.resolvedAt)));
/** What the scheduler does. */
async function check() {
  const result = await collectSnapshot(dbId, log);
  const hints = await evaluateRules(result, log);
  await evaluateAlerts(result, hints, log);
  return { result, hints, types: hints.map((h) => h.ruleType) };
}

beforeAll(async () => {
  before = await orgIds();
  app = await buildApp(alertRoutes, databaseRoutes, monitoringRoutes);
});
beforeEach(async () => {
  const org = await createOrg("Capacity");
  await createUser({ orgId: org.id, email: `${org.id}@example.com`, clerkUserId: `user_${org.id}`, role: "owner" });
  dbId = await addMonitoredDb(org.id, TARGET_DB_URL);
  headers = as(`user_${org.id}`);
});
afterEach(async () => {
  // Stop busy sessions; closing a client waits for its query
  await admin`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE state = 'active' AND pid <> pg_backend_pid() AND query ~ '^(DO|SELECT pg_sleep)'`;
  await Promise.all(clients.map((c) => c.end({ timeout: 1 })));
  clients = [];
});
afterAll(async () => {
  await app.close();
  await removeCreatedOrgs(before);
  await globalClientPool.closeAll();
  await admin.end();
});

describe("connection limit", () => {
  it("counts connections to every database on the server", async () => {
    await hold(31, "postgres");
    await addRule("connection_exhaustion", 80);
    const { result, hints } = await check();

    expect(result.aggregates.serverConnectionCount - result.aggregates.connectionCount).toBe(31);
    expect(hints.find((h) => h.ruleType === "connection_exhaustion")?.description).toContain("postgres: 31");
    expect((await open()).map((a) => a.alertType)).toEqual(["connection_exhaustion"]);

    const { utilization } = (await app.inject({ url: `/api/databases/${dbId}/overview`, headers })).json();
    expect(utilization.connectionCount).toBe(result.aggregates.serverConnectionCount);
    expect(utilization.percent).toBe(Math.round((utilization.connectionCount / MAX_CONNECTIONS) * 100));
  });

  it("shows older snapshots, which only counted one database", async () => {
    await db.insert(snapshots).values({
      monitoredDbId: dbId, connectionCount: 5, activeCount: 1, idleCount: 4, idleInTxnCount: 0, maxConnections: 50,
    });
    const { utilization } = (await app.inject({ url: `/api/databases/${dbId}/overview`, headers })).json();
    expect(utilization).toEqual({ percent: 10, connectionCount: 5, maxConnections: 50 });
  });

  it("alerts at once when the server is full and refuses new connections", async () => {
    await addRule("connection_exhaustion", 90);
    await addRule("monitoring_failure", 3);
    // Keep opening until the server says no
    let refused: unknown;
    while (!refused) await hold(1).catch((err) => (refused = err));

    await globalClientPool.closeAll(); // a kept connection would still work
    // closeAll freed the collector's own slots, so fill those too
    refused = undefined;
    while (!refused) await hold(1).catch((err) => (refused = err));

    const err = await collectSnapshot(dbId, log).then(() => null, (e) => e);
    expect(err).toMatchObject({ code: "53300" });
    await evaluateHintsForDb(dbId, failureHints({ monitoredDbId: dbId, dbName: "test-db" }, 1, err), log);
    expect((await open()).map((a) => a.alertType)).toEqual(["connection_exhaustion"]);

    await Promise.all(clients.map((c) => c.end()));
    clients = [];
    await check();
    expect(await open()).toEqual([]);
  });

  it("doesn't call the server full when only this role or database is limited", () => {
    const err = Object.assign(new Error('too many connections for role "monitor"'), { code: "53300" });
    expect(failureHints({ monitoredDbId: dbId, dbName: "x" }, 1, err).map((h) => h.ruleType)).toEqual(["monitoring_failure"]);
  });
});

describe("alert thresholds", () => {
  it("below the default, alert earlier", async () => {
    await hold(14);
    expect((await check()).types).not.toContain("connection_exhaustion");
    await addRule("connection_exhaustion", 30);
    const { hints } = await check();
    expect(hints.find((h) => h.ruleType === "connection_exhaustion")?.severity).toBe("warning");
    expect(await open()).toHaveLength(1);
  });

  it("above the default, still show the hint but don't alert", async () => {
    await hold(31);
    await addRule("connection_exhaustion", 100);
    expect((await check()).types).toContain("connection_exhaustion");
    expect(await open()).toEqual([]);
  });

  it("apply to durations", async () => {
    const [client] = await hold(1);
    await client.unsafe("BEGIN");
    await client`SELECT 1`;
    await expect
      .poll(async () => {
        await db.delete(alertRules).where(eq(alertRules.monitoredDbId, dbId));
        await addRule("idle_in_transaction", 1);
        return (await check()).types;
      }, { timeout: 5_000 })
      .toContain("idle_in_transaction_long");
    expect(await open()).toHaveLength(1);

    await db.update(alertRules).set({ thresholdValue: 60 }).where(eq(alertRules.monitoredDbId, dbId));
    await check();
    expect(await open()).toEqual([]);
    await client.unsafe("ROLLBACK");
  });

  it("need enough new connections, not only a high percentage", async () => {
    await addRule("connection_spike", 50);
    const spikes = async (before: number) => {
      await db.delete(snapshots).where(eq(snapshots.monitoredDbId, dbId));
      await db.insert(snapshots).values({
        monitoredDbId: dbId, timestamp: new Date(Date.now() - 10_000), connectionCount: before, activeCount: 1, idleCount: 0, idleInTxnCount: 0, maxConnections: 50,
      });
      const { result, types } = await check();
      return { more: result.aggregates.connectionCount - before, found: types.includes("connection_spike") };
    };
    await hold(12);
    expect(await spikes(1)).toMatchObject({ found: true });
    const few = await spikes(5);
    expect(few.more).toBeLessThan(10);
    expect(few.found).toBe(false);
  });

  it("decide how many failed checks make a monitoring failure", async () => {
    await addRule("monitoring_failure", 3);
    const fail = (count: number) =>
      evaluateHintsForDb(dbId, failureHints({ monitoredDbId: dbId, dbName: "x" }, count, new Error("timeout")), log);
    await fail(1);
    await fail(2);
    expect(await open()).toEqual([]);
    await fail(3);
    expect(await open()).toHaveLength(1);
  });

  it("must make sense", async () => {
    const save = (alertType: string, thresholdValue: unknown) =>
      app.inject({ method: "POST", url: `/api/databases/${dbId}/alert-rules`, headers, payload: { alertType, thresholdValue } });
    expect((await save("connection_exhaustion", 0)).statusCode).toBe(400);
    expect((await save("connection_exhaustion", 101)).statusCode).toBe(400);
    expect((await save("connection_exhaustion", 60.5)).statusCode).toBe(400);
    expect((await save("connection_spike", 200)).statusCode).toBe(201);

    const saved = await save("connection_exhaustion", 60);
    expect(saved.statusCode).toBe(201);
    const update = (thresholdValue: number) =>
      app.inject({
        method: "PUT", url: `/api/databases/${dbId}/alert-rules/${saved.json().rule.id}`, headers, payload: { thresholdValue },
      });
    expect((await update(101)).statusCode).toBe(400);
    expect((await update(90)).statusCode).toBe(200);
  });
});

describe("CPU pressure", () => {
  const setCores = (cpuCores: unknown) =>
    app.inject({ method: "PATCH", url: `/api/databases/${dbId}`, headers, payload: { cpuCores } });
  /** Uses CPU, without waiting for anything, until the client is closed. */
  async function burn(count: number) {
    const busy = await hold(count);
    for (const c of busy) {
      c.unsafe("DO $$ BEGIN WHILE clock_timestamp() < now() + interval '6 seconds' LOOP END LOOP; END $$").catch(() => {});
    }
    await expect
      .poll(async () => (await collectSnapshot(dbId, log)).aggregates.onCpuCount, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(count);
    await db.delete(snapshots).where(eq(snapshots.monitoredDbId, dbId));
  }
  const checks = async (count: number) => {
    let last = await check();
    for (let i = 1; i < count; i++) last = await check();
    return last;
  };

  it("alerts after six busy checks, and says which query it is", async () => {
    expect((await setCores(2)).statusCode).toBe(200);
    await addRule("cpu_pressure", 100);
    await burn(3);
    expect((await checks(5)).types).not.toContain("cpu_pressure");
    const { hints } = await check();
    const hint = hints.find((h) => h.ruleType === "cpu_pressure");
    expect(hint?.metadata).toMatchObject({ cpu_cores: 2 });
    expect(hint?.description).toMatch(/Most common right now: "DO .*\(3x, /);
    expect((await open()).map((a) => a.alertType)).toEqual(["cpu_pressure"]);
  });

  it("ignores busy sessions that fit in the cores", async () => {
    await setCores(16);
    await burn(2);
    expect((await checks(6)).types).not.toContain("cpu_pressure");
  });

  it("ignores sessions that are waiting", async () => {
    await setCores(1);
    const waiting = await hold(3);
    for (const c of waiting) c`SELECT pg_sleep(3)`.catch(() => {});
    await expect.poll(async () => (await check()).result.aggregates.activeCount).toBeGreaterThanOrEqual(3);
    expect((await checks(6)).types).not.toContain("cpu_pressure");
  });

  it("stays off until the cores are known", async () => {
    await burn(3);
    expect((await checks(6)).types).not.toContain("cpu_pressure");
    for (const bad of [0, 1.5, "4", undefined]) expect((await setCores(bad)).statusCode).toBe(400);
    expect((await setCores(null)).statusCode).toBe(200);
    const [row] = await db.select().from(monitoredDatabases).where(eq(monitoredDatabases.id, dbId));
    expect(row.cpuCores).toBeNull();
  });
});
