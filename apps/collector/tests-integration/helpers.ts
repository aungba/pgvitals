import Fastify, { type FastifyInstance, type FastifyPluginAsync } from "fastify";
import { inArray } from "drizzle-orm";
import { db, monitoredDatabases, organizations, users } from "@pgvitals/db";
import { vi } from "vitest";
import { config } from "../src/config.js";
import { encrypt } from "../src/lib/encryption.js";
import { clerkEmails } from "./clerk-fake.js";

export const as = (sub: string, claims: Record<string, string> = {}) => ({
  authorization: `Bearer ${JSON.stringify({ sub, ...claims })}`,
});

/** Every route added by `buildApp`, as "GET /path". */
export const registeredRoutes = new Set<string>();

export async function buildApp(...routes: FastifyPluginAsync[]): Promise<FastifyInstance> {
  const app = Fastify();
  app.addHook("onRoute", ({ method, url }) => {
    for (const m of [method].flat()) if (m !== "HEAD" && m !== "OPTIONS") registeredRoutes.add(`${m} ${url}`);
  });
  for (const route of routes) await app.register(route);
  return app;
}

export async function createOrg(name: string, values: Partial<typeof organizations.$inferInsert> = {}) {
  const [org] = await db.insert(organizations).values({ name, planTier: "team", ...values }).returning();
  return org;
}

export async function createUser(values: typeof users.$inferInsert) {
  const [user] = await db.insert(users).values(values).returning();
  return user;
}

export async function addMonitoredDb(orgId: string, url: string, pgbouncer = false): Promise<string> {
  const encrypted = encrypt(url, config.encryptionKey);
  const [row] = await db
    .insert(monitoredDatabases)
    .values({
      orgId,
      name: "test-db",
      environment: "development",
      connectionStringEncrypted: encrypted,
      pgbouncerConnectionStringEncrypted: pgbouncer ? encrypted : null,
    })
    .returning();
  return row.id;
}

/** The browser tests sign in as the first organization, so leave none behind. */
export async function removeCreatedOrgs(before: Set<string>) {
  const all = await db.select({ id: organizations.id }).from(organizations);
  const extra = all.map((o) => o.id).filter((id) => !before.has(id));
  if (extra.length) await db.delete(organizations).where(inArray(organizations.id, extra));
  clerkEmails.clear();
}

export async function orgIds() {
  return new Set((await db.select({ id: organizations.id }).from(organizations)).map((o) => o.id));
}

export const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;
