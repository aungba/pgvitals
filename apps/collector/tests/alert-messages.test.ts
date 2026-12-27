import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendEmailAlert } from "../src/alerting/email-notifier.js";
import { sendSlackAlert, type AlertPayload } from "../src/alerting/notifier.js";
import { sendPagerDutyAlert, sendTeamsAlert, sendWebhookAlert } from "../src/alerting/webhook-notifier.js";

const mails: { subject: string; html: string }[] = [];
vi.mock("nodemailer", () => {
  const createTransport = () => ({ sendMail: async (mail: { subject: string; html: string }) => { mails.push(mail); return { messageId: "1" }; }, close() {} });
  return { default: { createTransport }, createTransport };
});
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;
let sent: any[];
beforeEach(() => {
  sent = [];
  mails.length = 0;
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => { sent.push(JSON.parse(init.body as string)); return new Response("ok", { status: 200 }); });
});
afterEach(() => vi.unstubAllGlobals());

const payload: AlertPayload = {
  alertType: "connection_exhaustion", severity: "critical", databaseName: "shop <b>", environment: "production",
  rootCauseHint: "35 of 37 used\n\nAnd 2 more alerts in this incident.", details: { query: "SELECT '<img src=x>'" }, firedAt: "2026-03-01T10:00:00.000Z",
  dashboardUrl: "https://pgvitals.example/databases/1/incidents?incident=2", alertCount: 3,
  incident: {
    id: "2", title: "Connections are running out", startedAt: "2026-03-01T09:58:00.000Z", reason: "worse",
    cause: { title: "orders leaves transactions open", why: "12 of its sessions never committed.", strength: "strong" },
  },
};
const email = { smtpHost: "smtp.example.com", smtpPort: 587, smtpUser: "u", smtpPass: "p", fromAddress: "a@example.com", toAddresses: ["b@example.com"] } as never;
const WORDS = ["Connections are running out", "It got worse", "Likely cause", "orders leaves transactions open. 12 of its sessions never committed.", "Open the incident", "35 of 37 used"];

describe("messages about an incident", () => {
  it("say what, why and what changed in every channel", async () => {
    await sendSlackAlert("https://hooks.slack.com/x", payload, log);
    await sendTeamsAlert("https://teams.example.com/x", payload, log);
    await sendEmailAlert(email, payload, log);
    for (const text of [JSON.stringify(sent[0]), JSON.stringify(sent[1]), mails[0].subject + mails[0].html]) {
      for (const word of WORDS) expect(text.toLowerCase()).toContain(word.toLowerCase());
      expect(text).toContain("https://pgvitals.example/databases/1/incidents?incident=2");
    }
    expect(JSON.stringify(sent[0])).toContain("shop &lt;b&gt;");
  });

  it("can't bring markup from the database into an email", async () => {
    await sendEmailAlert(email, payload, log);
    expect(mails[0].html).toContain("&lt;img src=x&gt;");
    expect(mails[0].html).not.toMatch(/<img src=x>|shop <b>/);
  });

  it("keep all fields of webhooks, and add the incident", async () => {
    await sendWebhookAlert("https://hook.example.com", payload, log);
    await sendWebhookAlert("https://hook.example.com", { ...payload, incident: undefined }, log);
    const { incident, ...old } = sent[0];
    expect(incident).toEqual({
      id: "2", title: "Connections are running out", started_at: "2026-03-01T09:58:00.000Z", reason: "worse",
      likely_cause: { title: "orders leaves transactions open", explanation: "12 of its sessions never committed.", evidence: "strong" },
    });
    expect(Object.keys(sent[1]).sort()).toEqual([...Object.keys(old), "incident"].sort());
    expect(sent[1].incident).toBeNull();
  });

  it("give PagerDuty the title and the cause", async () => {
    await sendPagerDutyAlert("key", payload, "incident:2", log);
    expect(sent[0]).toMatchObject({ dedup_key: "incident:2", payload: { summary: expect.stringContaining("Connections are running out on shop"), custom_details: { likely_cause: expect.stringContaining("never committed") } } });
  });

  it("without a cause don't mention one", async () => {
    await sendSlackAlert("https://hooks.slack.com/x", { ...payload, incident: { ...payload.incident!, reason: "new", cause: null } }, log);
    expect(JSON.stringify(sent[0])).not.toMatch(/cause:|worse/i);
  });
});
