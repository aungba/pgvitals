import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import crypto from "crypto";
import Fastify, { type FastifyInstance } from "fastify";

const { safeQuery } = vi.hoisted(() => ({ safeQuery: vi.fn() }));

vi.mock("../src/lib/safe-query.js", () => ({ safeQuery }));
vi.mock("../src/lib/encryption.js", () => ({ decrypt: () => "postgres://target" }));
vi.mock("@pgvitals/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => [{ id: "db1", connectionStringEncrypted: "x" }] }),
      }),
    }),
  },
  monitoredDatabases: {},
  organizations: {},
  users: {},
}));

import { config } from "../src/config.js";
import remediationRoutes, { verifySlackSignature } from "../src/routes/remediation.js";

const secret = "test_slack_signing_secret_12345";
const now = () => Math.floor(Date.now() / 1000).toString();
const sign = (timestamp: string, body: string) =>
  `v0=${crypto.createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;

function slackBody(value: unknown): string {
  return new URLSearchParams({
    payload: JSON.stringify({
      user: { username: "dana" },
      actions: [{ action_id: "pgvitals_terminate_session", value: JSON.stringify(value) }],
    }),
  }).toString();
}

describe("verifySlackSignature", () => {
  it("accepts a valid signature", () => {
    const ts = now();
    expect(verifySlackSignature(secret, ts, "body", sign(ts, "body"))).toBe(true);
  });

  it("rejects a tampered body", () => {
    const ts = now();
    expect(verifySlackSignature(secret, ts, "other", sign(ts, "body"))).toBe(false);
  });

  it("rejects requests older than 5 minutes", () => {
    const ts = (Number(now()) - 400).toString();
    expect(verifySlackSignature(secret, ts, "body", sign(ts, "body"))).toBe(false);
  });

  it("rejects a non-numeric timestamp", () => {
    expect(verifySlackSignature(secret, "abc", "body", sign("abc", "body"))).toBe(false);
  });
});

describe("POST /api/webhooks/slack/interactions", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    config.slackSigningSecret = secret;
    safeQuery.mockReset().mockResolvedValue([{ terminated: true }]);
    app = Fastify();
    await app.register(remediationRoutes);
  });

  afterEach(async () => {
    config.slackSigningSecret = "";
    await app.close();
  });

  const post = (body: string, headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url: "/api/webhooks/slack/interactions",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      payload: body,
    });
  const signed = (body: string) => {
    const ts = now();
    return post(body, { "x-slack-request-timestamp": ts, "x-slack-signature": sign(ts, body) });
  };

  it("returns 503 when no signing secret is configured", async () => {
    config.slackSigningSecret = "";
    expect((await signed(slackBody({ dbId: "db1", pid: 1234 }))).statusCode).toBe(503);
    expect(safeQuery).not.toHaveBeenCalled();
  });

  it("rejects missing, wrong and expired signatures", async () => {
    const body = slackBody({ dbId: "db1", pid: 1234 });
    const old = (Number(now()) - 400).toString();
    const responses = [
      await post(body),
      await post(body, { "x-slack-request-timestamp": now(), "x-slack-signature": "v0=bad" }),
      await post(body, { "x-slack-request-timestamp": old, "x-slack-signature": sign(old, body) }),
    ];
    expect(responses.map((r) => r.statusCode)).toEqual([401, 401, 401]);
    expect(safeQuery).not.toHaveBeenCalled();
  });

  it("rejects JSON bodies", async () => {
    const res = await post("{}", { "content-type": "application/json" });
    expect(res.statusCode).toBe(415);
    expect(safeQuery).not.toHaveBeenCalled();
  });

  it("terminates the session for a valid signed request", async () => {
    const res = await signed(slackBody({ dbId: "db1", pid: 1234 }));
    expect(res.statusCode).toBe(200);
    expect(res.json().text).toContain("1234");
    expect(safeQuery).toHaveBeenCalledTimes(1);
    expect(safeQuery.mock.calls[0][1]).toContain("pg_terminate_backend(1234)");
  });

  it("returns 400 for malformed payloads and invalid PIDs", async () => {
    const responses = [
      await signed("payload=not-json"),
      await signed("other=1"),
      await signed(slackBody({ dbId: "db1", pid: -5 })),
      await signed(slackBody({ dbId: "db1", pid: "abc" })),
    ];
    expect(responses.map((r) => r.statusCode)).toEqual([400, 400, 400, 400]);
    expect(safeQuery).not.toHaveBeenCalled();
  });
});
