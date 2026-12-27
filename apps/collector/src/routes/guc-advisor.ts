import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { db, monitoredDatabases } from "@pgvitals/db";
import {
  DISKS, SETTING_NAMES, WORKLOADS, adviseSettings, detectHost,
  type DiskType, type HardwareProfile, type LiveSetting, type WorkloadType,
} from "../collector/guc-advisor.js";
import { config } from "../config.js";
import { describeError } from "../lib/describe-error.js";
import { decrypt } from "../lib/encryption.js";
import { hideErrors } from "../lib/route-errors.js";
import { safeQuery } from "../lib/safe-query.js";
import { authMiddleware } from "../middleware/auth.js";

type ProfileQuery = Partial<Record<"totalRamGb" | "cpuCores" | "diskType" | "workloadType" | "maxConnections", string>>;

/** The profile asked for, null when there is none, or what is wrong with it. */
export function parseProfile(query: ProfileQuery, maxConnections: number): HardwareProfile | null | { error: string } {
  if (query.totalRamGb === undefined) return null;
  const ram = Number(query.totalRamGb);
  const cores = Number(query.cpuCores);
  const connections = query.maxConnections === undefined ? maxConnections : Number(query.maxConnections);
  if (!(ram >= 0.5 && ram <= 24_576)) return { error: "Memory must be between 0.5 and 24576 GB" };
  if (!(Number.isInteger(cores) && cores >= 1 && cores <= 1024)) return { error: "CPU cores must be a whole number from 1 to 1024" };
  if (!(Number.isInteger(connections) && connections >= 1 && connections <= 262_143)) return { error: "Connections must be a whole number from 1 to 262143" };
  if (!DISKS.includes(query.diskType as DiskType)) return { error: `The disk must be one of ${DISKS.join(", ")}` };
  if (!WORKLOADS.includes(query.workloadType as WorkloadType)) return { error: `The workload must be one of ${WORKLOADS.join(", ")}` };
  return {
    totalRamGb: ram, cpuCores: cores, maxConnections: connections,
    diskType: query.diskType as DiskType, workloadType: query.workloadType as WorkloadType,
  };
}

const SETTINGS_QUERY = `
SELECT name, setting, unit, context FROM pg_settings WHERE name IN (${SETTING_NAMES.map((n) => `'${n}'`).join(", ")})`;

const HOST_QUERY = `
SELECT
  current_setting('server_version') AS version,
  EXISTS (SELECT 1 FROM pg_settings WHERE name LIKE 'rds.%') OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_superuser') AS rds,
  EXISTS (SELECT 1 FROM pg_settings WHERE name LIKE 'azure.%') OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'azure_pg_admin') AS azure,
  EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('cloudsqlsuperuser', 'alloydbsuperuser', 'neon_superuser', 'supabase_admin')) AS managed`;

export default async function gucRoutes(app: FastifyInstance): Promise<void> {
  hideErrors(app, "Failed to load the configuration");

  /** GET — the settings now, and with a profile of the server, what to change. */
  app.get<{ Params: { id: string }; Querystring: ProfileQuery }>(
    "/api/databases/:id/guc-advice",
    { preHandler: [authMiddleware] },
    async (request, reply) => {
      const [row] = await db
        .select({ encrypted: monitoredDatabases.connectionStringEncrypted, cpuCores: monitoredDatabases.cpuCores })
        .from(monitoredDatabases)
        .where(and(eq(monitoredDatabases.id, request.params.id), eq(monitoredDatabases.orgId, request.auth.orgId)));
      if (!row) return reply.status(404).send({ error: "Database not found" });

      const connectionString = decrypt(row.encrypted, config.encryptionKey);
      let live: LiveSetting[];
      let server: { version: string; rds: boolean; azure: boolean; managed: boolean };
      try {
        live = [...(await safeQuery<(LiveSetting & Record<string, unknown>)[]>(connectionString, SETTINGS_QUERY, { timeoutMs: 5000 }))];
        [server] = await safeQuery<(typeof server & Record<string, unknown>)[]>(connectionString, HOST_QUERY, { timeoutMs: 5000 });
      } catch (err) {
        // Advice without the real values would be a guess
        request.log.warn({ err, dbId: request.params.id }, "Failed to read pg_settings");
        return reply.status(502).send({ error: `The settings can't be read: ${describeError(err)}` });
      }

      const maxConnections = Number(live.find((s) => s.name === "max_connections")?.setting) || 100;
      const profile = parseProfile(request.query, maxConnections);
      if (profile && "error" in profile) return reply.status(400).send(profile);
      return reply.send({
        version: server.version,
        host: detectHost(new URL(connectionString).hostname, server),
        known: { cpuCores: row.cpuCores, maxConnections },
        profile,
        settings: adviseSettings(live, profile),
        checkedAt: new Date().toISOString(),
      });
    }
  );
}
