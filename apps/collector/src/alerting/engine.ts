import type { FastifyBaseLogger } from "fastify";
import { db, alerts, alertRules, incidents, monitoredDatabases } from "@pgvitals/db";
import { eq, and, inArray, isNull, desc } from "drizzle-orm";
import type { CollectionResult } from "../collector/connection-collector.js";
import type { GeneratedHint } from "../collector/rules-engine.js";
import { alertSource, generateFingerprint, hintToAlertType, type AlertSource, type AlertType } from "./fingerprint.js";
import { sendSlackAlert, type AlertPayload } from "./notifier.js";
import { isOn, type ChannelsConfig } from "./channels.js";
import { sendEmailAlert } from "./email-notifier.js";
import { sendWebhookAlert, resolvePagerDutyAlert, sendPagerDutyAlert, sendTeamsAlert } from "./webhook-notifier.js";
import { updateCause } from "../incidents/analyze.js";
import { groupOf } from "../incidents/groups.js";
import { trackProblems, withActivity, type IncidentRow } from "../incidents/track.js";
import { inUtc, type SavedCause } from "../incidents/types.js";
import { config } from "../config.js";

/* ===================================================================
   Alerting Engine — evaluates hints, keeps alerts and incidents, and
   sends one message per incident
   =================================================================== */

/** A message doesn't wait longer than this for the likely cause. */
const CAUSE_TIMEOUT_MS = 5_000;

interface DetectedAlert {
  type: AlertType;
  /** The incident it belongs to. */
  group: string;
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
 * Fires alerts for the given hints and adds them to incidents. A message is sent when an
 * incident gets its first alert, when it becomes critical, or as a reminder after the
 * cooldown, unless someone acknowledged it.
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
  const detected: DetectedAlert[] = [];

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

    detected.push({ type: alertType, group: groupOf(hint, hints), hint, severity: hint.severity, fingerprint });
  }

  const tracked = await trackProblems(monitoredDbId, hints, new Set(detected.map((d) => d.hint.ruleType)), completed);
  const now = new Date();
  const ids = new Map<string, string>();
  for (const { type, group, hint, severity, fingerprint } of detected) {
    const incidentId = tracked.open.get(group)?.id ?? null;
    const existing = openAlerts.find((a) => a.fingerprint === fingerprint);
    if (!existing) {
      const [created] = await db.insert(alerts).values({
        monitoredDbId, alertType: type, severity, fingerprint, incidentId,
        details: hint.metadata, rootCauseHint: hint.description, firedAt: now, lastSeenAt: now,
      }).returning({ id: alerts.id });
      ids.set(fingerprint, created.id);
      log.info({ monitoredDbId, alertType: type, fingerprint }, "New alert fired");
      continue;
    }
    ids.set(fingerprint, existing.id);
    const gotWorse = existing.severity === "warning" && severity === "critical";
    if (!gotWorse && existing.incidentId === incidentId) continue;
    await db.update(alerts)
      .set({ incidentId, ...(gotWorse ? { severity, details: hint.metadata, rootCauseHint: hint.description } : {}) })
      .where(eq(alerts.id, existing.id));
  }

  const seen = openAlerts.filter((a) => activeFingerprints.has(a.fingerprint)).map((a) => a.id);
  if (seen.length > 0) await db.update(alerts).set({ lastSeenAt: now }).where(inArray(alerts.id, seen));

  const causes = new Map<string, Promise<SavedCause | null>>();
  for (const incident of [...tracked.open.values(), ...tracked.ended]) {
    if (!tracked.changed.has(incident.groupKey)) continue;
    causes.set(incident.id, updateCause(incident).catch((err) => {
      log.warn({ err, incidentId: incident.id }, "Failed to look for the cause of an incident");
      return null;
    }));
  }

  for (const incident of tracked.open.values()) {
    const found = detected.filter((d) => d.group === incident.groupKey);
    if (found.length === 0) continue;
    const [worst] = [...found].sort(
      (a, b) => Number(b.severity === "critical") - Number(a.severity === "critical") || (b.hint.value ?? 0) - (a.hint.value ?? 0)
    );
    const rule = ruleMap.get(worst.type)!;

    // Announced by the version before incidents existed
    const known = openAlerts.find((a) => !a.incidentId && a.lastNotifiedAt && found.some((d) => d.fingerprint === a.fingerprint));
    if (!incident.lastNotifiedAt && known) {
      await db.update(incidents).set({ lastNotifiedAt: known.lastNotifiedAt, notifiedSeverity: known.severity }).where(eq(incidents.id, incident.id));
      continue;
    }

    const reason = whyToNotify(incident, worst.severity, rule.cooldownMinutes, now);
    if (!reason) continue;
    const channels = rule.channels as ChannelsConfig;
    // Two checks can see the same incident at once. Only the one that changes this row sends
    const [mine] = await db.update(incidents)
      .set({
        lastNotifiedAt: now, notifiedSeverity: worst.severity,
        activity: withActivity(incident, { at: now.toISOString(), kind: reason === "reminder" ? "reminded" : "sent", text: channelNames(channels) }),
      })
      .where(and(
        eq(incidents.id, incident.id),
        incident.lastNotifiedAt ? eq(incidents.lastNotifiedAt, incident.lastNotifiedAt) : isNull(incidents.lastNotifiedAt)
      ))
      .returning();
    if (!mine) continue;
    await db.update(alerts).set({ lastNotifiedAt: now }).where(inArray(alerts.id, found.map((d) => ids.get(d.fingerprint)!)));

    const cause = await Promise.race([
      causes.get(incident.id) ?? Promise.resolve(incident.cause as SavedCause | null),
      new Promise<null>((resolve) => setTimeout(resolve, CAUSE_TIMEOUT_MS, null).unref()),
    ]);
    const others = found.length - 1;
    await dispatchNotification(channels, {
      alertType: worst.type,
      severity: worst.severity,
      databaseName: monitoredDb.name,
      environment: monitoredDb.environment,
      rootCauseHint:
        worst.hint.description + (others > 0 ? `\n\nAnd ${others} more ${others === 1 ? "alert" : "alerts"} in this incident.` : ""),
      details: worst.hint.metadata,
      firedAt: now.toISOString(),
      dashboardUrl: `${config.dashboardBaseUrl}/databases/${monitoredDbId}/incidents?incident=${incident.id}`,
      alertCount: found.length,
      incident: {
        id: incident.id, title: incident.title, startedAt: incident.startedAt.toISOString(), reason,
        cause: cause && { title: cause.title, why: inUtc(cause.why), strength: cause.strength },
      },
    }, incidentKey(incident.id), log);
  }
  await Promise.all(causes.values());

  const pagerDuty = (types: AlertType[]) =>
    types.map((t) => (ruleMap.get(t)?.channels as ChannelsConfig | undefined)?.pagerduty?.routingKey).find(Boolean);
  // Also when the channel is off by now, or its incident would stay open for good
  const close = async (key: string, types: AlertType[]) => {
    const routingKey = pagerDuty(types);
    if (routingKey) await resolvePagerDutyAlert(routingKey, key, log);
  };
  const typesOf = (incident: IncidentRow) =>
    Object.keys(incident.problems as object).flatMap((rule) => hintToAlertType(rule) ?? []);

  for (const incident of tracked.ended) if (incident.lastNotifiedAt) await close(incidentKey(incident.id), typesOf(incident));
  if (!completed) return;

  const resolved: typeof openAlerts = [];
  for (const alert of openAlerts) {
    if (
      alertSource(alert.fingerprint) !== completed.source ||
      activeFingerprints.has(alert.fingerprint) ||
      completed.keepOpen?.has(alert.fingerprint)
    ) continue;
    await db.update(alerts).set({ resolvedAt: new Date() }).where(eq(alerts.id, alert.id));
    log.info({ alertId: alert.id, fingerprint: alert.fingerprint }, "Alert resolved");
    resolved.push(alert);
  }

  const left = openAlerts.filter((a) => !resolved.includes(a));
  await closeUnwanted([...tracked.open.values()], left, detected, hints, close, typesOf);
  await closeOldKeys(monitoredDbId, resolved, left, close);
}

