import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { db, monitoredDatabases } from "@pgvitals/db";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { config } from "../src/config.js";
import { SETTING_NAMES } from "../src/collector/guc-advisor.js";
import { globalClientPool } from "../src/lib/client-pool.js";
import { encrypt } from "../src/lib/encryption.js";
import gucRoutes from "../src/routes/guc-advisor.js";
import queryRoutes from "../src/routes/queries.js";
import { addMonitoredDb, as, buildApp, createOrg, createUser, orgIds, removeCreatedOrgs } from "./helpers.js";

let app: FastifyInstance;
let before: Set<string>;
let dbId: string;

beforeAll(async () => {
  before = await orgIds();
  app = await buildApp(gucRoutes, queryRoutes);
});
beforeEach(async () => {
  const org = await createOrg("Config");
  await createUser({ orgId: org.id, email: "o@example.com", clerkUserId: "user_owner", role: "owner" });
  dbId = await addMonitoredDb(org.id, TARGET_DB_URL);
});
afterEach(() => removeCreatedOrgs(before));
afterAll(async () => {
  await globalClientPool.closeAll();
  await app.close();
});

const get = async (query = "") => {
  const res = await app.inject({ url: `/api/databases/${dbId}/guc-advice${query}`, headers: as("user_owner") });
  return { status: res.statusCode, body: res.json() };
};
const profile = "?totalRamGb=16&cpuCores=8&diskType=ssd&workloadType=web";

it("shows the real settings first, and advises once the server is known", async () => {
  await db.update(monitoredDatabases).set({ cpuCores: 6 }).where(eq(monitoredDatabases.id, dbId));
  const { body } = await get();
  expect(body).toMatchObject({ host: "self", profile: null, known: { cpuCores: 6, maxConnections: expect.any(Number) } });
  // Every setting exists on a real server
  expect(body.settings).toHaveLength(SETTING_NAMES.length - 2);
  expect(body.settings.every((s: { status: string; recommended: unknown }) => s.status === "unknown" && s.recommended === null)).toBe(true);

  const advised = (await get(profile)).body;
  expect(advised.profile).toMatchObject({ maxConnections: body.known.maxConnections });
  expect(advised.settings.every((s: { status: string }) => s.status !== "unknown")).toBe(true);
  expect(advised.settings.find((s: { name: string }) => s.name === "random_page_cost")).toMatchObject({ current: "4", recommended: "1.1", status: "warning" });
});

it("refuses a wrong profile, and doesn't advise without the real values", async () => {
  expect((await get(profile.replace("16", "abc"))).status).toBe(400);
  await db.update(monitoredDatabases).set({ connectionStringEncrypted: encrypt("postgresql://e2e:e2e@127.0.0.1:1/none", config.encryptionKey) }).where(eq(monitoredDatabases.id, dbId));
  expect(await get(profile)).toMatchObject({ status: 502, body: { error: expect.stringContaining("ECONNREFUSED") } });
});

it("explains a query with example values, and says so", async () => {
  const explain = async (queryText: string, parameters?: object) =>
    (await app.inject({ method: "POST", url: `/api/databases/${dbId}/queries/5/explain`, headers: as("user_owner"), payload: { queryText, parameters } })).json().explain;
  expect((await explain("SELECT * FROM pg_class WHERE relname = $1")).exampleValues).toBe(true);
  expect((await explain("SELECT * FROM pg_class WHERE relname = $1", { $1: "" })).exampleValues).toBe(true);
  expect((await explain("SELECT * FROM pg_class WHERE relname = $1", { $1: "'costs $2'" })).exampleValues).toBe(false);
  expect((await explain("SELECT * FROM pg_class")).exampleValues).toBe(false);
});

it("says who receives a query, and uses only the built-in rules without a key", async () => {
  expect((await app.inject({ url: `/api/databases/${dbId}/queries/ai-provider`, headers: as("user_owner") })).json()).toEqual({ provider: null });
  const res = await app.inject({ method: "POST", url: `/api/databases/${dbId}/queries/ai-optimize`, headers: as("user_owner"), payload: { queryText: "SELECT * FROM a" } });
  expect(res.json()).toMatchObject({ provider: "rules", rewrittenSql: null });
});
