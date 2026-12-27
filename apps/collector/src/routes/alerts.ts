import type { FastifyInstance } from "fastify";
import { db, alerts, alertRules, monitoredDatabases } from "@pgvitals/db";
import { eq, and, count, gte, isNotNull, isNull, lte, desc, inArray } from "drizzle-orm";
import { ALERT_DEFAULTS, createRecommendedRules, databaseChannels, loadRules } from "../alerting/default-rules.js";
import { completeChannels, publicChannels, testChannel } from "../alerting/channels.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { getLimits, requireFeature } from "../middleware/plan-limits.js";
import { verifyDbOwnership } from "../lib/db-ownership.js";

/* ===================================================================
   Alert Routes — CRUD for alerts and alert rules
   =================================================================== */

const PERCENT_OF_LIMIT = new Set(["connection_hog", "connection_exhaustion"]);

/** Returns what is wrong with a threshold, or null if it can be used. */
function thresholdError(alertType: string, value: unknown): string | null {
  if (!Number.isInteger(value) || (value as number) < 1) return "Threshold must be a whole number of 1 or more";
  if (PERCENT_OF_LIMIT.has(alertType) && (value as number) > 100) return "Threshold can't be over 100%";
  if (alertType === "lock_queue_storm" && (value as number) < 2) return "Threshold must be 2 sessions or more";
  return null;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_COOLDOWN = 7 * 24 * 60;

/** Returns what is wrong with a cooldown, or null if it can be used or wasn't sent. */
function cooldownError(value: unknown): string | null {
  if (value == null) return null;
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_COOLDOWN
    ? null
    : `Cooldown must be a whole number from 1 to ${MAX_COOLDOWN} minutes`;
}

/** Channels have secrets, so rules are sent without them. */
const publicRule = ({ channels: _channels, ...rule }: typeof alertRules.$inferSelect) => rule;

export default async function alertRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /api/databases/:id/alerts — List alerts for a database.
   * Query: ?status=active|resolved|all (default: all) &limit=50 &offset=0 &from= &to= (when it fired, ISO dates).
   * `total` counts all that match.
   */
  app.get<{ Params: { id: string }; Querystring: { status?: string; limit?: string; offset?: string; from?: string; to?: string } }>(
    "/api/databases/:id/alerts",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { id } = request.params;
        const status = request.query.status ?? "all";
        const limit = Math.min(Math.max(parseInt(request.query.limit ?? "50", 10) || 50, 1), 200);
        const offset = Math.max(parseInt(request.query.offset ?? "0", 10) || 0, 0);
        const [from, to] = [request.query.from, request.query.to].map((d) => (d ? new Date(d) : undefined));
        if ([from, to].some((d) => d && Number.isNaN(d.getTime()))) {
          return reply.status(400).send({ error: "from and to must be dates" });
        }

        // Verify database belongs to this org
        if (!await verifyDbOwnership(id, request.auth.orgId)) {
          return reply.status(404).send({ error: "Database not found" });
        }

        const matching = and(
          eq(alerts.monitoredDbId, id),
          status === "active" ? isNull(alerts.resolvedAt) : undefined,
          status === "resolved" ? isNotNull(alerts.resolvedAt) : undefined,
          from && gte(alerts.firedAt, from),
          to && lte(alerts.firedAt, to)
        );
        const [results, [{ total }]] = await Promise.all([
          // The id settles the order of alerts that fired together, or pages would overlap
          db.select().from(alerts).where(matching).orderBy(desc(alerts.firedAt), desc(alerts.id)).limit(limit).offset(offset),
          db.select({ total: count() }).from(alerts).where(matching),
        ]);

        return reply.send({ alerts: results, total });
      } catch (err) {
        request.log.error({ err }, "Failed to list alerts");
        return reply.status(500).send({ error: "Failed to list alerts" });
      }
    }
  );

  /**
   * GET /api/databases/:id/alerts/active — List unresolved alerts only.
   */
  app.get<{ Params: { id: string } }>(
    "/api/databases/:id/alerts/active",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { id } = request.params;

        // Verify database belongs to this org
        if (!await verifyDbOwnership(id, request.auth.orgId)) {
          return reply.status(404).send({ error: "Database not found" });
        }

        const activeAlerts = await db
          .select()
          .from(alerts)
          .where(
            and(eq(alerts.monitoredDbId, id), isNull(alerts.resolvedAt))
          )
          .orderBy(desc(alerts.firedAt));

        return reply.send({ alerts: activeAlerts });
      } catch (err) {
        request.log.error({ err }, "Failed to list active alerts");
        return reply.status(500).send({ error: "Failed to list active alerts" });
      }
    }
  );

  /**
   * GET /api/databases/:id/alerts/:alertId — One alert, for the links in messages.
   */
  app.get<{ Params: { id: string; alertId: string } }>(
    "/api/databases/:id/alerts/:alertId",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { id, alertId } = request.params;
        const known = UUID.test(alertId) && (await verifyDbOwnership(id, request.auth.orgId));
        const [alert] = known
          ? await db.select().from(alerts).where(and(eq(alerts.id, alertId), eq(alerts.monitoredDbId, id))).limit(1)
          : [];
        if (!alert) return reply.status(404).send({ error: "Alert not found" });
        return reply.send({ alert });
      } catch (err) {
        request.log.error({ err }, "Failed to get alert");
        return reply.status(500).send({ error: "Failed to get alert" });
      }
    }
  );

  /**
   * GET /api/databases/:id/alert-rules — A database's alert rules and channels, and the defaults.
   */
  app.get<{ Params: { id: string } }>(
    "/api/databases/:id/alert-rules",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      try {
        const { id } = request.params;

        // Verify database belongs to this org
        if (!await verifyDbOwnership(id, request.auth.orgId)) {
          return reply.status(404).send({ error: "Database not found" });
        }

        const { planTier, isTrialActive, role } = request.auth;
        const access = !getLimits(planTier, isTrialActive).alertingEnabled ? "plan" : role === "member" ? "view" : "edit";
        const rules = await loadRules(id);
        const { channels, differ } = databaseChannels(rules);
        return reply.send({ rules: rules.map(publicRule), defaults: ALERT_DEFAULTS, channels: publicChannels(channels), channelsDiffer: differ, access });
      } catch (err) {
        request.log.error({ err }, "Failed to list alert rules");
        return reply.status(500).send({ error: "Failed to list alert rules" });
      }
    }
  );

  /**
   * POST /api/databases/:id/alert-rules/recommended — Turn on the recommended alerts that have no rule yet.
   */
  app.post<{ Params: { id: string } }>(
    "/api/databases/:id/alert-rules/recommended",
    { preHandler: [authMiddleware, requireRole('owner', 'admin'), requireFeature('alertingEnabled')] },
    async (request, reply) => {
      try {
        const { id } = request.params;
        if (!await verifyDbOwnership(id, request.auth.orgId)) {
          return reply.status(404).send({ error: "Database not found" });
        }
        await db.transaction((tx) => createRecommendedRules(tx, id));
        return reply.send({ rules: (await loadRules(id)).map(publicRule) });
      } catch (err) {
        request.log.error({ err }, "Failed to turn on recommended alerts");
        return reply.status(500).send({ error: "Failed to turn on recommended alerts" });
      }
    }
  );

  /**
   * PUT /api/databases/:id/alert-channels — Set where all of a database's alerts are sent.
   * An empty secret keeps the saved one, null removes it.
   */
  app.put<{ Params: { id: string }; Body: { channels: Record<string, unknown> } }>(
    "/api/databases/:id/alert-channels",
    { preHandler: [authMiddleware, requireRole('owner', 'admin'), requireFeature('alertingEnabled')] },
    async (request, reply) => {
      try {
        const { id } = request.params;
        if (!await verifyDbOwnership(id, request.auth.orgId)) {
          return reply.status(404).send({ error: "Database not found" });
        }
        const rules = await loadRules(id);
        const result = completeChannels(request.body?.channels, databaseChannels(rules).channels);
        if ("error" in result) return reply.status(400).send({ error: result.error });
        const { channels } = result;
        const updated = await db
          .update(alertRules)
          .set({ channels, updatedAt: new Date() })
          .where(eq(alertRules.monitoredDbId, id))
          .returning({ id: alertRules.id });
        if (updated.length === 0) {
          return reply.status(409).send({ error: "Turn on at least one alert first" });
        }
        return reply.send({ channels: publicChannels(channels) });
      } catch (err) {
        request.log.error({ err }, "Failed to save alert channels");
        return reply.status(500).send({ error: "Failed to save alert channels" });
      }
    }
  );

  /**
   * POST /api/databases/:id/alert-rules — Create or update an alert rule (upsert by alert_type).
   */
  app.post<{
    Params: { id: string };
    Body: {
      alertType: string;
      thresholdValue: number;
      cooldownMinutes?: number;
      enabled?: boolean;
    };
  }>(
    "/api/databases/:id/alert-rules",
    { preHandler: [authMiddleware, requireRole('owner', 'admin'), requireFeature('alertingEnabled')] },
    async (request, reply) => {
      try {
        const { id } = request.params;
        const { alertType, thresholdValue, cooldownMinutes, enabled } =
          request.body;

        if (!alertType || thresholdValue == null) {
          return reply
            .status(400)
            .send({ error: "alertType and thresholdValue are required" });
        }
        const invalid = thresholdError(alertType, thresholdValue) ?? cooldownError(cooldownMinutes);
        if (invalid) return reply.status(400).send({ error: invalid });

        // Verify database belongs to this org
        if (!await verifyDbOwnership(id, request.auth.orgId)) {
          return reply.status(404).send({ error: "Database not found" });
        }

        // Check if rule already exists for this db + alertType
        const [existing] = await db
          .select()
          .from(alertRules)
          .where(
            and(
              eq(alertRules.monitoredDbId, id),
              eq(alertRules.alertType, alertType as typeof alertRules.alertType.enumValues[number])
            )
          )
          .limit(1);

        const now = new Date();

        if (existing) {
          // Update existing rule
          const [updated] = await db
            .update(alertRules)
            .set({
              thresholdValue,
              cooldownMinutes: cooldownMinutes ?? existing.cooldownMinutes,
              enabled: enabled ?? existing.enabled,
              updatedAt: now,
            })
            .where(eq(alertRules.id, existing.id))
            .returning();

          return reply.send({ rule: publicRule(updated) });
        } else {
          // Create new rule
          const [created] = await db
            .insert(alertRules)
            .values({
              monitoredDbId: id,
              alertType: alertType as typeof alertRules.alertType.enumValues[number],
              thresholdValue,
              cooldownMinutes: cooldownMinutes ?? 15,
              enabled: enabled ?? true,
              channels: databaseChannels(await loadRules(id)).channels,
            })
            .returning();

          return reply.status(201).send({ rule: publicRule(created) });
        }
      } catch (err) {
        request.log.error({ err }, "Failed to create/update alert rule");
        return reply.status(500).send({ error: "Failed to create/update alert rule" });
      }
    }
  );

  /**
   * PUT /api/databases/:id/alert-rules/:ruleId — Update a specific rule.
   */
  app.put<{
    Params: { id: string; ruleId: string };
    Body: {
      thresholdValue?: number;
      cooldownMinutes?: number;
      enabled?: boolean;
    };
  }>(
    "/api/databases/:id/alert-rules/:ruleId",
    { preHandler: [authMiddleware, requireRole('owner', 'admin'), requireFeature('alertingEnabled')] },
    async (request, reply) => {
      try {
        const { id, ruleId } = request.params;
        const { thresholdValue, cooldownMinutes, enabled } =
          request.body;

        // Verify database belongs to this org
        if (!await verifyDbOwnership(id, request.auth.orgId)) {
          return reply.status(404).send({ error: "Database not found" });
        }

        const badCooldown = cooldownError(cooldownMinutes);
        if (badCooldown) return reply.status(400).send({ error: badCooldown });
        if (thresholdValue != null) {
          const [rule] = await db
            .select({ alertType: alertRules.alertType })
            .from(alertRules)
            .where(and(eq(alertRules.id, ruleId), eq(alertRules.monitoredDbId, id)))
            .limit(1);
          if (!rule) return reply.status(404).send({ error: "Alert rule not found" });
          const invalid = thresholdError(rule.alertType, thresholdValue);
          if (invalid) return reply.status(400).send({ error: invalid });
        }

        const updateData: Record<string, unknown> = { updatedAt: new Date() };
        if (thresholdValue != null) updateData.thresholdValue = thresholdValue;
        if (cooldownMinutes != null) updateData.cooldownMinutes = cooldownMinutes;
        if (enabled != null) updateData.enabled = enabled;

        const [updated] = await db
          .update(alertRules)
          .set(updateData)
          .where(and(eq(alertRules.id, ruleId), eq(alertRules.monitoredDbId, id)))
          .returning();

        if (!updated) {
          return reply.status(404).send({ error: "Alert rule not found" });
        }

        return reply.send({ rule: publicRule(updated) });
      } catch (err) {
        request.log.error({ err }, "Failed to update alert rule");
        return reply.status(500).send({ error: "Failed to update alert rule" });
      }
    }
  );

  /**
   * DELETE /api/databases/:id/alert-rules/:ruleId — Delete a rule.
   */
  app.delete<{ Params: { id: string; ruleId: string } }>(
    "/api/databases/:id/alert-rules/:ruleId",
    { preHandler: [authMiddleware, requireRole('owner', 'admin'), requireFeature('alertingEnabled')] },
    async (request, reply) => {
      try {
        const { id, ruleId } = request.params;

        // Verify database belongs to this org
        if (!await verifyDbOwnership(id, request.auth.orgId)) {
          return reply.status(404).send({ error: "Database not found" });
        }

        const [deleted] = await db
          .delete(alertRules)
          .where(and(eq(alertRules.id, ruleId), eq(alertRules.monitoredDbId, id)))
          .returning({ id: alertRules.id });

        if (!deleted) {
          return reply.status(404).send({ error: "Alert rule not found" });
        }

        return reply.send({ success: true });
      } catch (err) {
        request.log.error({ err }, "Failed to delete alert rule");
        return reply.status(500).send({ error: "Failed to delete alert rule" });
      }
    }
  );

  /**
   * POST /api/databases/:id/alert-rules/test — Send a test message through one channel.
   * `config` has the channel's settings; secrets that are left out are the saved ones.
   */
  app.post<{ Params: { id: string }; Body: { channel?: string; config?: Record<string, unknown> } }>(
    "/api/databases/:id/alert-rules/test",
    { preHandler: [authMiddleware, requireRole('owner', 'admin'), requireFeature('alertingEnabled')] },
    async (request, reply) => {
      try {
        const { id } = request.params;
        const [database] = await db
          .select({ name: monitoredDatabases.name })
          .from(monitoredDatabases)
          .where(and(eq(monitoredDatabases.id, id), eq(monitoredDatabases.orgId, request.auth.orgId)))
          .limit(1);
        if (!database) return reply.status(404).send({ error: "Database not found" });

        const { channel, config } = request.body ?? {};
        const saved = databaseChannels(await loadRules(id)).channels;
        const result = await testChannel(channel, config, saved, database.name, request.log);
        return reply.status(result.success ? 200 : 400).send(result);
      } catch (err) {
        request.log.error({ err }, "Failed to send test notification");
        return reply.status(500).send({ error: "Failed to send test notification" });
      }
    }
  );

  /**
   * PATCH /api/alerts/:id/feedback — Submit feedback on an alert's usefulness
   */
  app.patch<{ Params: { id: string }; Body: { feedback: string } }>(
    "/api/alerts/:id/feedback",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      const { id } = request.params;
      const { feedback } = request.body as { feedback: string };

      if (!feedback || !["useful", "not_useful"].includes(feedback)) {
        return reply.status(400).send({ error: "feedback must be 'useful' or 'not_useful'" });
      }

      try {
        const [updated] = await db
          .update(alerts)
          .set({ feedback, feedbackAt: new Date() })
          .where(
            and(
              eq(alerts.id, id),
              inArray(
                alerts.monitoredDbId,
                db
                  .select({ id: monitoredDatabases.id })
                  .from(monitoredDatabases)
                  .where(eq(monitoredDatabases.orgId, request.auth.orgId))
              )
            )
          )
          .returning({ id: alerts.id });

        if (!updated) {
          return reply.status(404).send({ error: "Alert not found" });
        }

        return reply.send({ success: true });
      } catch (err) {
        request.log.error({ err }, "Failed to update alert feedback");
        return reply.status(500).send({ error: "Failed to update feedback" });
      }
    }
  );
}
