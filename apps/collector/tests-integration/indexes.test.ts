import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import postgres from "postgres";
import { db, indexRecommendations, monitoredDatabases } from "@pgvitals/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TARGET_DB_URL } from "../../web/e2e-fullstack/env.mjs";
import { config } from "../src/config.js";
import { analyzeIndexes } from "../src/collector/index-advisor.js";
import { globalClientPool } from "../src/lib/client-pool.js";
import { encrypt } from "../src/lib/encryption.js";
import indexRoutes from "../src/routes/indexes.js";
import { addMonitoredDb, as, buildApp, createOrg, createUser, log, orgIds, removeCreatedOrgs } from "./helpers.js";

const target = postgres(TARGET_DB_URL, { max: 2, onnotice: () => {} });
let app: FastifyInstance;
let before: Set<string>;
let orgId: string;
let dbId: string;

beforeAll(async () => {
  before = await orgIds();
  app = await buildApp(indexRoutes);
  await target.unsafe(`
    DROP SCHEMA IF EXISTS idx CASCADE; CREATE SCHEMA idx;
    CREATE TABLE idx.t (a int, b int, c int, d text, e text COLLATE "C", CONSTRAINT t_a_b_key UNIQUE (a, b));
    CREATE INDEX lead_a ON idx.t (a);
    CREATE INDEX a_b_c ON idx.t (a, b, c);
    -- Not needed twice
    CREATE INDEX a_b_c_again ON idx.t (a, b, c);
    -- All of these are needed
    CREATE INDEX a_c ON idx.t (a, c);
    CREATE INDEX a_desc ON idx.t (a DESC NULLS LAST);
    CREATE INDEX a_partial ON idx.t (a) WHERE b > 5;
    CREATE INDEX b_partial ON idx.t (b, c) WHERE c > 5;
    CREATE INDEX b_other_partial ON idx.t (b) WHERE c > 6;
    CREATE INDEX a_hash ON idx.t USING hash (a);
    CREATE INDEX a_include ON idx.t (a) INCLUDE (d);
    CREATE UNIQUE INDEX c_unique ON idx.t (c);
    CREATE INDEX c_d ON idx.t (c, d);
    CREATE INDEX d_plain ON idx.t (d);
    CREATE INDEX d_pattern ON idx.t (d text_pattern_ops, a);
    CREATE TABLE idx.dup (x int); INSERT INTO idx.dup VALUES (1), (1);
    CREATE TABLE idx.parted (k int, v int) PARTITION BY RANGE (k);
    CREATE TABLE idx.part_1 PARTITION OF idx.parted FOR VALUES FROM (0) TO (10);
    CREATE INDEX parted_v ON idx.parted (v)`);
  await target`CREATE UNIQUE INDEX CONCURRENTLY broken ON idx.dup (x)`.catch(() => {});
});
beforeEach(async () => {
  orgId = (await createOrg("Indexes")).id;
  await createUser({ orgId, email: "o@example.com", clerkUserId: "user_owner", role: "owner" });
  await createUser({ orgId, email: "m@example.com", clerkUserId: "user_member", role: "member" });
  dbId = await addMonitoredDb(orgId, TARGET_DB_URL);
});
afterEach(() => removeCreatedOrgs(before));
afterAll(async () => {
  await target.unsafe("DROP SCHEMA idx CASCADE");
  await target.end();
  await globalClientPool.closeAll();
  await app.close();
});

const call = async (path = "", user = "user_owner", method: "GET" | "POST" = "GET") => {
  const res = await app.inject({ method, url: `/api/databases/${dbId}/index-recommendations${path}`, headers: as(user) });
  return { status: res.statusCode, body: res.json() };
};
type Rec = { id: string; recommendationType: string; indexName: string | null; tableName: string; dismissed: boolean; suggestedDdl: string; metadata: Record<string, unknown> };
const ours = async (type?: string) =>
  ((await call()).body.recommendations as Rec[]).filter((r) => r.metadata.schemaname === "idx" && (!type || r.recommendationType === type));
const names = (recs: Rec[]) => recs.map((r) => r.indexName).sort();

