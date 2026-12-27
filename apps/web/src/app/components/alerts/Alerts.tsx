"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getAlertSettings, saveAlertChannels, turnOnRecommendedAlerts } from "../../lib/api";
import { alertName } from "../../lib/alerts";
import { plural } from "../../lib/format";
import { useApiToken } from "../../lib/useApiToken";
import { Button, LinkButton } from "../ui/Button";
import { Panel, Row, Screen } from "../ui/Panel";
import layout from "../ui/layout.module.css";
import { ErrorNote, Loading } from "../ui/states";
import AlertHistory from "./AlertHistory";
import Channels from "./Channels";
import Rules from "./Rules";
import styles from "./Alerts.module.css";

/** What fired, what to be alerted about, and where alerts are sent. */
export default function Alerts({ dbId }: { dbId: string }) {
  const client = useQueryClient();
  const { isReady } = useApiToken();
  const key = ["alert-settings", dbId];
  const settings = useQuery({ queryKey: key, queryFn: () => getAlertSettings(dbId), enabled: isReady });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = () => client.invalidateQueries({ queryKey: key });
  const run = async (name: string, action: () => Promise<void>) => {
    setBusy(name);
    setError(null);
    try {
      await action();
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Try again.");
    } finally {
      setBusy(null);
    }
  };

  const { data } = settings;
  const canEdit = data?.access === "edit";
  const missing = data?.defaults.filter((d) => d.recommended && !data.rules.some((r) => r.alertType === d.alertType)) ?? [];
  const silent = data?.rules.some((r) => r.enabled) && !Object.values(data.channels).some((c) => c.enabled);

  return (
    <Screen title="Alerts">
      {data?.access === "plan" && (
        <Notice action={<LinkButton href="/settings/billing" variant="primary">See the plans</LinkButton>}>
          <strong>Your plan has no alerts.</strong> Now still shows problems while they last. Pro and Team also tell you about them.
        </Notice>
      )}
      {canEdit && missing.length > 0 && (
        <Notice
          action={
            <Button variant="primary" disabled={busy !== null} onClick={() => run("recommended", () => turnOnRecommendedAlerts(dbId))}>
              {busy === "recommended" ? "Turning on…" : "Turn on recommended alerts"}
            </Button>
          }
        >
          <strong>{plural(missing.length, "recommended alert is", "recommended alerts are")} off.</strong>{" "}
          {missing.map((d) => alertName(d.alertType)).join(", ")}
        </Notice>
      )}
      {data && data.access !== "plan" && silent && (
        <Notice><strong>Alerts only show here.</strong> Set up a channel below to be notified.</Notice>
      )}
      {canEdit && data.channelsDiffer && (
        <Notice
          action={
            <Button disabled={busy !== null} onClick={() => run("channels", () => saveAlertChannels(dbId, data.channels as Record<string, object>))}>
              Use the channels below for all
            </Button>
          }
        >
          <strong>Some alerts go to different channels.</strong> They were saved by an older version.
        </Notice>
      )}
      {error && <ErrorNote>That didn&apos;t work. {error}</ErrorNote>}

      <AlertHistory dbId={dbId} />

      {settings.error && !data ? (
        <Panel title="Rules and channels" flush>
          <ErrorNote onRetry={() => settings.refetch()}>Couldn&apos;t load the alert settings. {settings.error.message}</ErrorNote>
        </Panel>
      ) : !data ? (
        <Panel title="Rules and channels" flush><Loading label="Loading the alert settings" lines={5} /></Panel>
      ) : (
        <Row>
          <Rules dbId={dbId} settings={data} onSaved={reload} />
          <Channels dbId={dbId} settings={data} onSaved={reload} />
        </Row>
      )}
    </Screen>
  );
}

function Notice({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div role="status" className={`${layout.warning} ${styles.notice}`}>
      <p>{children}</p>
      {action}
    </div>
  );
}
