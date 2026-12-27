"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { saveAlertChannels, testAlertChannel, type AlertChannel, type AlertSettings, type ChannelInput, type ChannelName } from "../../lib/api";
import { CHANNELS } from "../../lib/alerts";
import { plural } from "../../lib/format";
import { Button } from "../ui/Button";
import { Panel } from "../ui/Panel";
import Switch from "../ui/Switch";
import Tag from "../ui/Tag";
import { ErrorNote } from "../ui/states";
import styles from "./Alerts.module.css";

interface Field {
  key: string;
  label: string;
  type?: "text" | "url" | "password" | "number" | "email" | "checkbox";
  placeholder?: string;
  secret?: boolean;
  /** Can be taken away again on its own. */
  optional?: boolean;
}

const FIELDS: Record<ChannelName, Field[]> = {
  slack: [{ key: "webhookUrl", label: "Webhook URL", type: "url", secret: true, placeholder: "https://hooks.slack.com/services/…" }],
  teams: [{ key: "webhookUrl", label: "Webhook URL", type: "url", secret: true, placeholder: "https://…webhook.office.com/…" }],
  pagerduty: [{ key: "routingKey", label: "Routing key", type: "password", secret: true, placeholder: "Events API v2 integration key" }],
  webhook: [
    { key: "url", label: "URL", type: "url", secret: true, placeholder: "https://example.com/alerts" },
    { key: "secret", label: "Signing secret", type: "password", secret: true, optional: true, placeholder: "Optional, for the X-PgVitals-Signature header" },
  ],
  email: [
    { key: "smtpHost", label: "SMTP host", placeholder: "smtp.example.com" },
    { key: "smtpPort", label: "SMTP port", type: "number" },
    { key: "smtpUser", label: "User" },
    { key: "smtpPass", label: "Password", type: "password", secret: true, optional: true },
    { key: "fromAddress", label: "From", type: "email", placeholder: "alerts@example.com" },
    { key: "toAddresses", label: "To", placeholder: "One or more addresses, with commas" },
    { key: "useTls", label: "Use TLS", type: "checkbox" },
  ],
};
const TEST_NOTE: Partial<Record<ChannelName, string>> = { pagerduty: "The test opens an incident and closes it at once." };

