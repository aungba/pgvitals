"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import {
  getDatabase,
  getAlerts,
  getAlertSettings,
  saveAlertChannels,
  turnOnRecommendedAlerts,
  createAlertRule,
  updateAlertRule,
  setCpuCores,
  testAlertNotification,
  submitAlertFeedback,
} from "../../../lib/api";
import type { Database, Alert, AlertChannels, AlertSettings } from "../../../lib/api";
import AlertHistory from "../../../components/AlertHistory";

/* ===================================================================
   Alert Management Page — configure rules + view alert history
   =================================================================== */

interface AlertTypeInfo {
  type: string;
  name: string;
  description: string;
  /** Left out when the check has no adjustable threshold */
  unit?: string;
  min?: number;
}

/** Thresholds, and which alerts are recommended, come from the API. */
const ALERT_TYPES: AlertTypeInfo[] = [
  {
    type: "idle_in_transaction",
    name: "Idle in Transaction",
    description:
      "Alert when a session stays in 'idle in transaction' state for at least this long.",
    unit: "seconds",
  },
  {
    type: "connection_hog",
    name: "Connection Hog",
    description:
      "Alert when a single application uses at least this share of max_connections, across every database on the server.",
    unit: "percent",
  },
  {
    type: "blocking_chain",
    name: "Blocking Chain",
    description:
      "Alert when a query is blocked by another transaction for at least this long.",
    unit: "seconds",
  },
  {
    type: "connection_exhaustion",
    name: "Connection Exhaustion",
    description:
      "Alert when connections to the whole server reach this share of max_connections, or when the server is full and refuses new ones.",
    unit: "percent",
  },
  {
    type: "connection_spike",
    name: "Connection Spike",
    description:
      "Alert when connection count increases by at least this much since the previous check.",
    unit: "percent",
  },
  {
    type: "cpu_pressure",
    name: "CPU Pressure",
    description:
      "Alert when the queries using or waiting for CPU reach this share of the server's cores, averaged over 6 checks. 100% means one per core. This is an estimate: PostgreSQL doesn't report CPU usage.",
    unit: "percent",
  },
  {
    type: "monitoring_failure",
    name: "Monitoring Failure",
    description:
      "Alert when PG Vitals can't collect data this many times in a row, for example because the database is down or refuses connections.",
    unit: "failed checks",
  },
  {
    type: "plan_regression",
    name: "Plan Regression",
    description:
      "Alert when a query switches to a much more expensive plan: 30% higher cost, or a lost index.",
  },
  {
    type: "lock_queue_storm",
    name: "Lock Queue",
    description: "Alert as soon as one session blocks at least this many others.",
    unit: "blocked sessions",
    min: 2,
  },
  {
    type: "replication_lag",
    name: "Replication Lag",
    description:
      "Alert when a replica is at least this far behind, or stops streaming. Only for databases with replicas.",
    unit: "seconds",
  },
  {
    type: "wal_retention_risk",
    name: "WAL Retention",
    description:
      "Alert when a replication slot makes the server keep at least this much WAL, which can fill the disk.",
    unit: "MB",
  },
  {
    type: "replication_slot_stalled",
    name: "Stalled Replication Slot",
    description:
      "Alert when a replication slot has no connected consumer. Also fires while a consumer restarts, so WAL Retention is usually the better choice.",
  },
];

