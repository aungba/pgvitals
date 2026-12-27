"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createAlertRule, getDatabase, setCpuCores, type AlertSettings } from "../../lib/api";
import { ALERT_TYPES, alertName, ruleError, savedValues, type RuleValues } from "../../lib/alerts";
import { plural } from "../../lib/format";
import { Button } from "../ui/Button";
import { Panel } from "../ui/Panel";
import Switch from "../ui/Switch";
import Table from "../ui/Table";
import styles from "./Alerts.module.css";

const same = (a: RuleValues, b: RuleValues) => a.enabled === b.enabled && a.threshold === b.threshold && a.cooldown === b.cooldown;

/** What to be alerted about. Changes are kept until they are saved together. */
export default function Rules({ dbId, settings, onSaved }: { dbId: string; settings: AlertSettings; onSaved: () => Promise<unknown> }) {
  const client = useQueryClient();
  const databaseKey = ["database", dbId];
  const database = useQuery({ queryKey: databaseKey, queryFn: () => getDatabase(dbId) });
  const savedCores = database.data?.cpuCores?.toString() ?? "";

  const [drafts, setDrafts] = useState<Record<string, RuleValues>>({});
  const [coresDraft, setCoresDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const canEdit = settings.access === "edit";
  const cores = coresDraft ?? savedCores;
  const valuesOf = (type: string) => drafts[type] ?? savedValues(settings, type);
  const coresChanged = coresDraft !== null && coresDraft !== savedCores;
  const changed = settings.defaults
    .map((d) => d.alertType)
    .filter((type) => !same(valuesOf(type), savedValues(settings, type)) || (type === "cpu_pressure" && coresChanged));
  const dirty = changed.length > 0;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const edit = (type: string, change: Partial<RuleValues>) => {
    setDrafts({ ...drafts, [type]: { ...valuesOf(type), ...change } });
    setErrors(({ [type]: _fixed, ...others }) => others);
  };

  const save = async () => {
    const invalid = Object.fromEntries(changed.flatMap((type) => {
      const error = ruleError(type, valuesOf(type), cores);
      return error ? [[type, error]] : [];
    }));
    setErrors(invalid);
    if (Object.keys(invalid).length > 0) return;

    setSaving(true);
    const failed: Record<string, string> = {};
    for (const type of changed) {
      const { enabled, threshold, cooldown } = valuesOf(type);
      try {
        if (type === "cpu_pressure" && coresChanged) await setCpuCores(dbId, cores ? Number(cores) : null);
        await createAlertRule(dbId, { alertType: type, enabled, thresholdValue: Number(threshold), cooldownMinutes: Number(cooldown) });
      } catch (e) {
        failed[type] = e instanceof Error ? e.message : "Couldn't save it";
      }
    }
    await Promise.all([onSaved(), client.invalidateQueries({ queryKey: databaseKey })]);
    // Only what failed is still unsaved
    setDrafts((all) => Object.fromEntries(Object.entries(all).filter(([type]) => failed[type])));
    if (!failed.cpu_pressure) setCoresDraft(null);
    setErrors(failed);
    setSaving(false);
  };

  return (
    <Panel
      title="Rules"
      flush
      grow={2}
      width={560}
      aside={canEdit ? undefined : settings.access === "view" ? "Owners and admins can change these" : "Not in your plan"}
    >
      <Table label="Alert rules" minWidth={520}>
        <thead>
          <tr><th scope="col">On</th><th scope="col">Alert when</th><th scope="col">At least</th><th scope="col">Repeat after</th></tr>
        </thead>
        <tbody>
          {settings.defaults.map(({ alertType: type }) => {
            const info = ALERT_TYPES[type];
            const name = alertName(type);
            const values = valuesOf(type);
            return (
              <tr key={type} data-changed={changed.includes(type) || undefined} className={styles.rule}>
                <td><Switch label={`${name} alert`} checked={values.enabled} disabled={!canEdit || saving} onChange={(enabled) => edit(type, { enabled })} /></td>
                <th scope="row">
                  {name}
                  <p>{info?.description}</p>
                  {type === "cpu_pressure" && (
                    <label className={styles.field}>
                      <input
                        type="number" min={1} max={1024} value={cores} disabled={!canEdit || saving || !database.data}
                        aria-label="CPU cores on this server"
                        onChange={(e) => {
                          setCoresDraft(e.target.value);
                          setErrors(({ cpu_pressure: _fixed, ...others }) => others);
                        }}
                      />
                      CPU cores on this server
                    </label>
                  )}
                  {errors[type] && <p role="alert" className={styles.error}>{errors[type]}</p>}
                </th>
                <td>
                  {info?.unit && (
                    <label className={styles.field}>
                      <input
                        type="number" min={info.min ?? 1} max={info.max} value={values.threshold} disabled={!canEdit || saving}
                        aria-label={`${name}: at least`}
                        onChange={(e) => edit(type, { threshold: e.target.value })}
                      />
                      {info.unit}
                    </label>
                  )}
                </td>
                <td>
                  <label className={styles.field}>
                    <input
                      type="number" min={1} max={10_080} value={values.cooldown} disabled={!canEdit || saving}
                      aria-label={`${name}: repeat after`}
                      onChange={(e) => edit(type, { cooldown: e.target.value })}
                    />
                    min
                  </label>
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      {dirty && (
        <div className={styles.save} role="status">
          <span>{plural(changed.length, "unsaved change")}</span>
          <Button disabled={saving} onClick={() => { setDrafts({}); setCoresDraft(null); setErrors({}); }}>Discard</Button>
          <Button variant="primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save changes"}</Button>
        </div>
      )}
    </Panel>
  );
}
