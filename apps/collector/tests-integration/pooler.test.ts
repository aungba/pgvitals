import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { alertRules, alerts, db, monitoredDatabases, poolerSnapshots } from "@pgvitals/db";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { PGBOUNCER_URL, POOLED_DB_URL, TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { evaluateHintsForDb } from "../src/alerting/engine.js";
import { collectPoolerStats } from "../src/collector/pooler-collector.js";
import { config } from "../src/config.js";
import { decrypt } from "../src/lib/encryption.js";
import poolerRoutes from "../src/routes/pooler.js";
import { addMonitoredDb, as, buildApp, createOrg, createUser, log, orgIds, removeCreatedOrgs } from "./helpers.js";

let app: FastifyInstance;
let before: Set<string>;
let dbId: string;

beforeAll(async () => {
  before = await orgIds();
  app = await buildApp(poolerRoutes);
});
beforeEach(async () => {
  const { id: orgId } = await createOrg("Pooler");
  await createUser({ orgId, email: "o@example.com", clerkUserId: "user_owner", role: "owner" });
  await createUser({ orgId, email: "m@example.com", clerkUserId: "user_member", role: "member" });
  dbId = await addMonitoredDb(orgId, TARGET_DB_URL);
});
afterEach(() => removeCreatedOrgs(before));
afterAll(() => app.close());

const send = async (method: "GET" | "POST" | "PUT" | "DELETE", path = "", address?: string, user = "user_owner") => {
  const res = await app.inject({
    method, url: `/api/databases/${dbId}/pooler${path}`, headers: as(user), payload: address === undefined ? undefined : { address },
  });
  return { status: res.statusCode, body: res.json(), text: res.body };
};
const saved = async () =>
  (await db.select().from(monitoredDatabases).where(eq(monitoredDatabases.id, dbId)))[0].pgbouncerConnectionStringEncrypted;

/** Holds the pool's only server connection while `during` runs, with a second client waiting for it. */
async function withWaitingClient(during: () => Promise<void>) {
  const [holder, waiter] = [0, 1].map(() => postgres(POOLED_DB_URL, { max: 1, prepare: false, fetch_types: false }));
  try {
    await holder.begin(async (tx) => {
      await tx`SELECT 1`;
      const waiting = waiter`SELECT 2`.execute();
      await new Promise((r) => setTimeout(r, 1200));
      await during();
      return () => waiting;
    }).then((waiting) => (waiting as unknown as () => Promise<unknown>)());
  } finally {
    await Promise.all([holder.end(), waiter.end()]);
  }
}

it("can be tested, saved, and removed again", async () => {
  expect((await send("GET")).body).toEqual({ configured: false, access: "edit", checkedAt: null, error: null, pools: [] });

  expect((await send("POST", "/test", PGBOUNCER_URL)).status).toBe(200);
  expect(await saved()).toBeNull();

  expect((await send("PUT", "", ` ${PGBOUNCER_URL} `)).status).toBe(200);
  expect(await saved()).not.toContain("e2e:e2e");
  expect(decrypt((await saved())!, config.encryptionKey)).toBe(PGBOUNCER_URL);
  const { body, text } = await send("GET");
  expect(body).toMatchObject({ configured: true, error: null });
  expect(body.checkedAt).not.toBeNull();
  expect(text).not.toContain("55444");

  expect((await send("DELETE")).status).toBe(200);
  expect(await saved()).toBeNull();
  expect((await send("GET")).body).toMatchObject({ configured: false, checkedAt: null, pools: [] });
  expect(await db.select().from(poolerSnapshots).where(eq(poolerSnapshots.monitoredDbId, dbId))).toEqual([]);
});

it.each([
  ["another database", TARGET_DB_URL, /must end in \/pgbouncer/],
  ["a server that isn't PgBouncer", TARGET_DB_URL.replace(/[^/]*$/, "pgbouncer"), /can't be read/],
  ["a wrong password", PGBOUNCER_URL.replace("e2e:e2e", "e2e:hunter2"), /can't be read/],
  ["nothing", "", /Enter the address/],
])("doesn't save %s", async (_name, address, message) => {
  const { status, body, text } = await send("PUT", "", address);
  expect(status).toBe(400);
  expect(body.error).toMatch(message);
  expect(text).not.toContain("hunter2");
  expect(await saved()).toBeNull();
});

it("can be seen but not changed by members", async () => {
  await send("PUT", "", PGBOUNCER_URL);
  expect((await send("GET", "", undefined, "user_member")).body).toMatchObject({ configured: true, access: "view" });
  for (const [method, path] of [["POST", "/test"], ["PUT", ""], ["DELETE", ""]] as const) {
    expect((await send(method, path, method === "DELETE" ? undefined : PGBOUNCER_URL, "user_member")).status).toBe(403);
  }
  expect(await saved()).not.toBeNull();
});

it("shows and alerts about clients that wait, and only while they do", async () => {
  await send("PUT", "", PGBOUNCER_URL);
  await db.insert(alertRules).values({ monitoredDbId: dbId, alertType: "pool_exhaustion", thresholdValue: 1 });
  const check = async () => evaluateHintsForDb(dbId, (await collectPoolerStats(dbId, log))!, log, { source: "pooler" });
  const open = async () => (await db.select().from(alerts).where(eq(alerts.monitoredDbId, dbId))).filter((a) => !a.resolvedAt);

  await withWaitingClient(async () => {
    await check();
    const { body } = await send("GET");
    expect(body.pools).toEqual([
      { poolName: "e2e_target", userName: "e2e", clActive: 1, clWaiting: 1, svActive: 1, svIdle: 0, maxWaitMs: expect.any(Number) },
    ]);
    expect(body.pools[0].maxWaitMs).toBeGreaterThan(1000);
    expect(await open()).toHaveLength(1);
  });
  await check();
  expect(await open()).toHaveLength(0);

  const { history } = (await send("GET", "/history")).body;
  expect(Math.max(...history.map((h: { clWaiting: number }) => h.clWaiting))).toBe(1);
});

it("says why the last check failed, and keeps what the check before found", async () => {
  await send("PUT", "", PGBOUNCER_URL);
  const { checkedAt } = (await send("GET")).body;
  await db.update(monitoredDatabases).set({
    pgbouncerConnectionStringEncrypted: (await import("../src/lib/encryption.js")).encrypt("postgresql://e2e:e2e@127.0.0.1:1/pgbouncer", config.encryptionKey),
  }).where(eq(monitoredDatabases.id, dbId));
  expect(await collectPoolerStats(dbId, log)).toBeNull();
  expect((await send("GET")).body).toMatchObject({ configured: true, checkedAt, error: expect.stringContaining("ECONNREFUSED") });
});
