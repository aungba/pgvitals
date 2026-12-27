import type { ConfigAdvice, HardwareProfile, HostKind, SettingAdvice, SettingCategory } from "./api";

/* ===================================================================
   Configuration — turns advice into commands that fit the host, and
   remembers the profile of a server in the browser
   =================================================================== */

export const HOSTS: Record<HostKind, { label: string; how: string }> = {
  self: { label: "My own server", how: "Run the commands as a superuser." },
  rds: { label: "Amazon RDS or Aurora", how: "Change these values in the parameter group of your database. ALTER SYSTEM doesn't work there." },
  azure: { label: "Azure Database", how: "Change these values under Server parameters in the Azure portal. ALTER SYSTEM doesn't work there." },
  digitalocean: { label: "DigitalOcean", how: "Change these values with the DigitalOcean API or doctl. It doesn't offer all of them." },
  managed: { label: "Another managed database", how: "Change these values where your provider keeps the parameters. It may not offer all of them." },
};

export const CATEGORIES: Record<SettingCategory, string> = {
  memory: "Memory", wal: "WAL and checkpoints", storage: "Disk and planner", parallelism: "Parallel work", diagnostics: "Safety and vacuum",
};

export const DISKS: Record<HardwareProfile["diskType"], string> = { ssd: "SSD", san: "Fast network storage", hdd: "Hard disk" };
export const WORKLOADS: Record<HardwareProfile["workloadType"], string> = {
  web: "Web application", oltp: "Many small transactions", dw: "Reports and analysis", mixed: "Mixed", desktop: "Development computer",
};

export const isChange = (s: SettingAdvice) => s.recommended !== null && s.status !== "optimal";

/** What goes into the commands: every change without a risk, and those with one that the user ticked. */
export const chosenOf = (settings: SettingAdvice[], ticked: ReadonlySet<string>) =>
  settings.filter((s) => isChange(s) && (s.risk === null || ticked.has(s.name)));

const value = (text: string) => (/^-?[0-9.]+$|^(on|off)$/.test(text) ? text : `'${text}'`);

export const toAlterSystem = (settings: SettingAdvice[]) =>
  [
    ...settings.map((s) => `ALTER SYSTEM SET ${s.name} = ${value(s.recommended!)};${s.restartRequired ? "  -- after a restart" : ""}`),
    "SELECT pg_reload_conf();",
  ].join("\n");

export const toConfFile = (settings: SettingAdvice[]) =>
  settings.map((s) => `${s.name} = ${value(s.recommended!)}${s.restartRequired ? "  # needs a restart" : ""}`).join("\n");

/** Parameter pages take plain numbers in a fixed unit. */
export const toParameterList = (settings: SettingAdvice[]) =>
  settings
    .map((s) => `${s.name} = ${s.recommendedRaw ?? s.recommended}${s.unit && s.recommendedRaw !== s.recommended ? `  (${s.unit}, so ${s.recommended})` : ""}`)
    .join("\n");

/* ---- The form ---- */

/** As typed. Empty means not known yet. */
export type ProfileForm = Record<"totalRamGb" | "cpuCores" | "maxConnections", string> & Pick<HardwareProfile, "diskType" | "workloadType">;

export const startForm = (known: ConfigAdvice["known"], saved: HardwareProfile | null): ProfileForm => ({
  totalRamGb: saved ? String(saved.totalRamGb) : "",
  cpuCores: String(saved?.cpuCores ?? known.cpuCores ?? ""),
  maxConnections: String(saved?.maxConnections ?? known.maxConnections),
  diskType: saved?.diskType ?? "ssd",
  workloadType: saved?.workloadType ?? "web",
});

/** Null while something is missing or isn't a number. */
export function toProfile(form: ProfileForm): HardwareProfile | null {
  const [ram, cores, connections] = [form.totalRamGb, form.cpuCores, form.maxConnections].map((v) => (v.trim() ? Number(v) : NaN));
  if (!(ram >= 0.5) || !Number.isInteger(cores) || cores < 1 || !Number.isInteger(connections) || connections < 1) return null;
  return { totalRamGb: ram, cpuCores: cores, maxConnections: connections, diskType: form.diskType, workloadType: form.workloadType };
}

const KEY = (dbId: string) => `pgvitals-server-${dbId}`;

export interface SavedServer { profile: HardwareProfile | null; host: HostKind | null }

export function readServer(dbId: string): SavedServer {
  try {
    const { profile, host } = JSON.parse(localStorage.getItem(KEY(dbId)) ?? "{}");
    const form = profile && toProfile(startForm({ cpuCores: null, maxConnections: 100 }, profile));
    return {
      profile: form && form.diskType in DISKS && form.workloadType in WORKLOADS ? form : null,
      host: host in HOSTS ? host : null,
    };
  } catch {
    return { profile: null, host: null };
  }
}

export function saveServer(dbId: string, server: SavedServer) {
  try {
    localStorage.setItem(KEY(dbId), JSON.stringify(server));
  } catch {
    // Private mode: it is asked again next time
  }
}
