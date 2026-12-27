import { safeQuery } from "../lib/safe-query.js";

/** The user's own tables. TimescaleDB keeps its chunks in schemas of its own. */
export const USER_TABLES = `schemaname NOT LIKE '\\_timescaledb%' AND relname NOT LIKE '\\_hyper\\_%'`;

export interface WaitingTable {
  schemaName: string;
  tableName: string;
  deadTuples: number;
  liveTuples: number;
  deadTupleRatio: number;
  /** Autovacuum starts at this many dead rows. */
  startsAt: number;
  /** Autovacuum is switched off for this table. */
  disabled: boolean;
  lastVacuum: string | null;
}

export interface Autovacuum {
  enabled: boolean;
  maxWorkers: number;
  /** What the workers are doing, on the whole server. Null when our user may not see it. */
  running: Array<{ task: string; seconds: number }> | null;
  /** Tables with more dead rows than the limit at which autovacuum starts. */
  waiting: WaitingTable[];
}

/** pg_monitor contains this role. Without it, other users' sessions are hidden. */
const STATE_QUERY = `
SELECT
  current_setting('autovacuum')::bool AS enabled,
  current_setting('autovacuum_max_workers')::int AS "maxWorkers",
  pg_has_role(current_user, 'pg_read_all_stats', 'USAGE') AS "canSee",
  COALESCE((
    SELECT json_agg(json_build_object(
      'task', regexp_replace(query, '^autovacuum: ', ''),
      'seconds', GREATEST(0, EXTRACT(EPOCH FROM clock_timestamp() - xact_start))::int) ORDER BY xact_start)
    FROM pg_stat_activity WHERE backend_type = 'autovacuum worker'
  ), '[]') AS running`;

const WAITING_QUERY = `
SELECT * FROM (
  SELECT
    s.schemaname AS "schemaName",
    s.relname AS "tableName",
    s.n_dead_tup::float8 AS "deadTuples",
    s.n_live_tup::float8 AS "liveTuples",
    round(s.n_dead_tup * 100.0 / NULLIF(s.n_live_tup + s.n_dead_tup, 0), 2)::float8 AS "deadTupleRatio",
    (COALESCE(o.threshold, current_setting('autovacuum_vacuum_threshold')::float8)
      + COALESCE(o.scale, current_setting('autovacuum_vacuum_scale_factor')::float8) * GREATEST(c.reltuples, 0))::float8 AS "startsAt",
    NOT COALESCE(o.enabled, true) AS disabled,
    GREATEST(s.last_vacuum, s.last_autovacuum)::text AS "lastVacuum"
  FROM pg_stat_user_tables s
  JOIN (SELECT oid, reltuples, reloptions FROM pg_class) c ON c.oid = s.relid
  LEFT JOIN LATERAL (
    SELECT
      max(option_value) FILTER (WHERE option_name = 'autovacuum_vacuum_threshold')::float8 AS threshold,
      max(option_value) FILTER (WHERE option_name = 'autovacuum_vacuum_scale_factor')::float8 AS scale,
      max(option_value) FILTER (WHERE option_name = 'autovacuum_enabled')::bool AS enabled
    FROM pg_options_to_table(c.reloptions)
  ) o ON true
  WHERE ${USER_TABLES}
) t
WHERE "deadTuples" > "startsAt"
ORDER BY "deadTuples" DESC
LIMIT 50`;

export async function readAutovacuum(connectionString: string): Promise<Autovacuum> {
  const [state] = await safeQuery<Array<{ enabled: boolean; maxWorkers: number; canSee: boolean; running: Autovacuum["running"] }>>(
    connectionString, STATE_QUERY, { timeoutMs: 5000 }
  );
  const waiting = await safeQuery<WaitingTable[]>(connectionString, WAITING_QUERY, { timeoutMs: 10000 });
  return {
    enabled: state.enabled,
    maxWorkers: state.maxWorkers,
    running: state.canSee ? state.running : null,
    waiting: [...waiting].map((t) => ({ ...t, lastVacuum: t.lastVacuum && new Date(t.lastVacuum).toISOString() })),
  };
}
