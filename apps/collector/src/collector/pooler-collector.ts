import type { FastifyBaseLogger } from "fastify";
import { db, poolerSnapshots, monitoredDatabases } from "@pgvitals/db";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { decrypt } from "../lib/encryption.js";
import { config } from "../config.js";
import { recordCheck } from "../lib/check-status.js";
import { describeError } from "../lib/describe-error.js";
import type { GeneratedHint } from "./rules-engine.js";

/* ===================================================================
   PgBouncer Collector — reads SHOW POOLS from PgBouncer's admin console.
   Only for databases with a PgBouncer address.
   =================================================================== */

const TIMEOUT_MS = 10_000;
/** More clients than this waiting on one pool is critical. */
const CRITICAL_WAITING = 5;

/** PgBouncer has one pool for each pair of database and user. */
export interface Pool {
  poolName: string;
  userName: string;
  clActive: number;
  clWaiting: number;
  svActive: number;
  svIdle: number;
  maxWaitMs: number;
}

/** Returns what is wrong with a PgBouncer address, or null if it can be tried. */
export function poolerAddressError(address: unknown): string | null {
  if (typeof address !== "string" || !address.trim()) return "Enter the address of PgBouncer";
  address = address.trim();
  if (!/^postgres(ql)?:\/\//.test(address as string)) return "The address must start with postgresql://";
  // Not `new URL`: passwords often have characters it refuses
  const [, name] = (address as string).split(/[?#]/)[0].match(/\/([^/@]*)$/) ?? [];
  if (name !== "pgbouncer") return "The address must end in /pgbouncer, the name of PgBouncer's admin console";
  return null;
}

/** Reads all pools. Throws when PgBouncer can't be reached or refuses. */
export async function readPools(address: string): Promise<Pool[]> {
  // The console understands neither prepared statements nor the driver's own first query
  const client = postgres(address, { max: 1, connect_timeout: 10, prepare: false, fetch_types: false, onnotice: () => {} });
  let timer: NodeJS.Timeout | undefined;
  try {
    const rows = await Promise.race([
      client.unsafe("SHOW POOLS"),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`PgBouncer didn't answer within ${TIMEOUT_MS / 1000} seconds`)), TIMEOUT_MS);
      }),
    ]);
    return rows
      // The console itself, which is us
      .filter((r) => r.database !== "pgbouncer")
      .map((r) => ({
        poolName: r.database,
        userName: r.user,
        clActive: Number(r.cl_active),
        clWaiting: Number(r.cl_waiting),
        svActive: Number(r.sv_active),
        // "used" connections are idle too, only for longer
        svIdle: Number(r.sv_idle) + Number(r.sv_used ?? 0),
        maxWaitMs: Number(r.maxwait) * 1000 + Number(r.maxwait_us ?? 0) / 1000,
      }));
  } finally {
    clearTimeout(timer);
    await client.end({ timeout: 2 }).catch(() => {});
  }
}

function poolHint(p: Pool): GeneratedHint {
  return {
    ruleType: "pool_exhaustion",
    severity: p.clWaiting > CRITICAL_WAITING ? "critical" : "warning",
    title: `PgBouncer pool is full: ${p.poolName}`,
    description: `${p.clWaiting} client(s) of "${p.poolName}" (user ${p.userName}) are waiting for a server connection, the first one for ${(p.maxWaitMs / 1000).toFixed(1)}s. Look for long transactions that hold server connections, or raise pool_size.`,
    metadata: {
      pool_name: p.poolName,
      user_name: p.userName,
      cl_active: p.clActive,
      cl_waiting: p.clWaiting,
      sv_active: p.svActive,
      sv_idle: p.svIdle,
      max_wait_ms: p.maxWaitMs,
    },
    value: p.clWaiting,
  };
}

/** Returns null if the check couldn't run, which must not count as "no problems". */
export async function collectPoolerStats(monitoredDbId: string, log: FastifyBaseLogger): Promise<GeneratedHint[] | null> {
  const [monitoredDb] = await db
    .select({ address: monitoredDatabases.pgbouncerConnectionStringEncrypted })
    .from(monitoredDatabases)
    .where(eq(monitoredDatabases.id, monitoredDbId))
    .limit(1);
  if (!monitoredDb) {
    log.warn({ monitoredDbId }, "DB not found for pooler collection");
    return null;
  }
  if (!monitoredDb.address) return [];

  let pools: Pool[];
  try {
    pools = await readPools(decrypt(monitoredDb.address, config.encryptionKey));
  } catch (err) {
    log.warn({ err, monitoredDbId }, "Failed to read PgBouncer's pools");
    await recordCheck(monitoredDbId, "pooler", { error: describeError(err) });
    return null;
  }
  await savePools(monitoredDbId, pools);
  return pools.filter((p) => p.clWaiting > 0).map(poolHint);
}

export async function savePools(monitoredDbId: string, pools: Pool[]) {
  const at = new Date();
  if (pools.length) await db.insert(poolerSnapshots).values(pools.map((p) => ({ monitoredDbId, capturedAt: at, ...p })));
  await recordCheck(monitoredDbId, "pooler", { at });
}