type Reason = "new" | "worse" | "reminder";

function whyToNotify(incident: IncidentRow, severity: "warning" | "critical", cooldownMinutes: number, now: Date): Reason | null {
  if (!incident.lastNotifiedAt) return "new";
  if (severity === "critical" && incident.notifiedSeverity !== "critical") return "worse";
  const due = now.getTime() - incident.lastNotifiedAt.getTime() >= cooldownMinutes * 60_000;
  return due && !incident.acknowledgedAt ? "reminder" : null;
}

type Close = (key: string, types: AlertType[]) => Promise<void>;
const incidentKey = (id: string) => `incident:${id}`;

/** The problem goes on, but its alert was turned off or its limit raised: nobody wants to be paged for it any more. */
async function closeUnwanted(
  open: IncidentRow[],
  left: { incidentId: string | null }[],
  detected: DetectedAlert[],
  hints: GeneratedHint[],
  close: Close,
  typesOf: (incident: IncidentRow) => AlertType[]
) {
  for (const incident of open) {
    const seenNow = hints.some((h) => h.severity !== "info" && groupOf(h, hints) === incident.groupKey);
    if (!incident.lastNotifiedAt || !seenNow) continue;
    if (detected.some((d) => d.group === incident.groupKey) || left.some((a) => a.incidentId === incident.id)) continue;
    await db.update(incidents).set({ lastNotifiedAt: null, notifiedSeverity: null }).where(eq(incidents.id, incident.id));
    await close(incidentKey(incident.id), typesOf(incident));
  }
}

/** Before incidents existed, PagerDuty had one incident per alert type. Closes those that were still open. */
async function closeOldKeys(
  monitoredDbId: string,
  resolved: (typeof alerts.$inferSelect)[],
  left: (typeof alerts.$inferSelect)[],
  close: Close
) {
  const linked = [...resolved, ...left].flatMap((a) => (a.incidentId ? [a.incidentId] : []));
  const created = linked.length
    ? await db.select({ id: incidents.id, at: incidents.createdAt }).from(incidents).where(inArray(incidents.id, linked))
    : [];
  const isOld = (a: typeof alerts.$inferSelect) => {
    const incident = created.find((c) => c.id === a.incidentId);
    return !!a.lastNotifiedAt && (!incident || a.firedAt < incident.at);
  };
  const stillOpen = new Set(left.filter(isOld).map((a) => a.alertType));
  for (const type of new Set(resolved.filter(isOld).map((a) => a.alertType))) {
    if (!stillOpen.has(type)) await close(`${type}:${monitoredDbId}`, [type]);
  }
}

const NAMES = { slack: "Slack", email: "email", webhook: "webhook", pagerduty: "PagerDuty", teams: "Teams" } as const;
/** Undefined when no channel is on. */
const channelNames = (channels: ChannelsConfig | null) =>
  (Object.keys(NAMES) as (keyof typeof NAMES)[]).filter((c) => isOn(channels?.[c])).map((c) => NAMES[c]).join(", ") || undefined;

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
