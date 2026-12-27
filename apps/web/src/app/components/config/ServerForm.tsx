"use client";

import { useState } from "react";
import type { ConfigAdvice, HardwareProfile } from "../../lib/api";
import { DISKS, WORKLOADS, startForm, toProfile, type ProfileForm } from "../../lib/config";
import { Button } from "../ui/Button";
import { Panel } from "../ui/Panel";
import layout from "../ui/layout.module.css";
import styles from "./Config.module.css";

/** What PostgreSQL can't say about its server. */
export default function ServerForm({ known, saved, onSave, onCancel }: {
  known: ConfigAdvice["known"];
  saved: HardwareProfile | null;
  onSave: (profile: HardwareProfile) => void;
  onCancel?: () => void;
}) {
  const [form, setForm] = useState<ProfileForm>(() => startForm(known, saved));
  const profile = toProfile(form);
  const number = (key: "totalRamGb" | "cpuCores" | "maxConnections", label: string, step: string) => (
    <label>
      {label}
      <input type="number" inputMode="decimal" min={step === "any" ? 0.5 : 1} step={step} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </label>
  );

  return (
    <Panel title={saved ? "Your server" : "Describe your server to get advice"}>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (profile) onSave(profile);
        }}
      >
        <p>PostgreSQL doesn&apos;t know how much memory its server has. Enter what this database can use. It is remembered in this browser.</p>
        <div className={styles.fields}>
          {number("totalRamGb", "Memory in GB", "any")}
          {number("cpuCores", "CPU cores", "1")}
          {number("maxConnections", "Most connections", "1")}
          <label>
            Disk
            <select value={form.diskType} onChange={(e) => setForm({ ...form, diskType: e.target.value as HardwareProfile["diskType"] })}>
              {Object.entries(DISKS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label>
            Used for
            <select value={form.workloadType} onChange={(e) => setForm({ ...form, workloadType: e.target.value as HardwareProfile["workloadType"] })}>
              {Object.entries(WORKLOADS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
        </div>
        <div className={layout.actions}>
          <Button type="submit" variant="primary" disabled={!profile}>Get advice</Button>
          {onCancel && <Button onClick={onCancel}>Cancel</Button>}
        </div>
      </form>
    </Panel>
  );
}
