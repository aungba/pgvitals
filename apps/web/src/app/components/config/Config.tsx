"use client";

import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getConfigAdvice, type HardwareProfile, type HostKind, type SettingAdvice, type SettingCategory } from "../../lib/api";
import { CATEGORIES, HOSTS, chosenOf, isChange, readServer, saveServer, toAlterSystem, toConfFile, toParameterList, type SavedServer } from "../../lib/config";
import { NONE, formatTime, plural } from "../../lib/format";
import { useApiToken } from "../../lib/useApiToken";
import { usePageParams } from "../../lib/usePageParams";
import { Button } from "../ui/Button";
import CodeBlock from "../ui/CodeBlock";
import { Panel, Screen } from "../ui/Panel";
import SegmentedControl from "../ui/SegmentedControl";
import StatStrip from "../ui/StatStrip";
import Table from "../ui/Table";
import Tag from "../ui/Tag";
import layout from "../ui/layout.module.css";
import { Empty, ErrorNote, Loading } from "../ui/states";
import ServerForm from "./ServerForm";
import styles from "./Config.module.css";

const STATUS: Record<SettingAdvice["status"], { label: string; tone: "good" | "warning" | "critical" | "neutral" }> = {
  critical: { label: "Change it", tone: "critical" },
  warning: { label: "Should change", tone: "warning" },
  info: { label: "Could be better", tone: "neutral" },
  optimal: { label: "Good", tone: "good" },
  unknown: { label: "Not judged", tone: "neutral" },
};
const TABS = [{ key: "all", label: "All" }, ...Object.entries(CATEGORIES).map(([key, label]) => ({ key: key as SettingCategory, label }))] as { key: SettingCategory | "all"; label: string }[];
const FORMATS = [{ key: "sql", label: "ALTER SYSTEM" }, { key: "conf", label: "postgresql.conf" }] as const;

