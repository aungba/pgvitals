/* ===================================================================
   Configuration Advisor — compares PostgreSQL's settings with values
   that suit the server's memory, CPU, disk and use. Sizes and times are
   compared as such, so 524288 pages and 4GB are equal.
   =================================================================== */

export const WORKLOADS = ["web", "oltp", "dw", "mixed", "desktop"] as const;
export const DISKS = ["ssd", "hdd", "san"] as const;
export const HOSTS = ["self", "rds", "azure", "digitalocean", "managed"] as const;
export type WorkloadType = (typeof WORKLOADS)[number];
export type DiskType = (typeof DISKS)[number];
/** Who runs the server. It decides how settings are changed. */
export type HostKind = (typeof HOSTS)[number];

export interface HardwareProfile {
  totalRamGb: number;
  cpuCores: number;
  diskType: DiskType;
  workloadType: WorkloadType;
  maxConnections: number;
}

export interface LiveSetting {
  name: string;
  setting: string;
  unit: string | null;
  /** 'postmaster' needs a restart. */
  context: string;
}

export type Category = "memory" | "wal" | "storage" | "parallelism" | "diagnostics";

export interface SettingAdvice {
  name: string;
  category: Category;
  /** As people write it: 4GB, 15min, on. */
  current: string;
  restartRequired: boolean;
  /** What the setting does. */
  about: string;
  /** Null without a profile, or when the current value is fine. */
  recommended: string | null;
  /** The same in the unit of pg_settings, which managed databases ask for. */
  recommendedRaw: string | null;
  unit: string | null;
  status: "optimal" | "info" | "warning" | "critical" | "unknown";
  /** Not for everyone: what can go wrong with it. */
  risk: string | null;
}

/* ---- Units ---- */

