import { describe, expect, it } from "vitest";
import { describeAccess, explainConnectionError } from "../src/app/lib/connect";
import { setupSql } from "../src/app/lib/setupSql";
import { canChangeRole, canRemove, invitationText } from "../src/app/lib/team";
import type { ConnectionDetails, TeamMember } from "../src/app/lib/api";

describe("setup SQL", () => {
  it("gives no access to tables unless asked", () => {
    const least = setupSql({ plans: false, indexTests: false });
    expect(least).toContain("GRANT pg_monitor TO pgvitals_monitor;");
    expect(least).not.toMatch(/SELECT|hypopg|pg_read_all_data|pg_signal_backend/);
    expect(setupSql({ plans: true, indexTests: true })).toMatch(/GRANT SELECT ON ALL TABLES[\s\S]*hypopg/);
  });
});

describe("connection errors", () => {
  it.each([
    ['password authentication failed for user "x"', /user or password/],
    ['database "ordrs" does not exist', /no database/],
    ["getaddrinfo ENOTFOUND db.example.com", /no server with this name/],
    ["connect ECONNREFUSED 10.0.0.1:5432", /Nothing answers/],
    ["write CONNECT_TIMEOUT db.example.com:5432", /didn't answer in time/],
    // Says "no encryption" too, but the cause is the address or user
    ['no pg_hba.conf entry for host "1.2.3.4", user "x", database "y", no encryption', /pg_hba\.conf/],
    ["The server does not support SSL connections", /secure connection/],
  ])("explains %s", (message, text) => expect(explainConnectionError(message)).toMatch(text));

  it("leaves what it doesn't know to the server", () => expect(explainConnectionError("something new")).toBeNull());
});

describe("what a connection test found", () => {
  const details = (access: Partial<NonNullable<ConnectionDetails["access"]>> | null) =>
    ({ version: "16", databaseName: "d", user: '"my user"', maxConnections: 1, access: access && { canSeeSessions: true, queryStats: true, queryStatsError: null, hypopg: true, ...access } }) as ConnectionDetails;
  const states = (d: ConnectionDetails) => describeAccess(d).map((c) => c.state);

  it("warns only about what matters", () => {
    expect(states(details({}))).toEqual(["good", "good", "good"]);
    expect(states(details({ canSeeSessions: false, queryStats: false, hypopg: false }))).toEqual(["warning", "warning", "neutral"]);
    expect(describeAccess(details({ canSeeSessions: false }))[0].sql).toBe('GRANT pg_monitor TO "my user";');
    expect(describeAccess(details(null))).toEqual([]);
  });

  it("gives no SQL when the extension is there but not loaded", () => {
    const [, speed] = describeAccess(details({ queryStats: false, queryStatsError: "must be loaded" }));
    expect(speed).toMatchObject({ state: "warning", text: expect.stringContaining("must be loaded") });
    expect(speed.sql).toBeUndefined();
  });
});

describe("team rules", () => {
  const person = (role: TeamMember["role"], you = false) => ({ role, you }) as TeamMember;
  it("shows only what the API allows", () => {
    expect(canChangeRole("owner", person("admin"))).toBe(true);
    expect(canChangeRole("admin", person("member"))).toBe(false);
    expect(canChangeRole("owner", person("owner"))).toBe(false);
    expect(canRemove("admin", person("member"))).toBe(true);
    expect(canRemove("admin", person("admin", true))).toBe(false);
    expect(canRemove("member", person("member"))).toBe(false);
  });
  it("names the organization, the address and where to go", () => {
    expect(invitationText("Acme", "jo@example.com", "https://x.dev")).toMatch(/Acme[\s\S]*jo@example\.com[\s\S]*https:\/\/x\.dev\/sign-up/);
  });
});