/** The settings of PostgreSQL, and which to change for this server. */
export default function Config({ dbId }: { dbId: string }) {
  const { isReady } = useApiToken();
  const { params, change } = usePageParams();
  const category = TABS.find((t) => t.key === params.get("category"))?.key ?? "all";
  const status = params.get("status") ?? "all";
  // Known once the browser has read what it remembers
  const [server, setServer] = useState<SavedServer | null>(null);
  const [editing, setEditing] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [format, setFormat] = useState<(typeof FORMATS)[number]["key"]>("sql");
  useEffect(() => setServer(readServer(dbId)), [dbId]);

  const advice = useQuery({
    queryKey: ["config", dbId, server?.profile ?? null],
    queryFn: () => getConfigAdvice(dbId, server?.profile ?? null),
    enabled: isReady && server !== null,
    placeholderData: keepPreviousData,
  });
  const update = (changes: Partial<SavedServer>) => {
    const next = { profile: null, host: null, ...server, ...changes };
    setServer(next);
    saveServer(dbId, next);
  };

  const { data } = advice;
  if (!data) {
    return (
      <Screen title="Config">
        <Panel title="Settings" flush>
          {advice.error ? (
            <ErrorNote onRetry={() => advice.refetch()}>{advice.error.message}. Without the real values, any advice would be a guess.</ErrorNote>
          ) : (
            <Loading label="Reading the settings" lines={6} />
          )}
        </Panel>
        {/* A saved profile that the API refuses must stay changeable */}
        {advice.error && server?.profile && <div><Button onClick={() => update({ profile: null })}>Forget what I entered about the server</Button></div>}
      </Screen>
    );
  }

  const { settings, profile } = data;
  const host: HostKind = server?.host ?? data.host;
  const rows = settings.filter((s) => (category === "all" || s.category === category) && (status === "all" || (status === "change" ? isChange(s) : s.status === "optimal")));
  const chosen = chosenOf(settings, ticked);
  const changes = settings.filter(isChange);
  const count = (of: SettingAdvice["status"]) => settings.filter((s) => s.status === of).length;
  const restarts = chosen.filter((s) => s.restartRequired).length;
  const tick = (name: string) => {
    const next = new Set(ticked);
    if (!next.delete(name)) next.add(name);
    setTicked(next);
  };

  return (
    <Screen title="Config">
      {!profile || editing ? (
        <ServerForm
          known={data.known}
          saved={profile}
          onSave={(next: HardwareProfile) => {
            update({ profile: next });
            setEditing(false);
          }}
          onCancel={profile ? () => setEditing(false) : undefined}
        />
      ) : (
        <section className={layout.bar} aria-label="Your server">
          <p>
            <strong>{profile.totalRamGb} GB of memory, {plural(profile.cpuCores, "core")}</strong>, up to {plural(profile.maxConnections, "connection")}
          </p>
          <Button onClick={() => setEditing(true)}>Change</Button>
          <p className={layout.hint}>PostgreSQL {data.version}. Settings read at {formatTime(data.checkedAt)}.</p>
        </section>
      )}
      {advice.error && <ErrorNote onRetry={() => advice.refetch()}>No new advice. {advice.error.message}</ErrorNote>}

      <div className={layout.content} aria-busy={advice.isPlaceholderData || undefined}>
        {profile && (
          <StatStrip
            stats={[
              { label: "Checked", value: String(settings.length), note: "settings" },
              { label: "Good", value: String(count("optimal")), note: "nothing to do" },
              { label: "Change it", value: String(count("critical")), tone: count("critical") ? "critical" : undefined, note: "far from what fits" },
              { label: "Should change", value: String(count("warning")), tone: count("warning") ? "warning" : undefined, note: "will help" },
              { label: "Need a restart", value: String(changes.filter((s) => s.restartRequired).length), note: "of the changes" },
            ]}
          />
        )}

        <Panel
          title="Settings"
          flush
          aside={
            <>
              <SegmentedControl label="Category" options={TABS} value={category} onChange={(next) => change({ category: next === "all" ? null : next })} />
              {profile && (
                <select className={styles.select} aria-label="Which settings" value={status} onChange={(e) => change({ status: e.target.value === "all" ? null : e.target.value })}>
                  <option value="all">All settings</option>
                  <option value="change">To change</option>
                  <option value="good">Good</option>
                </select>
              )}
            </>
          }
        >
          {rows.length === 0 ? (
            <Empty>No setting matches your filters.</Empty>
          ) : (
            <Table label="Settings" minWidth={760}>
              <thead>
                <tr>
                  <th scope="col">Setting</th><th scope="col" data-num>Now</th>{profile && <th scope="col" data-num>Better</th>}
                  <th scope="col" className={layout.time}>{profile ? "Advice" : "A change needs"}</th><th scope="col">What it does</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.name}>
                    <th scope="row" data-code>{s.name}</th>
                    <td data-num data-code>{s.current}</td>
                    {profile && <td data-num data-code><strong>{isChange(s) ? s.recommended : NONE}</strong></td>}
                    <td className={layout.time}>
                      {profile && <Tag tone={STATUS[s.status].tone}>{isChange(s) && s.risk ? "Optional" : STATUS[s.status].label}</Tag>}
                      {(!profile || isChange(s)) && <span className={profile ? styles.apply : undefined}>{s.restartRequired ? "a restart" : "a reload"}</span>}
                    </td>
                    <td className={styles.about}>
                      {s.about}
                      {isChange(s) && s.risk && (
                        <label className={styles.risk}>
                          <input type="checkbox" checked={ticked.has(s.name)} onChange={() => tick(s.name)} />
                          <span><strong>Add it to the changes.</strong> {s.risk}</span>
                        </label>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Panel>

        {profile && (
          <Panel
            title="Make the changes"
            aside={
              <label className={styles.host}>
                Runs on
                <select className={styles.select} value={host} onChange={(e) => update({ host: e.target.value as HostKind })}>
                  {Object.entries(HOSTS).map(([key, h]) => <option key={key} value={key}>{h.label}{key === data.host ? " (found)" : ""}</option>)}
                </select>
              </label>
            }
          >
            {chosen.length === 0 ? (
              <p className={layout.hint}>{changes.length ? "Only optional changes are left. Tick the ones you want above." : "Nothing to change. The settings fit this server."}</p>
            ) : (
              <div className={layout.details}>
                <p>
                  {HOSTS[host].how} {plural(chosen.length, "change")}
                  {restarts ? `, ${restarts === chosen.length ? "all" : restarts} after a restart of PostgreSQL` : ", without a restart"}.
                </p>
                {host === "self" ? (
                  <>
                    <div><SegmentedControl label="Format" options={FORMATS} value={format} onChange={setFormat} /></div>
                    <CodeBlock code={format === "sql" ? toAlterSystem(chosen) : toConfFile(chosen)} copyLabel={format === "sql" ? "Copy SQL" : "Copy settings"} />
                  </>
                ) : (
                  <CodeBlock code={toParameterList(chosen)} copyLabel="Copy the list" />
                )}
                <p>These are starting values for a server that only runs PostgreSQL. Change a few at a time, and watch the Now page after each.</p>
              </div>
            )}
          </Panel>
        )}
      </div>
    </Screen>
  );
}