const BYTES: Record<string, number> = { B: 1, kB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
const MILLISECONDS: Record<string, number> = { us: 0.001, ms: 1, s: 1000, min: 60_000, h: 3_600_000, d: 86_400_000 };

/** A setting as bytes, milliseconds or a plain number. Null when it isn't one. */
export function toBase(value: string, unit: string | null = null): number | null {
  const match = value.trim().match(/^(-?[0-9.]+)\s*([a-zA-Z]*)$/);
  if (!match) return null;
  const number = parseFloat(match[1]);
  if (Number.isNaN(number)) return null;
  // Special values such as -1 have no unit
  if (number < 0) return number;
  // "8kB" is a unit of pg_settings: pages
  const [, times, name] = (match[2] || unit || "").match(/^(\d*)([a-zA-Z]*)$/) ?? [];
  if (!name) return number;
  const factor = BYTES[name] ?? MILLISECONDS[name];
  return factor === undefined ? null : number * factor * (times ? Number(times) : 1);
}

const inUnits = (value: number, units: Record<string, number>) => {
  // The largest unit without a fraction, because older versions refuse 12.8GB
  const [name, factor] = Object.entries(units).filter(([, f]) => f >= 1 && Number.isInteger(value / f)).pop() ?? Object.entries(units)[0];
  return `${value / factor}${name}`;
};

/** 524288 pages → "4GB", 900 s → "15min" */
export function formatSetting(value: string, unit: string | null): string {
  if (!unit) return value;
  const base = toBase(value, unit);
  if (base === null || base < 0) return value;
  if (base === 0) return "0";
  return inUnits(base, unit.replace(/^\d+/, "") in BYTES ? BYTES : MILLISECONDS);
}

/** Round numbers, a little lower: 819 MB → 768MB, 3276 MB → 3GB */
const mb = (value: number) => {
  const step = Math.max(1, 2 ** Math.floor(Math.log2(value)) / 8);
  const round = Math.floor(value / step) * step;
  return round >= 1024 && round % 1024 === 0 ? `${round / 1024}GB` : `${round}MB`;
};

/* ---- Values ---- */

/** Values that suit a server which only runs PostgreSQL. */
export function computeOptimalSettings(profile: HardwareProfile): Record<string, string> {
  const { workloadType: workload, diskType: disk, maxConnections } = profile;
  const ram = profile.totalRamGb * 1024;
  const cores = Math.max(1, Math.floor(profile.cpuCores));
  const warehouse = workload === "dw";
  const desktop = workload === "desktop";
  const fast = disk !== "hdd";

  const shared = Math.floor(Math.min(ram * (warehouse ? 0.4 : desktop ? 0.15 : 0.25), (warehouse ? 32 : desktop ? 1 : 16) * 1024));
  const workMem = Math.floor((ram - shared) / (maxConnections * (warehouse ? 2 : desktop ? 4 : 3)));
  const minWal = warehouse ? 4096 : Math.floor(Math.min(2048, Math.max(512, ram * 0.05)));

  return {
    shared_buffers: mb(shared),
    effective_cache_size: mb(Math.floor(ram * (desktop ? 0.5 : 0.75))),
    maintenance_work_mem: mb(Math.max(64, Math.floor(Math.min(ram * (warehouse ? 0.1 : 0.05), warehouse ? 4096 : desktop ? 512 : 2048)))),
    work_mem: mb(Math.min(1024, Math.max(4, workMem))),
    wal_buffers: "16MB",
    min_wal_size: mb(minWal),
    max_wal_size: mb(warehouse ? 16384 : Math.min(8192, Math.max(2048, minWal * 4))),
    checkpoint_completion_target: "0.9",
    checkpoint_timeout: warehouse ? "30min" : "15min",
    default_statistics_target: warehouse ? "500" : "100",
    random_page_cost: fast ? "1.1" : "4",
    effective_io_concurrency: disk === "san" ? "300" : fast ? "200" : "2",
    max_worker_processes: String(Math.max(8, cores)),
    max_parallel_workers: String(cores),
    max_parallel_workers_per_gather: String(Math.min(4, Math.max(1, Math.floor(cores / 2)))),
    track_io_timing: "on",
    idle_in_transaction_session_timeout: "10min",
    autovacuum_vacuum_cost_limit: fast ? "2000" : "200",
    autovacuum_max_workers: cores >= 8 ? "5" : "3",
  };
}

type Judge = (current: number, target: number, profile: HardwareProfile) => SettingAdvice["status"];
const atLeast: Judge = (current, target) => (current >= target * 0.95 ? "optimal" : "info");
/** Off by less than this is no reason to change it. */
const near = (part: number, status: SettingAdvice["status"]): Judge => (current, target) =>
  Math.abs(current - target) <= target * part ? "optimal" : status;
const memoryPerTask: Judge = (current, target) => (current < target * 0.25 ? "warning" : current > target * 4 ? "info" : "optimal");

const SETTINGS: Record<string, { category: Category; about: string; judge: Judge; risk?: (current: number, target: number) => string | null }> = {
  shared_buffers: {
    category: "memory", about: "PostgreSQL's own cache. About a quarter of the memory leaves enough for the cache of the operating system.",
    judge: (current, target) => (current <= 128 * BYTES.MB && target > 512 * BYTES.MB ? "critical" : near(0.3, "warning")(current, target, null as never)),
  },
  effective_cache_size: {
    category: "memory", about: "How much memory the planner expects for caching. It reserves nothing, but a low value makes index scans look expensive.",
    judge: near(0.3, "info"),
  },
  work_mem: {
    category: "memory", about: "Memory for each sort or hash. One query can use it several times, so a high value with many connections can use up the memory.",
    judge: memoryPerTask,
  },
  maintenance_work_mem: {
    category: "memory", about: "Memory for VACUUM and CREATE INDEX. Each autovacuum worker can use this much.",
    judge: memoryPerTask,
  },
  wal_buffers: { category: "wal", about: "Memory for changes before they are written to the WAL.", judge: atLeast },
  min_wal_size: { category: "wal", about: "WAL files kept for reuse, so that new ones aren't created all the time.", judge: atLeast },
  max_wal_size: {
    category: "wal", about: "How much WAL can collect before a checkpoint starts early. Early checkpoints write more.",
    judge: atLeast,
    risk: (_current, target) => `Needs up to ${inUnits(target - (target % BYTES.MB), BYTES)} of disk space for WAL, and recovery after a crash takes longer.`,
  },
  checkpoint_completion_target: {
    category: "wal", about: "Spreads the writes of a checkpoint over the time until the next one.",
    judge: (current) => (current < 0.8 ? "warning" : "optimal"),
  },
  checkpoint_timeout: { category: "wal", about: "The longest time between two checkpoints. Longer means fewer writes, but a longer recovery after a crash.", judge: atLeast },
  random_page_cost: {
    category: "storage", about: "What the planner thinks a random read costs, compared with reading in order. On an SSD both are nearly equal.",
    judge: (current, target) => (target < 2 ? (current >= 3 ? "warning" : current > 2 ? "info" : "optimal") : current < 2 ? "info" : "optimal"),
  },
  effective_io_concurrency: { category: "storage", about: "How many reads the disk can do at once.", judge: atLeast },
  default_statistics_target: { category: "storage", about: "How many rows ANALYZE looks at. More makes better plans for uneven data, and ANALYZE slower.", judge: atLeast },
  max_worker_processes: {
    category: "parallelism", about: "All background processes together, also those of extensions and logical replication.", judge: atLeast,
    risk: () => "Needs a restart. Set it on every replica first: a replica with a lower value doesn't start.",
  },
  max_parallel_workers: { category: "parallelism", about: "Workers that parallel queries can use together.", judge: atLeast },
  max_parallel_workers_per_gather: { category: "parallelism", about: "Workers that one step of a query can use.", judge: atLeast },
  track_io_timing: {
    category: "diagnostics", about: "Measures how long reads and writes take, so that PG Vitals can show slow disks.",
    judge: (current) => (current ? "optimal" : "warning"),
  },
  idle_in_transaction_session_timeout: {
    category: "diagnostics", about: "Ends sessions that leave a transaction open. Those keep locks and stop VACUUM from cleaning up.",
    judge: (current) => (current > 0 ? "optimal" : "info"),
    risk: () => "It applies to every application on the server. One that waits this long inside a transaction loses its connection.",
  },
  autovacuum_vacuum_cost_limit: { category: "diagnostics", about: "How much autovacuum can do before it pauses. All workers share it.", judge: atLeast },
  autovacuum_max_workers: { category: "diagnostics", about: "How many tables autovacuum can clean at the same time.", judge: atLeast },
};

/** What to read from pg_settings. */
export const SETTING_NAMES = [...Object.keys(SETTINGS), "max_connections", "vacuum_cost_limit"];

const comparable = (value: string, unit: string | null) => (value === "on" ? 1 : value === "off" ? 0 : toBase(value, unit));

/** Without a profile, only the current values. Settings that this server doesn't have are left out. */
export function adviseSettings(live: LiveSetting[], profile: HardwareProfile | null): SettingAdvice[] {
  const byName = new Map(live.map((s) => [s.name, s]));
  const targets = profile && computeOptimalSettings(profile);
  return Object.entries(SETTINGS).flatMap(([name, { category, about, judge, risk }]): SettingAdvice[] => {
    const found = byName.get(name);
    if (!found) return [];
    // -1 means: the same as for a manual VACUUM
    const inherited = name === "autovacuum_vacuum_cost_limit" && found.setting === "-1" ? byName.get("vacuum_cost_limit") : undefined;
    const { setting, unit } = inherited ?? found;
    const base = { name, category, about, unit, current: formatSetting(setting, unit), restartRequired: found.context === "postmaster" };
    const nothing = { recommended: null, recommendedRaw: null, risk: null };

    const current = comparable(setting, unit);
    const target = targets && comparable(targets[name], null);
    if (!profile || !targets || target === null || current === null) return [{ ...base, ...nothing, status: "unknown" }];
    const status = judge(current, target, profile);
    if (status === "optimal") return [{ ...base, ...nothing, status }];
    const one = unit ? toBase("1", unit)! : 1;
    return [{
      ...base, status,
      recommended: targets[name],
      recommendedRaw: unit ? String(Math.round(target / one)) : targets[name],
      risk: risk?.(current, target) ?? null,
    }];
  });
}

/* ---- Host ---- */

/** Who runs the server, from its address and the settings that only their servers have. */
export function detectHost(hostname: string, hints: { rds: boolean; azure: boolean; managed: boolean }): HostKind {
  const host = hostname.toLowerCase();
  if (hints.rds || /\.rds\.amazonaws\.com(\.cn)?$/.test(host)) return "rds";
  if (hints.azure || /\.postgres\.(cosmos\.)?(database\.)?azure\.com$/.test(host) || /\.postgres\.database\.\w+\.\w+$/.test(host)) return "azure";
  if (/\.ondigitalocean\.com$/.test(host)) return "digitalocean";
  if (hints.managed || /\.(supabase\.(co|com)|neon\.tech|aivencloud\.com|render\.com|rlwy\.net)$/.test(host)) return "managed";
  return "self";
}
