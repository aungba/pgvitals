import { and, eq, isNotNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { alertRules, alerts, db, indexRecommendations, monitoredDatabases, organizations, users } from "@pgvitals/db";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import routes from "../src/routes/index.js";
import { clerkEmails, unverified, verified } from "./clerk-fake.js";
import { as, buildApp, createOrg, createUser, orgIds, registeredRoutes, removeCreatedOrgs } from "./helpers.js";

let app: FastifyInstance;
let before: Set<string>;

beforeAll(async () => {
  before = await orgIds();
  app = await buildApp(routes);
});
afterEach(() => removeCreatedOrgs(before));
afterAll(() => app.close());

const addDatabase = async (orgId: string) =>
  (await db.insert(monitoredDatabases).values({ orgId, name: "db", connectionStringEncrypted: "x" }).returning())[0];

const userByClerkId = async (clerkUserId: string) =>
  (await db.select().from(users).where(eq(users.clerkUserId, clerkUserId)))[0];

describe("alert feedback", () => {
  async function setUp() {
    const mine = await createOrg("Mine");
    await createUser({ orgId: mine.id, email: "me@example.com", clerkUserId: "user_me", role: "owner" });
    const theirs = await createOrg("Theirs");
    const alertFor = async (orgId: string) =>
      (
        await db
          .insert(alerts)
          .values({
            monitoredDbId: (await addDatabase(orgId)).id,
            alertType: "connection_spike",
            severity: "warning",
            fingerprint: "f",
          })
          .returning()
      )[0].id;
    return { mine: await alertFor(mine.id), theirs: await alertFor(theirs.id) };
  }
  const send = (id: string) =>
    app.inject({
      method: "PATCH",
      url: `/api/alerts/${id}/feedback`,
      headers: as("user_me"),
      payload: { feedback: "useful" },
    });
  const stored = async (id: string) => (await db.select().from(alerts).where(eq(alerts.id, id)))[0].feedback;

  it("is saved on your own alert", async () => {
    const { mine } = await setUp();
    expect((await send(mine)).statusCode).toBe(200);
    expect(await stored(mine)).toBe("useful");
  });

  it("is refused on another organization's alert", async () => {
    const { theirs } = await setUp();
    expect((await send(theirs)).statusCode).toBe(404);
    expect(await stored(theirs)).toBeNull();
  });
});

describe("records of another organization's database", () => {
  async function setUp() {
    const mine = await createOrg("Mine");
    await createUser({ orgId: mine.id, email: "me@example.com", clerkUserId: "user_me", role: "owner" });
    const theirs = await createOrg("Theirs");
    const create = async (orgId: string) => {
      const dbId = (await addDatabase(orgId)).id;
      const [rule] = await db
        .insert(alertRules)
        .values({ monitoredDbId: dbId, alertType: "connection_spike", thresholdValue: 50 })
        .returning();
      const [rec] = await db
        .insert(indexRecommendations)
        .values({ monitoredDbId: dbId, recommendationType: "unused", tableName: "t", reason: "r" })
        .returning();
      return { dbId, ruleId: rule.id, recId: rec.id };
    };
    return { mine: await create(mine.id), theirs: await create(theirs.id) };
  }
  const requests = [
    ["PUT", "alert-rules", "ruleId", ""],
    ["DELETE", "alert-rules", "ruleId", ""],
    ["POST", "index-recommendations", "recId", "/dismiss"],
    ["POST", "index-recommendations", "recId", "/restore"],
  ] as const;
  const stored = async (dbId: string) => [
    await db.select().from(alertRules).where(eq(alertRules.monitoredDbId, dbId)),
    await db.select().from(indexRecommendations).where(eq(indexRecommendations.monitoredDbId, dbId)),
  ];

  it.each(requests)("%s %s/:%s%s only works through the record's own database", async (method, path, key, action) => {
    const { mine, theirs } = await setUp();
    const send = (recordId: string) =>
      app.inject({
        method,
        url: `/api/databases/${mine.dbId}/${path}/${recordId}${action}`,
        headers: as("user_me"),
        payload: method === "DELETE" ? undefined : { enabled: false },
      });

    const untouched = await stored(theirs.dbId);
    expect((await send(theirs[key])).statusCode).toBe(404);
    expect(await stored(theirs.dbId)).toEqual(untouched);

    expect((await send(mine[key])).statusCode).toBe(200);
  });
});

it("no database route answers for another organization's database", async () => {
  const mine = await createOrg("Mine");
  await createUser({ orgId: mine.id, email: "me@example.com", clerkUserId: "user_me", role: "owner" });
  const theirs = await addDatabase((await createOrg("Theirs")).id);

  const databaseRoutes = [...registeredRoutes].filter((r) => r.includes(" /api/databases/:id"));
  expect(databaseRoutes.length).toBeGreaterThan(40);

  // Enough of a body to get past each route's own validation
  const payload = {
    alertType: "connection_spike", thresholdValue: 1, cpuCores: 4, channels: {}, webhookUrl: "http://127.0.0.1:1", queryText: "SELECT 1",
    ddl: "CREATE INDEX ON t (id)", indexDdl: "CREATE INDEX ON t (id)", testQuery: "SELECT 1", query: "SELECT 1", sql: "SELECT 1",
  };
  const answered: string[] = [];
  for (const route of databaseRoutes) {
    const [method, path] = route.split(" ");
    const url = path.replace(":id", theirs.id).replace(/:(queryid|pid)/, "1").replace(/:\w+/g, theirs.id);
    const res = await app.inject({
      method: method as "GET",
      url,
      headers: as("user_me"),
      ...(method === "GET" || method === "DELETE" ? {} : { payload }),
    });
    if (res.statusCode !== 404) answered.push(`${route} -> ${res.statusCode} ${res.body.slice(0, 80)}`);
  }
  expect(answered).toEqual([]);
  expect((await db.select().from(monitoredDatabases).where(eq(monitoredDatabases.id, theirs.id))).length).toBe(1);
}, 30_000);

describe("invitations", () => {
  async function setUp(role: "admin" | "member" = "member") {
    const acme = await createOrg("Acme");
    await createUser({ orgId: acme.id, email: "boss@acme.com", clerkUserId: "user_boss", role: "owner" });
    const res = await app.inject({
      method: "POST",
      url: "/api/org/members",
      headers: as("user_boss"),
      payload: { email: "Jo@Example.com", role },
    });
    expect(res.statusCode).toBe(201);
    clerkEmails.set("user_jo", [verified("jo@example.com")]);
    return { acme, inviteId: res.json().member.id as string };
  }
  const list = async (user: string) =>
    (await app.inject({ url: "/api/invitations", headers: as(user) })).json().invitations;
  const respond = (id: string, action: "accept" | "decline", user = "user_jo") =>
    app.inject({ method: "POST", url: `/api/invitations/${id}/${action}`, headers: as(user) });
  const orgSeenBy = async (user: string) =>
    (await app.inject({ url: "/api/org", headers: as(user) })).json().org.name;

  it("lets the invited person see and accept an invite, with the invited role", async () => {
    const { acme, inviteId } = await setUp("admin");
    expect(await orgSeenBy("user_jo")).toBe("Personal"); // nobody is moved without asking
    expect(await list("user_jo")).toEqual([{ id: inviteId, organizationName: "Acme", role: "admin" }]);

    expect((await respond(inviteId, "accept")).statusCode).toBe(200);
    expect(await userByClerkId("user_jo")).toMatchObject({ orgId: acme.id, role: "admin", email: "jo@example.com" });
    expect(await orgSeenBy("user_jo")).toBe("Acme");
    expect(await list("user_jo")).toEqual([]);
  });

  it("removes a declined invite and leaves the account alone", async () => {
    const { inviteId } = await setUp();
    expect((await respond(inviteId, "decline")).statusCode).toBe(200);
    expect(await list("user_jo")).toEqual([]);
    expect(await orgSeenBy("user_jo")).toBe("Personal");
  });

  it("ignores unverified email addresses", async () => {
    const { inviteId } = await setUp();
    clerkEmails.set("user_fake", [unverified("jo@example.com")]);
    expect(await list("user_fake")).toEqual([]);
    expect((await respond(inviteId, "accept", "user_fake")).statusCode).toBe(404);
    expect((await respond(inviteId, "decline", "user_fake")).statusCode).toBe(404);
    expect(await list("user_jo")).toHaveLength(1);
  });

  it("can't be used by someone else", async () => {
    const { inviteId } = await setUp();
    clerkEmails.set("user_other", [verified("other@example.com")]);
    expect((await respond(inviteId, "accept", "user_other")).statusCode).toBe(404);
    expect((await respond(inviteId, "decline", "user_other")).statusCode).toBe(404);
    expect(await list("user_jo")).toHaveLength(1);
  });

  it.each([
    ["databases", async (orgId: string) => void (await addDatabase(orgId))],
    [
      "a subscription",
      async (orgId: string) =>
        void (await db.update(organizations).set({ stripeSubscriptionId: "sub_1" }).where(eq(organizations.id, orgId))),
    ],
    ["other members", async (orgId: string) => void (await createUser({ orgId, email: "x@example.com" }))],
  ])("won't take an owner away from an organization with %s", async (_name, fill) => {
    const { inviteId } = await setUp();
    await orgSeenBy("user_jo");
    const own = (await userByClerkId("user_jo")).orgId;
    await fill(own);

    const res = await respond(inviteId, "accept");
    expect(res.statusCode).toBe(409);
    expect((await userByClerkId("user_jo")).orgId).toBe(own);
    expect(await list("user_jo")).toHaveLength(1);
  });

  it("is accepted once when two requests arrive together", async () => {
    const { acme, inviteId } = await setUp();
    await orgSeenBy("user_jo");
    const codes = (await Promise.all([respond(inviteId, "accept"), respond(inviteId, "accept")])).map(
      (r) => r.statusCode
    );
    expect(codes.sort()).toEqual([200, 404]);
    const linked = await db
      .select()
      .from(users)
      .where(and(eq(users.orgId, acme.id), isNotNull(users.clerkUserId)));
    expect(linked).toHaveLength(2);
  });

  it("explains when an address is already invited elsewhere", async () => {
    await setUp();
    const other = await createOrg("Other");
    await createUser({ orgId: other.id, email: "o@other.com", clerkUserId: "user_o", role: "owner" });
    const res = await app.inject({
      method: "POST",
      url: "/api/org/members",
      headers: as("user_o"),
      payload: { email: "jo@example.com" },
    });
    expect(res.statusCode).toBe(409);
  });
});

describe("roles in Clerk organizations", () => {
  const roleOf = async (user: string, claims: Record<string, string>) => {
    // Only owners and admins may rename the organization
    const res = await app.inject({
      method: "PUT",
      url: "/api/org",
      headers: as(user, claims),
      payload: { name: "Renamed" },
    });
    return res.statusCode === 200 ? "can manage" : "read-only";
  };

  it("makes the first person the owner, and later people what Clerk says", async () => {
    await app.inject({ url: "/api/org", headers: as("user_1", { org_id: "org_x", org_role: "org:admin" }) });
    await app.inject({ url: "/api/org", headers: as("user_2", { org_id: "org_x", org_role: "org:member" }) });
    await app.inject({ url: "/api/org", headers: as("user_3", { org_id: "org_x", org_role: "org:admin" }) });
    expect((await userByClerkId("user_1")).role).toBe("owner");
    expect((await userByClerkId("user_2")).role).toBe("member");
    expect((await userByClerkId("user_3")).role).toBe("admin");
  });

  it("doesn't carry ownership of one organization over to another", async () => {
    await app.inject({ url: "/api/org", headers: as("user_boss", { org_id: "org_x", org_role: "org:admin" }) });
    await app.inject({ url: "/api/org", headers: as("user_jo") }); // owner of a personal organization
    expect(await roleOf("user_jo", { org_id: "org_x", org_role: "org:member" })).toBe("read-only");
  });
});
