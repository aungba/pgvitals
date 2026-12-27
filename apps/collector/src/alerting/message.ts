import { formatAlertType } from "./default-rules.js";
import type { AlertPayload } from "./notifier.js";

/* What every channel says about an alert, in the same words */

const REASONS = { new: null, worse: "It got worse", reminder: "Still going on" };

export function describeAlert(alert: AlertPayload) {
  const { incident } = alert;
  return {
    title: incident?.title ?? formatAlertType(alert.alertType),
    reason: incident ? REASONS[incident.reason] : null,
    seen: alert.rootCauseHint,
    cause: incident?.cause
      ? { label: incident.cause.strength === "strong" ? "Likely cause" : "Possible cause", text: `${incident.cause.title}. ${incident.cause.why}` }
      : null,
    since: incident?.startedAt ?? alert.firedAt,
    link: incident ? "Open the incident" : "View Dashboard",
  };
}

/** Queries and service names come from the monitored database, so they can contain markup. */
export const escapeHtml = (text: unknown) =>
  String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** Slack refuses the whole message if one part has over 3,000 characters. */
export const escapeSlack = (text: string) => text.slice(0, 2500).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
