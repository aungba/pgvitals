import type { FastifyBaseLogger } from "fastify";
import { db, alerts, alertRules, monitoredDatabases } from "@pgvitals/db";
import { eq, and, isNull, desc } from "drizzle-orm";
import type { CollectionResult } from "../collector/connection-collector.js";
import type { GeneratedHint } from "../collector/rules-engine.js";
import { alertSource, generateFingerprint, hintToAlertType, type AlertSource } from "./fingerprint.js";
import { sendSlackAlert, type AlertPayload } from "./notifier.js";
import { sendEmailAlert, type EmailConfig } from "./email-notifier.js";
import { sendWebhookAlert, resolvePagerDutyAlert, sendPagerDutyAlert, sendTeamsAlert } from "./webhook-notifier.js";
import { config } from "../config.js";

/* ===================================================================
   Alerting Engine — evaluates hints, deduplicates, fires alerts
   =================================================================== */

interface ChannelsConfig {
  slack?: { webhookUrl: string };
  email?: EmailConfig;
  webhook?: { url: string; secret?: string };
  pagerduty?: { routingKey: string };
  teams?: { webhookUrl: string };
}

/**
 * Runs after each successful connection collection.
 */
export async function evaluateAlerts(
  result: CollectionResult,
  hints: GeneratedHint[],
  log: FastifyBaseLogger
): Promise<void> {
  await evaluateHintsForDb(result.monitoredDbId, hints, log, { source: "connections" });
}

/**
 * Fires alerts for the given hints: deduplicates, applies the cooldown and notifies.
 *
 * With `completed`, also resolves that source's open alerts that weren't detected
 * this time. Pass it only when the check really ran: a failed check says nothing
 * about whether a problem is gone. `keepOpen` lists fingerprints it couldn't check.
 */
export async function evaluateHintsForDb(
  monitoredDbId: string,
  hints: GeneratedHint[],
  log: FastifyBaseLogger,
  completed?: { source: AlertSource; keepOpen?: Set<string> }
): Promise<void> {
  if (hints.length === 0 && !completed) return;

  // Disabled rules are included: their open alerts still need resolving
  const rules = await db
    .select()
    .from(alertRules)
    .where(eq(alertRules.monitoredDbId, monitoredDbId));
  const ruleMap = new Map(rules.map((r) => [r.alertType, r]));

  const [monitoredDb] = await db
    .select({ name: monitoredDatabases.name, environment: monitoredDatabases.environment })
    .from(monitoredDatabases)
    .where(eq(monitoredDatabases.id, monitoredDbId))
    .limit(1);

  if (!monitoredDb) return;

  const openAlerts = await db
    .select()
    .from(alerts)
    .where(and(eq(alerts.monitoredDbId, monitoredDbId), isNull(alerts.resolvedAt)))
    .orderBy(desc(alerts.firedAt));

  const activeFingerprints = new Set<string>();

  for (const hint of hints) {
    // Alerts have no "info" level; those hints are for the dashboard only
    if (hint.severity === "info") continue;

    const alertType = hintToAlertType(hint.ruleType);
    if (!alertType) continue;

    const rule = ruleMap.get(alertType);
    if (!rule?.enabled) continue;
    if (hint.value !== undefined && hint.value < rule.thresholdValue) continue;

    const fingerprint = generateFingerprint(monitoredDbId, hint);
    if (activeFingerprints.has(fingerprint)) continue;
    activeFingerprints.add(fingerprint);

    const existingAlert = openAlerts.find((a) => a.fingerprint === fingerprint);
    const now = new Date();

    if (existingAlert) {
      const lastNotified = existingAlert.lastNotifiedAt ?? existingAlert.firedAt;
      if (now.getTime() - lastNotified.getTime() < rule.cooldownMinutes * 60_000) continue;

      await db
        .update(alerts)
        .set({ lastNotifiedAt: now })
        .where(eq(alerts.id, existingAlert.id));
    } else {
      await db.insert(alerts).values({
        monitoredDbId,
        alertType,
        severity: hint.severity,
        fingerprint,
        details: hint.metadata,
        rootCauseHint: hint.description,
        firedAt: now,
        lastNotifiedAt: now,
      });
      log.info({ monitoredDbId, alertType, fingerprint }, "New alert fired");
    }

    await dispatchNotification(rule.channels as ChannelsConfig, {
      alertType,
      severity: hint.severity,
      databaseName: monitoredDb.name,
      environment: monitoredDb.environment,
      rootCauseHint: hint.description,
      details: hint.metadata,
      firedAt: now.toISOString(),
      dashboardUrl: `${config.dashboardBaseUrl}/databases/${monitoredDbId}/alerts`,
    }, fingerprint, log);
  }

  if (!completed) return;

  for (const alert of openAlerts) {
    if (
      alertSource(alert.fingerprint) !== completed.source ||
      activeFingerprints.has(alert.fingerprint) ||
      completed.keepOpen?.has(alert.fingerprint)
    ) {
      continue;
    }

    await db.update(alerts).set({ resolvedAt: new Date() }).where(eq(alerts.id, alert.id));
    log.info({ alertId: alert.id, fingerprint: alert.fingerprint }, "Alert resolved");

    const channels = ruleMap.get(alert.alertType)?.channels as ChannelsConfig | undefined;
    if (channels?.pagerduty?.routingKey) {
      await resolvePagerDutyAlert(channels.pagerduty.routingKey, alert.fingerprint, log);
    }
  }
}

async function dispatchNotification(
  channels: ChannelsConfig,
  payload: AlertPayload,
  fingerprint: string,
  log: FastifyBaseLogger
): Promise<void> {
  // Slack
  if (channels?.slack?.webhookUrl) {
    await sendSlackAlert(channels.slack.webhookUrl, payload, log);
  }

  // Email
  if (channels?.email?.smtpHost && channels.email.toAddresses?.length > 0) {
    await sendEmailAlert(channels.email, payload, log);
  }

  // Generic Webhook
  if (channels?.webhook?.url) {
    await sendWebhookAlert(channels.webhook.url, payload, log, channels.webhook.secret);
  }

  // PagerDuty
  if (channels?.pagerduty?.routingKey) {
    await sendPagerDutyAlert(channels.pagerduty.routingKey, payload, fingerprint, log);
  }

  // Microsoft Teams
  if (channels?.teams?.webhookUrl) {
    await sendTeamsAlert(channels.teams.webhookUrl, payload, log);
  }
}