describe("index advice", () => {
  it("only calls an index redundant when another one does everything it does", async () => {
    await analyzeIndexes(dbId, log);
    const redundant = await ours("redundant");
    expect(names(redundant)).toEqual(["a_b_c_again", "lead_a"]);
    const lead = redundant.find((r) => r.indexName === "lead_a")!;
    expect(lead.metadata.covering_index_name).not.toBe("a_b_c_again");
    expect(lead.suggestedDdl).toBe('DROP INDEX CONCURRENTLY "idx"."lead_a";');
    await target.unsafe(lead.suggestedDdl);
    await target`CREATE INDEX lead_a ON idx.t (a)`;
  });

  it("doesn't call indexes of constraints, unique ones or those of partitions unused", async () => {
    await analyzeIndexes(dbId, log);
    const unused = names(await ours("unused"));
    expect(unused).toContain("a_c");
    for (const name of ["t_a_b_key", "c_unique", "broken", "part_1_v_idx", "parted_v", "lead_a"]) expect(unused).not.toContain(name);
    expect((await ours("unused"))[0].metadata).toMatchObject({ has_replicas: false });
  });

  it("reports a failed index, but not one that is being built", async () => {
    await analyzeIndexes(dbId, log);
    expect(names(await ours("invalid"))).toEqual(["broken"]);

    // An open transaction makes CREATE INDEX CONCURRENTLY wait
    const blocker = postgres(TARGET_DB_URL, { max: 1 });
    const builder = postgres(TARGET_DB_URL, { max: 1, onnotice: () => {} });
    let release = () => {};
    const open = blocker.begin(async (tx) => {
      await tx`UPDATE idx.t SET b = b WHERE false`;
      await new Promise<void>((resolve) => (release = resolve));
    });
    try {
      await expect.poll(async () => (await target`SELECT 1 FROM pg_locks WHERE relation = 'idx.t'::regclass`).length).toBeGreaterThan(0);
      const building = builder`CREATE INDEX CONCURRENTLY slow_one ON idx.t (d, b)`.execute();
      await expect.poll(async () => (await target`SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('idx.slow_one') AND NOT indisvalid`).length).toBe(1);
      await analyzeIndexes(dbId, log);
      expect(names(await ours("invalid"))).not.toContain("slow_one");
      release();
      await building;
    } finally {
      release();
      await open;
      await target`DROP INDEX IF EXISTS idx.slow_one`;
      await Promise.all([blocker.end(), builder.end()]);
    }
  });

  it("keeps ids and dismissals, and drops what is fixed", async () => {
    await analyzeIndexes(dbId, log);
    const first = await ours("redundant");
    const again = first.find((r) => r.indexName === "a_b_c_again")!;
    expect((await call(`/${again.id}/dismiss`, "user_member", "POST")).status).toBe(403);
    expect((await call(`/${again.id}/dismiss`, "user_owner", "POST")).status).toBe(200);

    await target`DROP INDEX idx.lead_a`;
    expect((await call("/analyze", "user_owner", "POST")).status).toBe(200);
    const second = await ours("redundant");
    expect(second.map((r) => [r.id, r.dismissed])).toEqual([[again.id, true]]);
    expect(second[0].metadata.first_seen).toBe(again.metadata.first_seen);
    await call(`/${again.id}/restore`, "user_owner", "POST");
    expect((await ours("redundant"))[0].dismissed).toBe(false);
    await target`CREATE INDEX lead_a ON idx.t (a)`;

    // Two checks at once don't store anything twice
    await Promise.all([analyzeIndexes(dbId, log), analyzeIndexes(dbId, log)]);
    expect(names(await ours("redundant"))).toEqual(["a_b_c_again", "lead_a"]);
  });

  it("suggests an index for a table that is read in full, from the query that needs it", async () => {
    await target.unsafe(`
      CREATE TABLE idx.big (id int PRIMARY KEY, customer int); INSERT INTO idx.big SELECT i, i % 100 FROM generate_series(1, 20000) i;
      ANALYZE idx.big`);
    for (let i = 0; i < 60; i++) await target`SELECT count(*) FROM idx.big WHERE customer = ${i}`;
    await target`SELECT pg_stat_force_next_flush()`;
    await target`SELECT 1`;
    const { queryStats } = await import("@pgvitals/db");
    await db.insert(queryStats).values({
      monitoredDbId: dbId, capturedAt: new Date(), queryid: 77, queryText: "SELECT count(*) FROM idx.big WHERE customer = $1", calls: 60, totalTimeMs: 600, meanTimeMs: 10, maxTimeMs: 20, minTimeMs: 1, rowsReturned: 60,
    } as never);
    try {
      let missing: Rec | undefined;
      await expect.poll(async () => {
        await analyzeIndexes(dbId, log);
        return (missing = (await ours("missing"))[0])?.tableName;
      }, { timeout: 10_000, interval: 500 }).toBe("big");
      expect(missing!.metadata.queryid).toBe(77);
      await target.unsafe(missing!.suggestedDdl);
      await analyzeIndexes(dbId, log);
      // The index is there now, so it isn't suggested again
      expect((await ours("missing"))[0]?.suggestedDdl ?? null).toBeNull();
    } finally {
      await target`DROP TABLE idx.big`;
    }
  });

  it("also finds a busy table whose primary key is used more than it is read in full", async () => {
    await target.unsafe(`
      CREATE TABLE idx.busy (id int PRIMARY KEY, customer int); INSERT INTO idx.busy SELECT i, i % 100 FROM generate_series(1, 200000) i;
      CREATE TABLE idx.fine (id int PRIMARY KEY, customer int); INSERT INTO idx.fine SELECT i, i % 100 FROM generate_series(1, 20000) i;
      ANALYZE idx.busy; ANALYZE idx.fine`);
    try {
      await target.unsafe(`SET enable_bitmapscan = off; SET max_parallel_workers_per_gather = 0;
        DO $$ BEGIN
          FOR i IN 1..60 LOOP PERFORM count(*) FROM idx.busy WHERE customer = i; PERFORM count(*) FROM idx.fine WHERE customer = i; END LOOP;
          FOR i IN 1..300 LOOP PERFORM 1 FROM idx.busy WHERE id = i; PERFORM 1 FROM idx.fine WHERE id = i; END LOOP;
        END $$;
        SELECT pg_stat_force_next_flush()`);
      await target`SELECT 1`;
      await expect.poll(async () => {
        await analyzeIndexes(dbId, log);
        return (await ours("missing")).map((r) => r.tableName);
      }, { timeout: 10_000, interval: 500 }).toEqual(["busy"]);
    } finally {
      await target.unsafe("DROP TABLE idx.busy, idx.fine; RESET enable_bitmapscan; RESET max_parallel_workers_per_gather");
    }
  });

  it("keeps the advice and says why when the database can't be read", async () => {
    await analyzeIndexes(dbId, log);
    const known = (await ours()).length;
    await db.update(monitoredDatabases)
      .set({ connectionStringEncrypted: encrypt("postgresql://e2e:e2e@127.0.0.1:1/none", config.encryptionKey) })
      .where(eq(monitoredDatabases.id, dbId));
    expect((await call("/analyze", "user_owner", "POST")).status).toBe(502);
    const { body } = await call();
    expect(body).toMatchObject({ checkedAt: expect.any(String), error: expect.stringContaining("ECONNREFUSED") });
    expect((await ours()).length).toBe(known);
  });

  it("is hidden from other organizations and the free plan", async () => {
    const other = await createOrg("Other");
    await createUser({ orgId: other.id, email: "x@example.com", clerkUserId: "user_other", role: "owner" });
    expect((await call("", "user_other")).status).toBe(404);
    const { organizations } = await import("@pgvitals/db");
    await db.update(organizations).set({ planTier: "free" }).where(eq(organizations.id, orgId));
    expect((await call()).status).toBe(403);
    expect(await db.select().from(indexRecommendations).where(eq(indexRecommendations.monitoredDbId, dbId))).toHaveLength(0);
  });
});
