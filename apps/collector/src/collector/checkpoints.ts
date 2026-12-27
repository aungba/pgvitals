import { safeQuery } from "../lib/safe-query.js";

/** What PostgreSQL counted since the last reset. */
export interface Checkpoints {
  /** Started because WAL ran full, before their time. */
  requested: number;
  timed: number;
  writeMs: number;
  syncMs: number;
  buffers: number;
}

/** PostgreSQL 17 moved these counters to a view of their own, with other names. */
export async function readCheckpoints(connectionString: string): Promise<Checkpoints> {
  const [{ moved }] = await safeQuery<Array<{ moved: boolean }>>(
    connectionString,
    "SELECT to_regclass('pg_catalog.pg_stat_checkpointer') IS NOT NULL AS moved",
    { timeoutMs: 5000 }
  );
  const [row] = await safeQuery<Checkpoints[]>(
    connectionString,
    moved
      ? `SELECT num_requested::float8 AS requested, num_timed::float8 AS timed, write_time::float8 AS "writeMs",
           sync_time::float8 AS "syncMs", buffers_written::float8 AS buffers FROM pg_stat_checkpointer`
      : `SELECT checkpoints_req::float8 AS requested, checkpoints_timed::float8 AS timed, checkpoint_write_time::float8 AS "writeMs",
           checkpoint_sync_time::float8 AS "syncMs", buffers_checkpoint::float8 AS buffers FROM pg_stat_bgwriter`,
    { timeoutMs: 5000 }
  );
  return row;
}
