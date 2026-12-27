import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { db, rootCauseHints, snapshots } from "@pgvitals/db";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import monitoringRoutes from "../src/routes/monitoring.js";
import { addMonitoredDb, as, buildApp, createOrg, createUser, orgIds, removeCreatedOrgs } from "./helpers.js";

let app: FastifyInstance;
let before: Set<string>;
let dbId: string;
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);

beforeAll(async () => {
  before = await orgIds();
  app = await buildApp(monitoringRoutes);
});
beforeEach(async () => {
  const org = await createOrg("Hints");
  await createUser({ orgId: org.id, email: "o@example.com", clerkUserId: "user_owner", role: "owner" });
  dbId = await addMonitoredDb(org.id, TARGET_DB_URL);
});
afterEach(() => removeCreatedOrgs(before));
afterAll(() => app.close());

const hint = (ruleType: string, metadata: object, detectedAt: Date, values: { severity?: string; snapshotId?: string } = {}) =>
  ({ monitoredDbId: dbId, snapshotId: randomUUID(), ruleType, severity: "warning", title: "T", description: "D", metadata, detectedAt, ...values });
const get = async (from = ago(86_400), user = "user_owner") => {
  const res = await app.inject({ url: `/api/databases/${dbId}/hints?from=${encodeURIComponent(from.toISOString())}`, headers: as(user) });
  return { status: res.statusCode, body: res.json() };
};

it("shows a problem that many checks saw once, and separates it from others", async () => {
  // One clock for all rows, so that differences are exact
  const now = Date.now();
  const ago = (seconds: number) => new Date(now - seconds * 1000);
  const [snapshot] = await db.insert(snapshots).values({ monitoredDbId: dbId, timestamp: ago(2), connectionCount: 1, activeCount: 0, idleCount: 1, idleInTxnCount: 0, maxConnections: 100 } as never).returning();
  const idle = (pid: number, seconds: number, extra = {}) => hint("idle_in_transaction_long", { pid, application_name: "api", duration_seconds: 9000 - seconds }, ago(seconds), extra);
  await db.insert(rootCauseHints).values([
    // An hour, every 10 seconds
    ...Array.from({ length: 360 }, (_, i) => idle(41, 2 + i * 10, i === 0 ? { snapshotId: snapshot.id } : i === 200 ? { severity: "critical" } : {})),
    // The same process number, hours earlier
    idle(41, 20_000), idle(41, 20_010),
    idle(42, 3000),
    // The number of connections changes, the problem doesn't
    ...[1, 2, 3].map((i) => hint("connection_hog", { application_name: "worker", connection_count: i }, ago(500 + i * 60))),
    hint("connection_hog", { application_name: "web" }, ago(500)),
  ]);

  const { body } = await get();
  expect(body.complete).toBe(true);
  expect(body.incidents).toHaveLength(5);
  expect(body.incidents[0]).toMatchObject({ type: "idle_in_transaction", severity: "critical", checks: 360, ongoing: true, details: { pid: 41, duration_seconds: 8998 } });
  expect(Date.parse(body.incidents[0].lastSeen) - Date.parse(body.incidents[0].firstSeen)).toBe(3_590_000);
  expect(body.incidents.slice(1).every((i: { ongoing: boolean }) => !i.ongoing)).toBe(true);
  expect(body.incidents.filter((i: { type: string }) => i.type === "connection_hog").map((i: { checks: number }) => i.checks).sort()).toEqual([1, 3]);
  expect((await get(ago(4000))).body.incidents).toHaveLength(4);
});

it("needs a period, and hides other organizations", async () => {
  expect((await app.inject({ url: `/api/databases/${dbId}/hints`, headers: as("user_owner") })).statusCode).toBe(400);
  const other = await createOrg("Other");
  await createUser({ orgId: other.id, email: "x@example.com", clerkUserId: "user_other", role: "owner" });
  expect((await get(ago(100), "user_other")).status).toBe(404);
  expect((await get()).body).toEqual({ incidents: [], complete: true, checkedAt: null });
});