export default function AlertsPage() {
  const params = useParams();
  const id = params.id as string;

  const [database, setDatabase] = useState<Database | null>(null);
  const [settings, setSettings] = useState<AlertSettings | null>(null);
  const [alertList, setAlertList] = useState<Alert[]>([]);
  const [filter, setFilter] = useState<"all" | "active" | "resolved">("all");
  const [loading, setLoading] = useState(true);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<{ type: string; message: string } | null>(null);
  const [channelsSaved, setChannelsSaved] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [cpuCores, setCpuCoresInput] = useState("");
  const [testStatus, setTestStatus] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState(587);
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpPass, setSmtpPass] = useState("");
  const [useTls, setUseTls] = useState(true);
  const [fromAddress, setFromAddress] = useState("");
  const [toAddresses, setToAddresses] = useState("");
  const [ruleStates, setRuleStates] = useState<
    Record<
      string,
      { threshold: number; cooldown: number; enabled: boolean }
    >
  >({});
  const [pagerdutyKey, setPagerdutyKey] = useState("");
  const [teamsWebhookUrl, setTeamsWebhookUrl] = useState("");
  const [genericWebhookUrl, setGenericWebhookUrl] = useState("");
  const [genericWebhookSecret, setGenericWebhookSecret] = useState("");

  const showChannels = (channels: AlertChannels) => {
    setWebhookUrl(channels.slack?.webhookUrl ?? "");
    setPagerdutyKey(channels.pagerduty?.routingKey ?? "");
    setTeamsWebhookUrl(channels.teams?.webhookUrl ?? "");
    setGenericWebhookUrl(channels.webhook?.url ?? "");
    setGenericWebhookSecret(channels.webhook?.secret ?? "");
    setEmailEnabled(!!channels.email);
    if (channels.email) {
      setSmtpHost(channels.email.smtpHost);
      setSmtpPort(channels.email.smtpPort);
      setSmtpUser(channels.email.smtpUser);
      setSmtpPass(channels.email.smtpPass);
      setUseTls(channels.email.useTls);
      setFromAddress(channels.email.fromAddress);
      setToAddresses(channels.email.toAddresses.join(", "));
    }
  };

  /** Shows saved rules. With `only`, leaves unsaved changes to the other rules alone. */
  const showRules = (next: AlertSettings, only?: string) => {
    setSettings(next);
    setRuleStates((prev) => {
      const states = { ...prev };
      for (const { alertType, thresholdValue } of next.defaults) {
        if (only && alertType !== only) continue;
        const saved = next.rules.find((r) => r.alertType === alertType);
        states[alertType] = {
          threshold: saved?.thresholdValue ?? thresholdValue,
          cooldown: saved?.cooldownMinutes ?? 15,
          enabled: saved?.enabled ?? false,
        };
      }
      return states;
    });
  };

  useEffect(() => {
    Promise.all([getDatabase(id), getAlertSettings(id)])
      .then(([db, next]) => {
        setDatabase(db);
        setCpuCoresInput(db.cpuCores?.toString() ?? "");
        showRules(next);
        showChannels(next.channels);
      })
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    getAlerts(id, filter).then(setAlertList).catch(() => {});
  }, [id, filter]);

  // Auto-refresh alerts
  useEffect(() => {
    const interval = setInterval(async () => {
      try {
        const als = await getAlerts(id, filter);
        setAlertList(als);
      } catch {
        // ignore
      }
    }, 30_000);
    return () => clearInterval(interval);
  }, [id, filter]);

  const handleSaveRule = async (alertType: string) => {
    const state = ruleStates[alertType];
    if (!state) return;

    setSaving(alertType);
    setSaveError(null);
    try {
      if (alertType === "cpu_pressure") {
        if (state.enabled && !cpuCores) throw new Error("Enter the number of CPU cores first");
        await setCpuCores(id, cpuCores ? Number(cpuCores) : null);
      }
      const existing = settings?.rules.find((r) => r.alertType === alertType);
      const values = {
        thresholdValue: state.threshold,
        cooldownMinutes: state.cooldown,
        enabled: state.enabled,
      };
      if (existing) {
        await updateAlertRule(id, existing.id, values);
      } else {
        await createAlertRule(id, { alertType, ...values });
      }
      showRules(await getAlertSettings(id), alertType);
    } catch (err) {
      setSaveError({
        type: alertType,
        message: err instanceof Error ? err.message : "Couldn't save the rule",
      });
    } finally {
      setSaving(null);
    }
  };

  const handleTurnOnRecommended = async () => {
    setSaving("recommended");
    setSaveError(null);
    try {
      const missing = missingRecommended.map((d) => d.alertType);
      await turnOnRecommendedAlerts(id);
      const next = await getAlertSettings(id);
      for (const type of missing) showRules(next, type);
    } catch (err) {
      setSaveError({
        type: "recommended",
        message: err instanceof Error ? err.message : "Couldn't turn on the alerts",
      });
    } finally {
      setSaving(null);
    }
  };

  const handleSaveChannels = async () => {
    setSaving("channels");
    setSaveError(null);
    setChannelsSaved(false);
    try {
      const recipients = toAddresses.split(",").map((s) => s.trim()).filter(Boolean);
      if (emailEnabled && (!smtpHost || recipients.length === 0)) {
        throw new Error("Enter the SMTP host and at least one recipient, or turn email alerts off");
      }
      const channels: AlertChannels = {
        ...(webhookUrl && { slack: { webhookUrl } }),
        ...(emailEnabled && {
          email: { smtpHost, smtpPort, smtpUser, smtpPass, useTls, fromAddress, toAddresses: recipients },
        }),
        ...(pagerdutyKey && { pagerduty: { routingKey: pagerdutyKey } }),
        ...(teamsWebhookUrl && { teams: { webhookUrl: teamsWebhookUrl } }),
        ...(genericWebhookUrl && {
          webhook: { url: genericWebhookUrl, ...(genericWebhookSecret && { secret: genericWebhookSecret }) },
        }),
      };
      await saveAlertChannels(id, channels);
      setSettings(await getAlertSettings(id));
      setChannelsSaved(true);
    } catch (err) {
      setSaveError({
        type: "channels",
        message: err instanceof Error ? err.message : "Couldn't save the channels",
      });
    } finally {
      setSaving(null);
    }
  };

  const handleTestSlack = async () => {
    if (!webhookUrl) return;
    setTestStatus(null);
    try {
      await testAlertNotification(id, { webhookUrl });
      setTestStatus({ type: "success", message: "Slack test sent!" });
    } catch {
      setTestStatus({ type: "error", message: "Failed to send Slack test" });
    }
    setTimeout(() => setTestStatus(null), 4000);
  };

  const handleTestEmail = async () => {
    if (!smtpHost || !toAddresses) return;
    setTestStatus(null);
    try {
      await testAlertNotification(id, {
        emailConfig: {
          smtpHost, smtpPort, smtpUser, smtpPass, useTls, fromAddress,
          toAddresses: toAddresses.split(",").map((s: string) => s.trim()).filter(Boolean),
        },
      });
      setTestStatus({ type: "success", message: "Email test sent!" });
    } catch {
      setTestStatus({ type: "error", message: "Failed to send email test" });
    }
    setTimeout(() => setTestStatus(null), 4000);
  };

  const updateRuleState = (
    alertType: string,
    field: "threshold" | "cooldown" | "enabled",
    value: number | boolean
  ) => {
    setRuleStates((prev) => ({
      ...prev,
      [alertType]: { ...prev[alertType], [field]: value },
    }));
  };

  const missingRecommended = (settings?.defaults ?? []).filter(
    (d) => d.recommended && !settings?.rules.some((r) => r.alertType === d.alertType)
  );
  const nameOf = (type: string) => ALERT_TYPES.find((at) => at.type === type)?.name ?? type;

  if (loading) {
    return (
      <div className="animate-fade-in">
        <div className="skeleton" style={{ width: 300, height: 32, marginBottom: 16 }} />
        <div className="skeleton" style={{ width: 160, height: 18, marginBottom: 40 }} />
        <div className="skeleton" style={{ height: 400, borderRadius: "var(--radius-lg)" }} />
      </div>
    );
  }

  return (
    <div className="animate-fade-in">
      {/* Header */}
      <div className="detail-header">
        <div className="detail-header-left">
          <Link
            href={`/databases/${id}`}
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: 36,
              height: 36,
              borderRadius: "var(--radius-md)",
              background: "var(--surface-alt)",
              border: "1px solid var(--border)",
              color: "var(--text-secondary)",
              fontSize: "1rem",
              transition: "all var(--transition-fast)",
              flexShrink: 0,
            }}
            title="Back to database"
          >
            ←
          </Link>
          <div>
            <h1>Alerts — {database?.name}</h1>
            <p className="text-secondary" style={{ fontSize: "0.9rem" }}>
              Configure alert rules and notification channels
            </p>
          </div>
        </div>
      </div>

      {loadFailed && (
        <div className="alert alert-error" role="alert">
          <span>Couldn't load the alert settings. Reload the page to try again.</span>
        </div>
      )}

      {missingRecommended.length > 0 && (
        <div
          className="glass-card-static"
          style={{
            padding: "var(--space-lg)",
            marginBottom: "var(--space-xl)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "var(--space-md)",
          }}
        >
          <div style={{ flex: "1 1 280px" }}>
            <div style={{ fontWeight: 600 }}>
              {missingRecommended.length} recommended {missingRecommended.length === 1 ? "alert is" : "alerts are"} off
            </div>
            <div style={{ fontSize: "0.85rem", color: "var(--text-secondary)", marginTop: 4 }}>
              {missingRecommended.map((d) => nameOf(d.alertType)).join(", ")}
            </div>
            {saveError?.type === "recommended" && (
              <div role="alert" style={{ color: "var(--signal-critical)", fontSize: "0.85rem", marginTop: 8 }}>
                {saveError.message}
              </div>
            )}
          </div>
          <button className="btn-primary" onClick={handleTurnOnRecommended} disabled={saving === "recommended"}>
            {saving === "recommended" ? "Turning on…" : "Turn on recommended alerts"}
          </button>
        </div>
      )}

      {settings && settings.rules.some((r) => r.enabled) && Object.keys(settings.channels).length === 0 && (
        <div className="alert alert-warning">
          <span>Alerts only show here. Add a channel below to be notified.</span>
        </div>
      )}
      {settings?.channelsDiffer && (
        <div className="alert alert-warning">
          <span>Some alerts are sent to different channels. Save channels to send every alert to the ones below.</span>
        </div>
      )}

      {/* Slack Webhook Config */}
      <div className="section-title">Notification Channel</div>
      <div
        className="glass-card-static"
        style={{
          padding: "var(--space-lg)",
          marginBottom: "var(--space-xl)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            gap: "var(--space-md)",
            flexWrap: "wrap",
          }}
        >
          <div style={{ flex: 1, minWidth: 280 }}>
            <label className="form-label" htmlFor="slack-url">Slack Webhook URL</label>
            <input
              id="slack-url"
              type="url"
              className="form-input"
              placeholder="https://hooks.slack.com/services/..."
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
            />
          </div>
          <button
            className="btn-secondary"
            onClick={handleTestSlack}
            disabled={!webhookUrl}
            style={{ height: 44 }}
          >
            🧪 Test
          </button>
        </div>
        {testStatus && (
          <div
            className={`alert ${
              testStatus.type === "success" ? "alert-success" : "alert-error"
            }`}
            style={{ marginTop: "var(--space-md)", marginBottom: 0 }}
          >
            <span>{testStatus.type === "success" ? "✅" : "⚠️"}</span>
            <span>{testStatus.message}</span>
          </div>
        )}
      </div>

      {/* Email SMTP Config */}
      <div className="section-title" style={{ marginTop: "var(--space-lg)" }}>Email Notifications</div>
      <div
        className="glass-card-static"
        style={{
          padding: "var(--space-lg)",
          marginBottom: "var(--space-xl)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-md)", marginBottom: "var(--space-md)" }}>
          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={emailEnabled}
              onChange={(e) => setEmailEnabled(e.target.checked)}
              style={{ width: 18, height: 18, accentColor: "var(--brand)" }}
            />
            <span style={{ fontWeight: 500 }}>Enable Email Alerts</span>
          </label>
        </div>
        {emailEnabled && (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-md)" }}>
            <div>
              <label className="form-label">SMTP Host</label>
              <input
                type="text"
                className="form-input"
                placeholder="smtp.gmail.com"
                value={smtpHost}
                onChange={(e) => setSmtpHost(e.target.value)}
              />
            </div>
            <div>
              <label className="form-label">SMTP Port</label>
              <input
                type="number"
                className="form-input"
                placeholder="587"
                value={smtpPort}
                onChange={(e) => setSmtpPort(parseInt(e.target.value, 10) || 587)}
              />
            </div>
            <div>
              <label className="form-label">Username</label>
              <input
                type="text"
                className="form-input"
                placeholder="alerts@yourcompany.com"
                value={smtpUser}
                onChange={(e) => setSmtpUser(e.target.value)}
              />
            </div>
            <div>
              <label className="form-label">Password</label>
              <input
                type="password"
                className="form-input"
                placeholder="••••••••"
                value={smtpPass}
                onChange={(e) => setSmtpPass(e.target.value)}
              />
            </div>
            <div>
              <label className="form-label">From Address</label>
              <input
                type="email"
                className="form-input"
                placeholder="alerts@yourcompany.com"
                value={fromAddress}
                onChange={(e) => setFromAddress(e.target.value)}
              />
            </div>
            <div style={{ display: "flex", alignItems: "flex-end", gap: 8 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", marginBottom: 12 }}>
                <input
                  type="checkbox"
                  checked={useTls}
                  onChange={(e) => setUseTls(e.target.checked)}
                  style={{ width: 18, height: 18, accentColor: "var(--brand)" }}
                />
                <span style={{ fontSize: "0.9rem" }}>Use TLS</span>
              </label>
            </div>
            <div style={{ gridColumn: "1 / -1" }}>
              <label className="form-label">Recipients (comma-separated)</label>
              <input
                type="text"
                className="form-input"
                placeholder="dba@company.com, team@company.com"
                value={toAddresses}
                onChange={(e) => setToAddresses(e.target.value)}
              />
            </div>
            <div style={{ gridColumn: "1 / -1" }}>
              <button
                className="btn-secondary"
                onClick={handleTestEmail}
                disabled={!smtpHost || !toAddresses}
                style={{ height: 44 }}
              >
                📧 Send Test Email
              </button>
            </div>
          </div>
        )}
        {testStatus && (
          <div
            className={`alert ${
              testStatus.type === "success" ? "alert-success" : "alert-error"
            }`}
            style={{ marginTop: "var(--space-md)", marginBottom: 0 }}
          >
            <span>{testStatus.type === "success" ? "✅" : "⚠️"}</span>
            <span>{testStatus.message}</span>
          </div>
        )}
      </div>

      {/* Additional Channels */}
      <div className="section-title">Additional Channels</div>
      <div className="glass-card-static" style={{ padding: "var(--space-lg)", marginBottom: "var(--space-xl)" }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: "var(--space-lg)" }}>
          {/* PagerDuty */}
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: "1.1rem" }}>🔔</span>
              <span style={{ fontWeight: 600, fontSize: "0.9rem" }}>PagerDuty</span>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="pagerduty-key">Routing Key</label>
              <input
                id="pagerduty-key"
                type="text"
                className="form-input"
                placeholder="PagerDuty Events API v2 routing key"
                value={pagerdutyKey}
                onChange={(e) => setPagerdutyKey(e.target.value)}
              />
            </div>
          </div>

          {/* Microsoft Teams */}
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: "1.1rem" }}>💬</span>
              <span style={{ fontWeight: 600, fontSize: "0.9rem" }}>Microsoft Teams</span>
            </div>
            <div className="form-group">
              <label className="form-label">Webhook URL</label>
              <input
                type="url"
                className="form-input"
                placeholder="https://outlook.office.com/webhook/..."
                value={teamsWebhookUrl}
                onChange={(e) => setTeamsWebhookUrl(e.target.value)}
              />
            </div>
          </div>

          {/* Generic Webhook */}
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <span style={{ fontSize: "1.1rem" }}>🔗</span>
              <span style={{ fontWeight: 600, fontSize: "0.9rem" }}>Generic Webhook</span>
            </div>
            <div className="form-group" style={{ marginBottom: 8 }}>
              <label className="form-label">Webhook URL</label>
              <input
                type="url"
                className="form-input"
                placeholder="https://your-service.com/webhook"
                value={genericWebhookUrl}
                onChange={(e) => setGenericWebhookUrl(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label">Signing Secret (optional)</label>
              <input
                type="password"
                className="form-input"
                placeholder="HMAC-SHA256 shared secret"
                value={genericWebhookSecret}
                onChange={(e) => setGenericWebhookSecret(e.target.value)}
              />
            </div>
          </div>
        </div>
      </div>

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "var(--space-md)",
          marginBottom: "var(--space-xl)",
        }}
      >
        <button className="btn-primary" onClick={handleSaveChannels} disabled={saving === "channels"}>
          {saving === "channels" ? "Saving…" : "Save channels"}
        </button>
        {saveError?.type === "channels" ? (
          <span role="alert" style={{ color: "var(--signal-critical)", fontSize: "0.85rem" }}>
            {saveError.message}
          </span>
        ) : (
          <span role="status" style={{ color: "var(--text-secondary)", fontSize: "0.85rem" }}>
            {channelsSaved ? "Channels saved" : "Every alert for this database goes to these channels."}
          </span>
        )}
      </div>

      {/* Alert Rules */}
      <div className="section-title">Alert Rules</div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))",
          gap: "var(--space-md)",
          marginBottom: "var(--space-xl)",
        }}
        className="stagger-children"
      >
        {ALERT_TYPES.map((at) => {
          const state = ruleStates[at.type];
          if (!state) return null;
          const isSaving = saving === at.type;
          const isOn = settings?.rules.some((r) => r.alertType === at.type && r.enabled) ?? false;
          const unsaved = state.enabled !== isOn;

          return (
            <div key={at.type} className="glass-card-static alert-rule-card">
              {/* Header */}
              <div className="alert-rule-card-header">
                <div>
                  <div style={{ fontWeight: 600, fontSize: "0.95rem" }}>
                    {at.name}
                  </div>
                  <div
                    style={{
                      fontSize: "0.8rem",
                      color: "var(--text-muted)",
                      marginTop: 4,
                    }}
                  >
                    {at.description}
                  </div>
                  {unsaved && (
                    <div style={{ fontSize: "0.8rem", fontWeight: 600, marginTop: 6 }}>
                      Save to turn this {state.enabled ? "on" : "off"}
                    </div>
                  )}
                </div>
                <label className="toggle-switch">
                  <input
                    type="checkbox"
                    aria-label={`${at.name} alert`}
                    checked={state.enabled}
                    onChange={(e) =>
                      updateRuleState(at.type, "enabled", e.target.checked)
                    }
                  />
                  <span className="toggle-slider" />
                </label>
              </div>

              {/* Inputs */}
              <div className="alert-rule-card-body">
                {at.unit && (
                  <div className="form-group" style={{ marginBottom: "var(--space-sm)" }}>
                    <label className="form-label" htmlFor={`threshold-${at.type}`}>
                      Threshold ({at.unit === "percent" ? "%" : at.unit})
                    </label>
                    <input
                      id={`threshold-${at.type}`}
                      type="number"
                      className="form-input"
                      value={state.threshold}
                      onChange={(e) =>
                        updateRuleState(
                          at.type,
                          "threshold",
                          parseInt(e.target.value, 10) || 0
                        )
                      }
                      min={at.min ?? 1}
                      style={{ height: 38 }}
                    />
                  </div>
                )}
                {at.type === "cpu_pressure" && (
                  <div className="form-group" style={{ marginBottom: "var(--space-sm)" }}>
                    <label className="form-label" htmlFor="cpu-cores">
                      CPU cores on this server
                    </label>
                    <input
                      id="cpu-cores"
                      type="number"
                      className="form-input"
                      value={cpuCores}
                      onChange={(e) => setCpuCoresInput(e.target.value)}
                      min={1}
                      placeholder="e.g. 4"
                      style={{ height: 38 }}
                    />
                  </div>
                )}
                <div className="form-group" style={{ marginBottom: "var(--space-sm)" }}>
                  <label className="form-label">Cooldown (minutes)</label>
                  <input
                    type="number"
                    className="form-input"
                    value={state.cooldown}
                    onChange={(e) =>
                      updateRuleState(
                        at.type,
                        "cooldown",
                        parseInt(e.target.value, 10) || 0
                      )
                    }
                    min={1}
                    style={{ height: 38 }}
                  />
                </div>
              </div>

              {/* Save */}
              <div style={{ padding: "0 var(--space-lg) var(--space-lg)" }}>
                {saveError?.type === at.type && (
                  <div role="alert" style={{ color: "var(--signal-critical)", fontSize: "0.8rem", marginBottom: 8 }}>
                    {saveError.message}
                  </div>
                )}
                <button
                  className="btn-primary"
                  onClick={() => handleSaveRule(at.type)}
                  disabled={isSaving}
                  style={{
                    width: "100%",
                    height: 38,
                    fontSize: "0.85rem",
                    minWidth: 0,
                  }}
                >
                  {isSaving ? "Saving…" : "Save Rule"}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Alert History */}
      <div className="section-title">
        Alert History
        <div className="tab-bar" style={{ display: "inline-flex", marginLeft: "var(--space-md)" }}>
          {(["all", "active", "resolved"] as const).map((f) => (
            <button
              key={f}
              className={`tab-button ${filter === f ? "active" : ""}`}
              onClick={() => setFilter(f)}
            >
              {f.charAt(0).toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>
      </div>
      <AlertHistory
        alerts={alertList}
        onFeedback={async (alertId, feedback) => {
          try {
            await submitAlertFeedback(alertId, feedback);
            // Optimistic update
            setAlertList((prev) =>
              prev.map((a) =>
                a.id === alertId
                  ? { ...a, feedback, feedbackAt: new Date().toISOString() }
                  : a
              )
            );
          } catch {
            // Silently fail — feedback is non-critical
          }
        }}
      />
    </div>
  );
}
