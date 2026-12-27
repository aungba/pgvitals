import type { FastifyBaseLogger } from "fastify";
import { describeAlert } from "./message.js";
import type { AlertPayload } from "./notifier.js";
import * as crypto from "crypto";

/* ===================================================================
   Additional Alert Notifiers — PagerDuty, Microsoft Teams, Webhook
   Spec §2.2 — "Channels (later): PagerDuty, generic webhook, Teams"
   =================================================================== */

export interface SendResult {
  success: boolean;
  /** Why it wasn't delivered. */
  error?: string;
}

const failed = (service: string, reason: unknown): SendResult => ({
  success: false,
  error: typeof reason === "number" ? `${service} answered with status ${reason}` : `Couldn't reach ${service}: ${reason instanceof Error ? reason.message : reason}`,
});

/** What a test message contains. */
const testAlert = (databaseName: string): AlertPayload => ({
  alertType: "test",
  severity: "warning",
  databaseName,
  environment: "test",
  rootCauseHint: "This is a test message from PG Vitals. Your alerts will arrive here.",
  details: { test: true },
  firedAt: new Date().toISOString(),
});

export const sendTestWebhook = (url: string, databaseName: string, log: FastifyBaseLogger, secret?: string) =>
  sendWebhookAlert(url, testAlert(databaseName), log, secret);

export const sendTestTeams = (url: string, databaseName: string, log: FastifyBaseLogger) =>
  sendTeamsAlert(url, testAlert(databaseName), log);

/** Opens an incident and closes it again. */
export async function sendTestPagerDuty(routingKey: string, databaseName: string, log: FastifyBaseLogger): Promise<SendResult> {
  const key = `test:${crypto.randomUUID()}`;
  const opened = await sendPagerDutyAlert(routingKey, testAlert(databaseName), key, log);
  return opened.success ? resolvePagerDutyAlert(routingKey, key, log) : opened;
}

/* ---------- Generic Webhook ---------- */

/**
 * Sends an alert to a generic webhook endpoint.
 * Includes HMAC-SHA256 signature header if a shared secret is provided.
 * Retries once on 5xx.
 */
export async function sendWebhookAlert(
  webhookUrl: string,
  alert: AlertPayload,
  log: FastifyBaseLogger,
  secret?: string
): Promise<SendResult> {
  const body = JSON.stringify({
    alert_type: alert.alertType,
    alert_count: alert.alertCount ?? 1,
    severity: alert.severity,
    database: alert.databaseName,
    environment: alert.environment,
    detected_at: alert.firedAt,
    details: alert.details,
    root_cause_hint: alert.rootCauseHint,
    dashboard_link: alert.dashboardUrl ?? null,
    incident: alert.incident
      ? {
          id: alert.incident.id, title: alert.incident.title, started_at: alert.incident.startedAt, reason: alert.incident.reason,
          likely_cause: alert.incident.cause && { title: alert.incident.cause.title, explanation: alert.incident.cause.why, evidence: alert.incident.cause.strength },
        }
      : null,
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "PgVitals-Alert/1.0",
  };

  if (secret) {
    const signature = crypto
      .createHmac("sha256", secret)
      .update(body)
      .digest("hex");
    headers["X-PgVitals-Signature"] = `sha256=${signature}`;
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(webhookUrl, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(10000),
      });

      if (response.ok) {
        log.info(
          { alertType: alert.alertType, database: alert.databaseName },
          "Webhook alert sent"
        );
        return { success: true };
      }

      if (response.status >= 500 && attempt === 0) {
        log.warn(
          { status: response.status, attempt },
          "Webhook returned 5xx, retrying once"
        );
        continue;
      }

      const text = await response.text();
      log.error(
        { status: response.status, body: text, alertType: alert.alertType },
        "Webhook delivery failed"
      );
      return failed("The webhook", response.status);
    } catch (err) {
      if (attempt === 0) {
        log.warn({ err, attempt }, "Webhook request failed, retrying once");
        continue;
      }
      log.error(
        { err, alertType: alert.alertType },
        "Webhook request failed after retry"
      );
      return failed("the webhook", err);
    }
  }
  return failed("the webhook", "no answer");
}

/* ---------- PagerDuty Events API v2 ---------- */

/**
 * Opens an incident in PagerDuty via the Events API v2. Sending the same
 * `dedupKey` again updates that incident instead of opening another.
 * https://developer.pagerduty.com/docs/events-api-v2/trigger-events/
 */
