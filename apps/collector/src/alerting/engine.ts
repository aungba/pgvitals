import type { FastifyBaseLogger } from "fastify";
import { db, alerts, alertRules, monitoredDatabases } from "@pgvitals/db";
import { eq, and, gt, isNull, desc } from "drizzle-orm";
import type { CollectionResult } from "../collector/connection-collector.js";
import type { GeneratedHint } from "../collector/rules-engine.js";
import { alertSource, generateFingerprint, hintToAlertType, type AlertSource, type AlertType } from "./fingerprint.js";
import { sendSlackAlert, type AlertPayload } from "./notifier.js";
import { isOn, type ChannelsConfig } from "./channels.js";
import { sendEmailAlert } from "./email-notifier.js";
import { sendWebhookAlert, resolvePagerDutyAlert, sendPagerDutyAlert, sendTeamsAlert } from "./webhook-notifier.js";
import { config } from "../config.js";

/* ===================================================================
   Alerting Engine — evaluates hints, deduplicates, fires alerts
   =================================================================== */

interface DetectedAlert {
  hint: GeneratedHint;
  severity: "warning" | "critical";
  fingerprint: string;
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
 * Fires alerts for the given hints: deduplicates them and notifies, with one message per
 * alert type. A type is announced when it starts, gets worse, or its cooldown is over.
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

  // Includes resolved alerts: when session IDs change at every check, each one is a new alert
  const longestCooldown = Math.max(0, ...rules.map((r) => r.cooldownMinutes));
  const recentlySent = await db
    .select({ type: alerts.alertType, severity: alerts.severity, sentAt: alerts.lastNotifiedAt })
    .from(alerts)
    .where(
      and(
        eq(alerts.monitoredDbId, monitoredDbId),
        gt(alerts.lastNotifiedAt, new Date(Date.now() - longestCooldown * 60_000))
      )
    );

  const activeFingerprints = new Set<string>();
  const detected = new Map<AlertType, DetectedAlert[]>();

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

    const sameType = detected.get(alertType) ?? [];
    sameType.push({ hint, severity: hint.severity, fingerprint });
    detected.set(alertType, sameType);
  }

  for (const [alertType, found] of detected) {
    const rule = ruleMap.get(alertType)!;
    const now = new Date();
    const [worst] = [...found].sort(
      (a, b) =>
        Number(b.severity === "critical") - Number(a.severity === "critical") ||
        (b.hint.value ?? 0) - (a.hint.value ?? 0)
    );

    // One message covers every alert of a type, so 47 stuck sessions don't send 47
    const sent = recentlySent.filter(
      (a) => a.type === alertType && now.getTime() - a.sentAt!.getTime() < rule.cooldownMinutes * 60_000
    );
    const notify =
      !openAlerts.some((a) => a.alertType === alertType) ||
      sent.length === 0 ||
      (worst.severity === "critical" && !sent.some((a) => a.severity === "critical"));

    const ids = new Map<string, string>();
    for (const { hint, severity, fingerprint } of found) {
      const existing = openAlerts.find((a) => a.fingerprint === fingerprint);
      if (!existing) {
        const [created] = await db.insert(alerts).values({
          monitoredDbId,
          alertType,
          severity,
          fingerprint,
          details: hint.metadata,
          rootCauseHint: hint.description,
          firedAt: now,
          lastNotifiedAt: notify ? now : null,
        }).returning({ id: alerts.id });
        ids.set(fingerprint, created.id);
        log.info({ monitoredDbId, alertType, fingerprint }, "New alert fired");
        continue;
      }

      ids.set(fingerprint, existing.id);
      const gotWorse = existing.severity === "warning" && severity === "critical";
      if (!notify && !gotWorse) continue;
      await db
        .update(alerts)
        .set({
          ...(notify ? { lastNotifiedAt: now } : {}),
          ...(gotWorse ? { severity, details: hint.metadata, rootCauseHint: hint.description } : {}),
        })
        .where(eq(alerts.id, existing.id));
    }

    if (!notify) continue;

    const others = found.length - 1;
    await dispatchNotification(rule.channels as ChannelsConfig, {
      alertType,
      severity: worst.severity,
      databaseName: monitoredDb.name,
      environment: monitoredDb.environment,
      rootCauseHint:
        worst.hint.description +
        (others > 0 ? `\n\nAnd ${others} more ${others === 1 ? "alert" : "alerts"} of this type.` : ""),
      details: worst.hint.metadata,
      firedAt: now.toISOString(),
      dashboardUrl: `${config.dashboardBaseUrl}/databases/${monitoredDbId}/alerts?alert=${ids.get(worst.fingerprint)}`,
      alertCount: found.length,
    }, pagerDutyKey(alertType, monitoredDbId), log);
  }

  if (!completed) return;

  const resolvedTypes = new Set<AlertType>();
  const stillOpen = new Set<AlertType>(detected.keys());

  for (const alert of openAlerts) {
    if (
      alertSource(alert.fingerprint) !== completed.source ||
      activeFingerprints.has(alert.fingerprint) ||
      completed.keepOpen?.has(alert.fingerprint)
    ) {
      stillOpen.add(alert.alertType);
      continue;
    }

    await db.update(alerts).set({ resolvedAt: new Date() }).where(eq(alerts.id, alert.id));
    log.info({ alertId: alert.id, fingerprint: alert.fingerprint }, "Alert resolved");
    resolvedTypes.add(alert.alertType);
  }

  for (const alertType of resolvedTypes) {
    if (stillOpen.has(alertType)) continue;
    const channels = ruleMap.get(alertType)?.channels as ChannelsConfig | undefined;
    // Also when the channel is off by now, or its incident would stay open for good
    if (channels?.pagerduty?.routingKey) {
      await resolvePagerDutyAlert(channels.pagerduty.routingKey, pagerDutyKey(alertType, monitoredDbId), log);
    }
  }
}

/** Alerts of one type share a PagerDuty incident, like they share a message. */
const pagerDutyKey = (alertType: AlertType, monitoredDbId: string) => `${alertType}:${monitoredDbId}`;

async function dispatchNotification(
  channels: ChannelsConfig,
  payload: AlertPayload,
  dedupKey: string,
  log: FastifyBaseLogger
): Promise<void> {
  // Slack
  if (isOn(channels?.slack) && channels.slack?.webhookUrl) {
    await sendSlackAlert(channels.slack.webhookUrl, payload, log);
  }

  // Email
  if (isOn(channels?.email) && channels.email?.smtpHost && channels.email.toAddresses?.length > 0) {
    await sendEmailAlert(channels.email, payload, log);
  }

  // Generic Webhook
  if (isOn(channels?.webhook) && channels.webhook?.url) {
    await sendWebhookAlert(channels.webhook.url, payload, log, channels.webhook.secret);
  }

  // PagerDuty
  if (isOn(channels?.pagerduty) && channels.pagerduty?.routingKey) {
    await sendPagerDutyAlert(channels.pagerduty.routingKey, payload, dedupKey, log);
  }

  // Microsoft Teams
  if (isOn(channels?.teams) && channels.teams?.webhookUrl) {
    await sendTeamsAlert(channels.teams.webhookUrl, payload, log);
  }
}
