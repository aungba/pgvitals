import type { FastifyBaseLogger } from "fastify";
import { sendTestEmailNotification, type EmailConfig } from "./email-notifier.js";
import { sendTestNotification } from "./notifier.js";
import { sendTestPagerDuty, sendTestTeams, sendTestWebhook } from "./webhook-notifier.js";

/* ===================================================================
   Alert Channels — where alerts are sent. Their secrets stay on the
   server: the app only learns which ones are saved.
   =================================================================== */

/** A channel that is off keeps its settings. Older versions saved channels without `enabled`. */
interface Switch {
  enabled?: boolean;
}

export interface ChannelsConfig {
  slack?: { webhookUrl: string } & Switch;
  email?: EmailConfig & Switch;
  webhook?: { url: string; secret?: string } & Switch;
  pagerduty?: { routingKey: string } & Switch;
  teams?: { webhookUrl: string } & Switch;
}
export type ChannelName = keyof ChannelsConfig;
type Fields = Record<string, unknown>;

/** Addresses count as secrets: whoever has one can post to it. */
const SECRETS: Record<ChannelName, string[]> = {
  slack: ["webhookUrl"],
  email: ["smtpPass"],
  pagerduty: ["routingKey"],
  teams: ["webhookUrl"],
  webhook: ["url", "secret"],
};
const NAMES = Object.keys(SECRETS) as ChannelName[];
const isChannel = (name: string): name is ChannelName => Object.hasOwn(SECRETS, name);
const isObject = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);

export const isOn = (channel: Switch | undefined): boolean => !!channel && channel.enabled !== false;

/** The channels as the app may see them. `saved` names the secrets that are set. */
export function publicChannels(channels: ChannelsConfig) {
  return Object.fromEntries(
    NAMES.flatMap((name) => {
      const channel = channels[name] as Fields | undefined;
      if (!channel) return [];
      const secrets = SECRETS[name];
      const visible = Object.fromEntries(Object.entries(channel).filter(([key]) => !secrets.includes(key)));
      return [[name, { ...visible, enabled: isOn(channel), saved: secrets.filter((key) => channel[key]) }]];
    })
  );
}

const isUrl = (value: unknown) => {
  try {
    return typeof value === "string" && ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isAddress = (value: unknown) => typeof value === "string" && /^[^\s@,]+@[^\s@,]+$/.test(value);

/** What is wrong with a channel, or null. */
const PROBLEMS: Record<ChannelName, (c: Fields) => string | null> = {
  slack: (c) => (isUrl(c.webhookUrl) ? null : "Enter the Slack webhook URL"),
  teams: (c) => (isUrl(c.webhookUrl) ? null : "Enter the Teams webhook URL"),
  webhook: (c) => (isUrl(c.url) ? null : "Enter the webhook URL"),
  pagerduty: (c) => (isText(c.routingKey) ? null : "Enter the PagerDuty routing key"),
  email: (c) => {
    if (!isText(c.smtpHost)) return "Enter the SMTP host";
    if (!Number.isInteger(c.smtpPort) || (c.smtpPort as number) < 1 || (c.smtpPort as number) > 65535) return "Enter an SMTP port from 1 to 65535";
    const to = c.toAddresses;
    if (!Array.isArray(to) || to.length === 0) return "Enter at least one recipient";
    if (!to.every(isAddress)) return "A recipient isn't a valid email address";
    if (!isText(c.fromAddress) && !isAddress(c.smtpUser)) return "Enter the address to send from";
    return null;
  },
};
const FIELDS: Record<ChannelName, string[]> = {
  slack: ["webhookUrl"],
  teams: ["webhookUrl"],
  webhook: ["url", "secret"],
  pagerduty: ["routingKey"],
  email: ["smtpHost", "smtpPort", "smtpUser", "smtpPass", "useTls", "fromAddress", "toAddresses"],
};

/**
 * Adds the saved secrets to a channel sent by the app: one that is missing or empty stays
 * as it is, and null removes it.
 */
function completeChannel(name: ChannelName, sent: Fields, saved: Fields | undefined): { channel: Fields } | { error: string } {
  const channel: Fields = { enabled: sent.enabled !== false };
  for (const key of FIELDS[name]) {
    const value = typeof sent[key] === "string" ? (sent[key] as string).trim() : sent[key];
    if (value === null) continue;
    if (!SECRETS[name].includes(key)) {
      if (value !== undefined) channel[key] = value;
    } else if (value !== undefined && value !== "") {
      channel[key] = value;
    } else if (saved?.[key]) {
      // Otherwise changing the host would send the saved password to another server
      if (name === "email" && (saved.smtpHost !== channel.smtpHost || saved.smtpUser !== channel.smtpUser)) {
        return { error: "Enter the password again, because the SMTP host or user changed" };
      }
      channel[key] = saved[key];
    }
  }
  const error = PROBLEMS[name](channel);
  return error ? { error } : { channel };
}

/** The channels to store. Channels that weren't sent are removed. */
export function completeChannels(sent: unknown, saved: ChannelsConfig): { channels: ChannelsConfig } | { error: string } {
  if (!isObject(sent) || !Object.keys(sent).every(isChannel)) return { error: `channels can only contain ${NAMES.join(", ")}` };
  const channels: Fields = {};
  for (const [name, value] of Object.entries(sent)) {
    if (!isObject(value)) return { error: `${name} must be an object` };
    const result = completeChannel(name as ChannelName, value, saved[name as ChannelName] as Fields | undefined);
    if ("error" in result) return result;
    channels[name] = result.channel;
  }
  return { channels: channels as ChannelsConfig };
}

/** Sends a test message through one channel, with settings that may not be saved yet. */
export async function testChannel(
  name: unknown,
  sent: unknown,
  saved: ChannelsConfig,
  databaseName: string,
  log: FastifyBaseLogger
): Promise<{ success: boolean; error?: string }> {
  if (typeof name !== "string" || !isChannel(name)) return { success: false, error: `channel must be ${NAMES.join(", ")}` };
  const result = completeChannels({ [name]: sent ?? {} }, saved);
  if ("error" in result) return { success: false, error: result.error };
  const { slack, email, teams, webhook, pagerduty } = result.channels;
  if (slack) return sendTestNotification(slack.webhookUrl, databaseName, log);
  if (email) return sendTestEmailNotification(email, databaseName, log);
  if (teams) return sendTestTeams(teams.webhookUrl, databaseName, log);
  if (webhook) return sendTestWebhook(webhook.url, databaseName, log, webhook.secret);
  return sendTestPagerDuty(pagerduty!.routingKey, databaseName, log);
}