export async function sendPagerDutyAlert(
  routingKey: string,
  alert: AlertPayload,
  dedupKey: string,
  log: FastifyBaseLogger
): Promise<SendResult> {
  const { title, cause } = describeAlert(alert);
  const severityMap: Record<string, string> = {
    critical: "critical",
    warning: "warning",
  };

  const payload = {
    routing_key: routingKey,
    event_action: "trigger",
    dedup_key: dedupKey,
    payload: {
      summary: `[${alert.severity.toUpperCase()}] ${title} on ${alert.databaseName}`.slice(0, 1024),
      severity: severityMap[alert.severity] ?? "warning",
      source: "pgvitals",
      component: alert.databaseName,
      group: alert.environment,
      custom_details: {
        ...alert.details,
        alert_count: alert.alertCount ?? 1,
        root_cause_hint: alert.rootCauseHint,
        ...(cause && { likely_cause: cause.text }),
        dashboard_url: alert.dashboardUrl,
        fired_at: alert.firedAt,
      },
    },
    links: alert.dashboardUrl
      ? [{ href: alert.dashboardUrl, text: "View in PgVitals" }]
      : [],
  };

  return postPagerDutyEvent(payload, log);
}

/** Closes the incident that was opened with this `dedupKey`. */
export async function resolvePagerDutyAlert(
  routingKey: string,
  dedupKey: string,
  log: FastifyBaseLogger
): Promise<SendResult> {
  return postPagerDutyEvent(
    { routing_key: routingKey, event_action: "resolve", dedup_key: dedupKey },
    log
  );
}

/** Retries once: a lost "resolve" would leave the incident open for good. */
async function postPagerDutyEvent(
  event: { event_action: string; dedup_key: string; [key: string]: unknown },
  log: FastifyBaseLogger
): Promise<SendResult> {
  const context = { action: event.event_action, dedupKey: event.dedup_key };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch("https://events.pagerduty.com/v2/enqueue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(10000),
      });

      if (response.ok) {
        log.info(context, "PagerDuty event sent");
        return { success: true };
      }

      const retryable = response.status >= 500 || response.status === 429;
      if (retryable && attempt === 0) continue;

      log.error(
        { ...context, status: response.status, body: await response.text() },
        "PagerDuty delivery failed"
      );
      return failed("PagerDuty", response.status);
    } catch (err) {
      if (attempt === 0) continue;
      log.error({ ...context, err }, "PagerDuty request failed");
      return failed("PagerDuty", err);
    }
  }
  return failed("PagerDuty", "no answer");
}

/* ---------- Microsoft Teams (Adaptive Cards) ---------- */

/**
 * Sends an alert to Microsoft Teams via an Incoming Webhook.
 * Uses the Adaptive Card format (messageCard schema).
 */
export async function sendTeamsAlert(
  webhookUrl: string,
  alert: AlertPayload,
  log: FastifyBaseLogger
): Promise<SendResult> {
  const color = alert.severity === "critical" ? "attention" : "warning";
  const severityEmoji = alert.severity === "critical" ? "🔴" : "🟡";
  const { title, reason, seen, cause, since, link } = describeAlert(alert);
  const timestamp = `${new Date(since).toISOString().slice(0, 16).replace("T", " ")} UTC`;

  const card = {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            {
              type: "TextBlock",
              text: `${severityEmoji} **${alert.severity.toUpperCase()}: ${title}**${reason ? ` · ${reason}` : ""}`,
              size: "Large",
              weight: "Bolder",
              color,
            },
            {
              type: "FactSet",
              facts: [
                { title: "Database", value: `${alert.databaseName} (${alert.environment})` },
                { title: "Since", value: timestamp },
              ],
            },
            {
              type: "TextBlock",
              text: `**What we saw:** ${seen}`,
              wrap: true,
            },
            ...(cause ? [{ type: "TextBlock", text: `📋 **${cause.label}:** ${cause.text}`, wrap: true }] : []),
          ],
          actions: alert.dashboardUrl
            ? [
                {
                  type: "Action.OpenUrl",
                  title: link,
                  url: alert.dashboardUrl,
                },
              ]
            : [],
        },
      },
    ],
  };

  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(card),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const text = await response.text();
      log.error(
        { status: response.status, body: text, alertType: alert.alertType },
        "Teams webhook delivery failed"
      );
      return failed("Teams", response.status);
    }
    log.info(
      { alertType: alert.alertType, database: alert.databaseName },
      "Teams alert sent"
    );
    return { success: true };
  } catch (err) {
    log.error(
      { err, alertType: alert.alertType },
      "Teams webhook request failed"
    );
    return failed("Teams", err);
  }
}