/** Where alerts are sent. One channel can be opened at a time. */
export default function Channels({ dbId, settings, onSaved }: { dbId: string; settings: AlertSettings; onSaved: () => Promise<unknown> }) {
  const [editing, setEditing] = useState<ChannelName | null>(null);
  const canEdit = settings.access === "edit";

  return (
    <Panel title="Channels" flush width={340} aside="For every alert of this database">
      <ul className={styles.channels}>
        {CHANNELS.map(({ name, label }) => {
          const channel = settings.channels[name];
          return (
            <li key={name} aria-label={label}>
              <div className={styles.channel}>
                <strong>{label}</strong>
                <Tag tone={channel?.enabled ? "good" : "neutral"}>{!channel ? "Not set up" : channel.enabled ? "On" : "Off"}</Tag>
                {name === "email" && channel?.toAddresses && <span>{plural(channel.toAddresses.length, "recipient")}</span>}
                {canEdit && editing !== name && <Button onClick={() => setEditing(name)} aria-label={`${channel ? "Edit" : "Set up"} ${label}`}>{channel ? "Edit" : "Set up"}</Button>}
              </div>
              {editing === name && (
                <ChannelForm
                  key={name}
                  dbId={dbId}
                  name={name}
                  label={label}
                  channel={channel}
                  onSave={async (input) => {
                    const { [name]: _old, ...others } = settings.channels as Partial<Record<ChannelName, ChannelInput>>;
                    await saveAlertChannels(dbId, input ? { ...others, [name]: input } : others);
                    await onSaved();
                    setEditing(null);
                  }}
                  onCancel={() => setEditing(null)}
                />
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

function ChannelForm({
  dbId,
  name,
  label,
  channel,
  onSave,
  onCancel,
}: {
  dbId: string;
  name: ChannelName;
  label: string;
  channel: AlertChannel | undefined;
  /** Null removes the channel. */
  onSave: (input: ChannelInput | null) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<Record<string, string | boolean | null>>(() => ({
    enabled: channel?.enabled ?? true,
    ...(name === "email" && {
      smtpHost: channel?.smtpHost ?? "", smtpPort: String(channel?.smtpPort ?? 587), smtpUser: channel?.smtpUser ?? "",
      fromAddress: channel?.fromAddress ?? "", toAddresses: channel?.toAddresses?.join(", ") ?? "", useTls: channel?.useTls ?? true,
    }),
  }));
  const input = (): ChannelInput => ({
    ...draft,
    ...(name === "email" && {
      smtpPort: Number(draft.smtpPort),
      toAddresses: String(draft.toAddresses).split(",").map((a) => a.trim()).filter(Boolean),
    }),
  });
  const save = useMutation({ mutationFn: onSave });
  const test = useMutation({ mutationFn: () => testAlertChannel(dbId, name, input()) });
  const busy = save.isPending || test.isPending;
  const set = (key: string, value: string | boolean | null) => {
    setDraft({ ...draft, [key]: value });
    test.reset();
    save.reset();
  };

  return (
    <form
      className={styles.form}
      aria-label={label}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(input());
      }}
    >
      <label className={styles.check}>
        <Switch label={`Send alerts to ${label}`} checked={draft.enabled as boolean} onChange={(on) => set("enabled", on)} />
        Send alerts here
      </label>
      {FIELDS[name].map(({ key, label: text, type = "text", placeholder, secret, optional }) => {
        if (type === "checkbox") {
          return (
            <label key={key} className={styles.check}>
              <input type="checkbox" checked={!!draft[key]} onChange={(e) => set(key, e.target.checked)} />
              {text}
            </label>
          );
        }
        const saved = secret && channel?.saved.includes(key);
        const removed = draft[key] === null;
        return (
          <label key={key}>
            {text}
            <input
              // Not "url" or "email": the browser's own messages would hide ours
              type={type === "password" || type === "number" ? type : "text"}
              inputMode={type === "url" ? "url" : type === "email" ? "email" : undefined}
              autoComplete={type === "password" ? "new-password" : "off"}
              spellCheck={false}
              placeholder={removed ? "Will be removed" : saved ? "Saved. Leave empty to keep it" : placeholder}
              value={(draft[key] as string | null) ?? ""}
              onChange={(e) => set(key, e.target.value)}
            />
            {saved && optional && (
              <Button onClick={() => set(key, removed ? "" : null)}>{removed ? `Keep the ${text.toLowerCase()}` : `Remove the ${text.toLowerCase()}`}</Button>
            )}
          </label>
        );
      })}
      <div className={styles.formActions}>
        <Button type="submit" variant="primary" disabled={busy}>{save.isPending ? "Saving…" : "Save"}</Button>
        <Button disabled={busy} onClick={() => test.mutate()}>{test.isPending ? "Sending…" : "Send a test"}</Button>
        <Button disabled={busy} onClick={onCancel}>Cancel</Button>
        {channel && (
          <Button
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Remove ${label}? Alerts won't be sent there any more, and its settings are deleted.`)) save.mutate(null);
            }}
          >
            Remove
          </Button>
        )}
      </div>
      {TEST_NOTE[name] && <p>{TEST_NOTE[name]}</p>}
      {test.isSuccess && <p role="status" className={styles.sent}>Test sent. Check that it arrived.</p>}
      {test.error && <ErrorNote>The test failed. {test.error.message}</ErrorNote>}
      {save.error && <ErrorNote>Couldn&apos;t save. {save.error.message}</ErrorNote>}
    </form>
  );
}
