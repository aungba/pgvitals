import { describe, expect, it } from "vitest";
import { adviseSettings, computeOptimalSettings, detectHost, formatSetting, toBase, type HardwareProfile, type LiveSetting } from "../src/collector/guc-advisor.js";
import { parseProfile } from "../src/routes/guc-advisor.js";

const profile: HardwareProfile = { totalRamGb: 16, cpuCores: 8, diskType: "ssd", workloadType: "web", maxConnections: 100 };
const setting = (name: string, value: string, unit: string | null = null, context = "sighup"): LiveSetting => ({ name, setting: value, unit, context });
const one = (live: LiveSetting, p: HardwareProfile | null = profile) => adviseSettings([live], p)[0];

describe("units", () => {
  it("reads sizes and times in every form", () => {
    expect(toBase("524288", "8kB")).toBe(toBase("4GB"));
    expect(toBase("900", "s")).toBe(toBase("15min"));
    expect(toBase("8192kB")).toBe(8 * 1024 * 1024);
    expect(toBase("0.9")).toBe(0.9);
    expect(toBase("-1", "kB")).toBe(-1);
    expect(toBase("on")).toBeNull();
  });
  it("writes them as people do", () => {
    expect(formatSetting("524288", "8kB")).toBe("4GB");
    expect(formatSetting("16384", "8kB")).toBe("128MB");
    expect(formatSetting("300", "s")).toBe("5min");
    expect(formatSetting("64", "kB")).toBe("64kB");
    expect(formatSetting("0", "ms")).toBe("0");
    expect(formatSetting("on", null)).toBe("on");
  });
});

describe("computeOptimalSettings", () => {
  it("fits the memory, the disk and the use", () => {
    expect(computeOptimalSettings(profile)).toMatchObject({
      shared_buffers: "4GB", effective_cache_size: "12GB", random_page_cost: "1.1", effective_io_concurrency: "200", max_parallel_workers: "8",
    });
    expect(computeOptimalSettings({ ...profile, diskType: "hdd" })).toMatchObject({ random_page_cost: "4", effective_io_concurrency: "2" });
    expect(computeOptimalSettings({ ...profile, workloadType: "dw" })).toMatchObject({ checkpoint_timeout: "30min", default_statistics_target: "500" });
  });
  it("never uses fractions, which older versions refuse", () => {
    for (const totalRamGb of [0.5, 1, 3.75, 7.5, 32, 61]) {
      for (const workloadType of ["web", "dw", "desktop"] as const) {
        const values = computeOptimalSettings({ ...profile, totalRamGb, workloadType });
        for (const name of ["shared_buffers", "work_mem", "maintenance_work_mem", "effective_cache_size", "min_wal_size", "max_wal_size"]) {
          expect(values[name]).toMatch(/^[1-9]\d*(MB|GB)$/);
        }
      }
    }
  });
});

describe("adviseSettings", () => {
  it("compares real sizes and times", () => {
    expect(one(setting("shared_buffers", "524288", "8kB", "postmaster"))).toMatchObject({ status: "optimal", current: "4GB", recommended: null });
    expect(one(setting("checkpoint_timeout", "900", "s")).status).toBe("optimal");
    expect(one(setting("effective_cache_size", "1572864", "8kB")).status).toBe("optimal");
  });
  it("gives the value also in the unit that managed databases ask for", () => {
    expect(one(setting("shared_buffers", "16384", "8kB", "postmaster"))).toMatchObject({
      status: "critical", current: "128MB", recommended: "4GB", recommendedRaw: "524288", restartRequired: true,
    });
    expect(one(setting("checkpoint_timeout", "300", "s"))).toMatchObject({ status: "info", recommended: "15min", recommendedRaw: "900" });
  });
  it("doesn't lower what is higher already", () => {
    expect(one(setting("max_worker_processes", "8", null, "postmaster"), { ...profile, cpuCores: 2 }).status).toBe("optimal");
    expect(one(setting("max_wal_size", "32768", "MB")).status).toBe("optimal");
  });
  it("explains the risk of values that aren't for everyone", () => {
    expect(one(setting("max_worker_processes", "4", null, "postmaster")).risk).toContain("replica");
    expect(one(setting("idle_in_transaction_session_timeout", "0", "ms")).risk).toContain("every application");
    expect(one(setting("max_wal_size", "1024", "MB")).risk).toMatch(/\dGB|\dMB/);
    expect(one(setting("track_io_timing", "off"))).toMatchObject({ status: "warning", recommended: "on", risk: null });
  });
  it("reads -1 of autovacuum as the limit of VACUUM", () => {
    const [advice] = adviseSettings([setting("autovacuum_vacuum_cost_limit", "-1"), setting("vacuum_cost_limit", "200")], profile);
    expect(advice).toMatchObject({ current: "200", recommended: "2000" });
  });
  it("gives no advice without a profile", () => {
    expect(one(setting("shared_buffers", "16384", "8kB"), null)).toMatchObject({ status: "unknown", recommended: null, current: "128MB" });
  });
});

it("recognizes who runs the server", () => {
  const none = { rds: false, azure: false, managed: false };
  expect(detectHost("db.abc.eu-west-1.rds.amazonaws.com", none)).toBe("rds");
  expect(detectHost("10.0.0.4", { ...none, rds: true })).toBe("rds");
  expect(detectHost("shop.postgres.database.azure.com", none)).toBe("azure");
  expect(detectHost("shop-do-user-1.b.db.ondigitalocean.com", none)).toBe("digitalocean");
  expect(detectHost("db.xyz.supabase.co", none)).toBe("managed");
  expect(detectHost("192.168.1.20", none)).toBe("self");
  expect(detectHost("evil-rds.amazonaws.com.example.org", none)).toBe("self");
});

it("checks the profile", () => {
  const query = { totalRamGb: "16", cpuCores: "8", diskType: "ssd", workloadType: "web" };
  expect(parseProfile({}, 200)).toBeNull();
  expect(parseProfile(query, 200)).toMatchObject({ totalRamGb: 16, maxConnections: 200 });
  for (const wrong of [{ totalRamGb: "" }, { totalRamGb: "x" }, { cpuCores: "0" }, { cpuCores: "2.5" }, { diskType: "tape" }, { workloadType: undefined }, { maxConnections: "-3" }]) {
    expect(parseProfile({ ...query, ...wrong }, 200)).toHaveProperty("error");
  }
});
