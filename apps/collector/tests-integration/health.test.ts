import { execFileSync } from "node:child_process";
import { desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import {
  db, dbHealthSnapshots, monitoredDatabases, replicationSlotSnapshots, replicationSnapshots, tableBloatStats, tableSizeHistory,
} from "@pgvitals/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { APP_DB_URL, TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { collectReplicationLag } from "../src/collector/replication-collector.js";
import { collectReplicationSlots } from "../src/collector/replication-slot-collector.js";
import { collectVacuumHealth } from "../src/collector/vacuum-health-collector.js";
import { globalClientPool } from "../src/lib/client-pool.js";
import { encrypt } from "../src/lib/encryption.js";
import { config } from "../src/config.js";
import healthRoutes from "../src/routes/health.js";
import replicationRoutes from "../src/routes/replication.js";
import { addMonitoredDb, as, buildApp, createOrg, createUser, log, orgIds, removeCreatedOrgs } from "./helpers.js";

const target = postgres(TARGET_DB_URL, { max: 1, onnotice: () => {} });
let app: FastifyInstance;
let before: Set<string>;
let orgId: string;
let dbId: string;

beforeAll(async () => {
  before = await orgIds();
  app = await buildApp(healthRoutes, replicationRoutes);
  // The same table name in two schemas, and one that autovacuum never touches
  await target.unsafe(`
    DROP SCHEMA IF EXISTS health_a CASCADE; CREATE SCHEMA health_a;
    DROP SCHEMA IF EXISTS health_b CASCADE; CREATE SCHEMA health_b;
    CREATE TABLE health_a.items (id int PRIMARY KEY, note text) WITH (autovacuum_enabled = false);
    CREATE TABLE health_b.items (id int PRIMARY KEY);
    INSERT INTO health_a.items SELECT i, 'note' FROM generate_series(1, 20000) i;
    INSERT INTO health_b.items VALUES (1);
    ANALYZE health_a.items;
    DELETE FROM health_a.items WHERE id <= 15000`);
  await target`SELECT pg_stat_force_next_flush()`;
});
beforeEach(async () => {
  orgId = (await createOrg("Health")).id;
  await createUser({ orgId, email: "o@example.com", clerkUserId: "user_owner", role: "owner" });
  dbId = await addMonitoredDb(orgId, TARGET_DB_URL);
});
afterEach(() => removeCreatedOrgs(before));
afterAll(async () => {
  await target.unsafe("DROP SCHEMA health_a CASCADE; DROP SCHEMA health_b CASCADE");
  await target.end();
  await globalClientPool.closeAll();
  await app.close();
});

const get = async (path: string) => {
  const res = await app.inject({ url: `/api/databases/${dbId}/${path}`, headers: as("user_owner") });
  return { status: res.statusCode, body: res.json() };
};
const pointAt = (url: string) =>
  db.update(monitoredDatabases).set({ connectionStringEncrypted: encrypt(url, config.encryptionKey) }).where(eq(monitoredDatabases.id, dbId));

it("tells tables with the same name in two schemas apart", async () => {
  await collectVacuumHealth(dbId, log);
  const { tables } = (await get("vacuum-stats")).body;
  const items = (schema: string) => tables.find((t: { schemaName: string; tableName: string }) => t.schemaName === schema && t.tableName === "items");
  expect(items("health_a")).toMatchObject({ nLiveTup: 5000, nDeadTup: 15000, deadTupRatio: 75 });
  expect(items("health_a").estimatedBloatPct).toBeGreaterThan(50);
  expect(items("health_b")).toMatchObject({ nLiveTup: 1, nDeadTup: 0 });
  expect(items("health_b").hotUpdateRatio).toBeNull(); // no updates, so there is no share

  // Two days ago only one of them was smaller
  const h = tableSizeHistory;
  await db.delete(h).where(eq(h.monitoredDbId, dbId));
  const old = { monitoredDbId: dbId, capturedAt: new Date(Date.now() - 2 * 86_400_000), tableName: "items" };
  await db.insert(h).values([
    { ...old, schemaName: "health_a", totalSizeBytes: 0 },
    { ...old, schemaName: "health_b", totalSizeBytes: 9_000_000 },
  ]);
  await collectVacuumHealth(dbId, log);
  const growth = (await get("disk-growth")).body;
  const rate = (schema: string) =>
    growth.tables.find((t: { schemaName: string; tableName: string }) => t.schemaName === schema && t.tableName === "items").growthRateBytesPerDay;
  expect(rate("health_a")).toBeGreaterThan(0);
  expect(rate("health_b")).toBeLessThan(0);
  expect(growth.history.filter((p: { tableName: string }) => p.tableName === "items")).toHaveLength(4);
});

it("measures checkpoints, WAL speed, archiving and transaction IDs", async () => {
  await collectVacuumHealth(dbId, log);
  await target.unsafe("CREATE TABLE health_a.filler AS SELECT repeat('x', 1000) FROM generate_series(1, 5000); CHECKPOINT; SELECT pg_switch_wal()");
  await target`SELECT pg_stat_force_next_flush()`;
  await collectVacuumHealth(dbId, log);

  const { current, history, day } = (await get("health")).body;
  expect(history).toHaveLength(2);
  expect(current.walVelocityMbPerMin).toBeGreaterThan(1);
  expect(current).toMatchObject({ archiveEnabled: false, archiveFailing: false, failedWalCount: 0 });
  expect(current.xidPercentUsed).toBeLessThan(1);
  expect(current.checkpointWriteTime).not.toBeNull();
  expect(day.checkpointsRequested).toBeGreaterThanOrEqual(1);
  expect(day.commits).toBeGreaterThan(0);
  expect(day.deadlocks).toBe(0);
});

it("keeps TimescaleDB's own tables out of the list", async () => {
  await pointAt(APP_DB_URL);
  await collectVacuumHealth(dbId, log);
  const rows = await db.select().from(tableBloatStats).where(eq(tableBloatStats.monitoredDbId, dbId));
  expect(rows.map((r) => r.tableName)).toContain("organizations");
  expect(rows.filter((r) => r.tableName.startsWith("_hyper_") || r.schemaName.startsWith("_timescaledb"))).toEqual([]);
  expect((await db.select().from(dbHealthSnapshots).where(eq(dbHealthSnapshots.monitoredDbId, dbId))).length).toBe(1);
});

it("shows what autovacuum does, and the tables that wait for it", async () => {
  const { status, body } = await get("autovacuum/starvation");
  expect(status).toBe(200);
  expect(body).toMatchObject({ enabled: true, maxWorkers: 3, running: expect.any(Array) });
  expect(body.waiting[0]).toMatchObject({
    schemaName: "health_a", tableName: "items", deadTuples: 15000, startsAt: 50 + 0.2 * 20000, disabled: true, lastVacuum: null,
  });

  const xid = (await get("xid-per-table")).body;
  expect(xid.freezeMaxAge).toBe(200_000_000);
  expect(xid.tables[0].xidPercent).toBeLessThan(1);
});

it("says so when it may not see the workers", async () => {
  await target.unsafe("DROP ROLE IF EXISTS health_plain; CREATE ROLE health_plain LOGIN PASSWORD 'plain'");
  try {
    await pointAt(TARGET_DB_URL.replace("e2e:e2e", "health_plain:plain"));
    expect((await get("autovacuum/starvation")).body).toMatchObject({ enabled: true, running: null });
  } finally {
    await globalClientPool.closeAll();
    await target.unsafe("DROP ROLE health_plain");
  }
});

it("fails instead of answering with zeros when the database can't be reached", async () => {
  await pointAt("postgresql://e2e:e2e@127.0.0.1:1/none");
  expect((await get("autovacuum/starvation")).status).toBe(502);
  expect((await get("xid-per-table")).status).toBe(502);
});

it("needs a paid plan", async () => {
  const free = (await createOrg("Free", { planTier: "free" })).id;
  await createUser({ orgId: free, email: "f@example.com", clerkUserId: "user_free", role: "owner" });
  const freeDb = await addMonitoredDb(free, TARGET_DB_URL);
  const res = await app.inject({ url: `/api/databases/${freeDb}/health`, headers: as("user_free") });
  expect(res.statusCode).toBe(403);
  expect(res.json().code).toBe("FEATURE_NOT_AVAILABLE");
});

describe("replication", () => {
  it("lists only the slots of the last check", async () => {
    await target`SELECT pg_create_physical_replication_slot('health_slot', true)`;
    try {
      await collectReplicationSlots(dbId, log);
      expect((await get("replication/slots")).body).toMatchObject({
        error: null,
        slots: [{ slotName: "health_slot", active: false, slotType: "physical" }],
      });
    } finally {
      await target`SELECT pg_drop_replication_slot('health_slot')`;
    }
    await collectReplicationSlots(dbId, log);
    const { body } = await get("replication/slots");
    expect(body).toMatchObject({ error: null, slots: [] });
    expect(body.capturedAt).not.toBeNull();
    // It is still in the history
    expect(await db.select().from(replicationSlotSnapshots).where(eq(replicationSlotSnapshots.monitoredDbId, dbId))).toHaveLength(1);
  });

  it("doesn't call a backup receiver late because it never replays", async () => {
    const run = (...command: string[]) => execFileSync("docker", ["exec", "pgvitals-e2e-target-db-1", ...command]);
    // One reports what it flushed, the other only what it wrote
    const receive = (name: string, options = "") =>
      run("sh", "-c", `mkdir -p /tmp/${name} && (pg_receivewal -D /tmp/${name} ${options} -d 'host=127.0.0.1 user=e2e password=e2e application_name=${name}' >/dev/null 2>&1 &)`);
    receive("flushes", "--synchronous");
    receive("writes");
    try {
      const late = () => target<{ name: string; lag: number }[]>`
        SELECT application_name AS name, extract(epoch FROM replay_lag)::float8 AS lag FROM pg_stat_replication`;
      // PostgreSQL itself says that both are behind, and more every second
      await expect.poll(async () => {
        await target`SELECT pg_logical_emit_message(false, 'e2e', 'noise')`;
        await target`SELECT pg_switch_wal()`;
        return (await late()).filter((r) => r.lag > 3).length;
      }, { timeout: 40_000, interval: 1000 }).toBe(2);

      await collectReplicationLag(dbId, log);
      const { replicas } = (await get("replication")).body;
      expect(replicas.map((r: { replicaName: string }) => r.replicaName).sort()).toEqual(["flushes", "writes"]);
      for (const r of replicas) {
        expect(r.timeLagSeconds ?? 0).toBeLessThan(2);
        expect(r.replayLagMs).toBeNull();
      }
    } finally {
      run("pkill", "pg_receivewal");
      await expect.poll(async () => (await target`SELECT 1 FROM pg_stat_replication`).length, { timeout: 10_000 }).toBe(0);
      run("rm", "-rf", "/tmp/flushes", "/tmp/writes");
    }
  }, 60_000);

  it("no longer lists a replica that is gone, and says when a check failed", async () => {
    expect((await get("replication")).body).toEqual({ replicas: [], capturedAt: null, error: null });
    const r = replicationSnapshots;
    await db.insert(r).values({ monitoredDbId: dbId, replicaName: "gone", replicationState: "streaming", byteLag: 5, timeLagSeconds: 2 });
    await collectReplicationLag(dbId, log);
    const { body } = await get("replication");
    expect(body).toMatchObject({ replicas: [], error: null });
    expect((await get("replication/history")).body.history).toEqual([
      { capturedAt: expect.any(String), replicaName: "gone", byteLag: 5, timeLagSeconds: 2 },
    ]);

    await pointAt("postgresql://e2e:e2e@127.0.0.1:1/none");
    await collectReplicationLag(dbId, log);
    expect((await get("replication")).body).toMatchObject({ capturedAt: body.capturedAt, error: expect.stringContaining("ECONNREFUSED") });
    expect(await db.select().from(r).where(eq(r.monitoredDbId, dbId)).orderBy(desc(r.capturedAt))).toHaveLength(1);
  });
});
