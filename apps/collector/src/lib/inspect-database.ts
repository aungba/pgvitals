import type { FastifyBaseLogger } from "fastify";
import postgres from "postgres";
import { queryReadOnly } from "./safe-query.js";

export interface DatabaseDetails {
  version: string;
  databaseName: string;
  /** The user in the address, quoted if SQL needs that. */
  user: string;
  maxConnections: number;
  /** What works with this user and server. Null when that couldn't be checked. */
  access: {
    /** Other users' sessions and queries. */
    canSeeSessions: boolean;
    /** pg_stat_statements is installed and can be read. */
    queryStats: boolean;
    /** Why not, in PostgreSQL's words. */
    queryStatsError: string | null;
    hypopg: boolean;
  } | null;
}

/** Connects once and looks at the server. Throws when it can't connect. */
export async function inspectDatabase(connectionString: string, log: FastifyBaseLogger): Promise<DatabaseDetails> {
  const client = postgres(connectionString, {
    max: 1, connect_timeout: 10, prepare: false, connection: { application_name: "pgvitals_setup" }, onnotice: () => {},
  });
  try {
    const [server] = await queryReadOnly<{ version: string; name: string; user: string; max: number }[]>(client, `
      SELECT current_setting('server_version') AS version, current_database() AS name,
        quote_ident(current_user) AS "user", current_setting('max_connections')::int AS max`);
    return {
      version: server.version.split(" ")[0],
      databaseName: server.name,
      user: server.user,
      maxConnections: server.max,
      access: await readAccess(client).catch((err) => {
        log.warn({ err }, "Couldn't check what the monitoring user may do");
        return null;
      }),
    };
  } finally {
    await client.end({ timeout: 3 }).catch(() => {});
  }
}

async function readAccess(client: postgres.Sql): Promise<NonNullable<DatabaseDetails["access"]>> {
  const [found] = await queryReadOnly<{ sessions: boolean; stats: boolean; hypopg: boolean }[]>(client, `
    SELECT pg_has_role(current_user, 'pg_read_all_stats', 'USAGE') AS sessions,
      EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements') AS stats,
      EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'hypopg') AS hypopg`);
  let queryStatsError: string | null = null;
  if (found.stats) {
    // Installed isn't enough: the server must also load it when it starts
    await queryReadOnly(client, "SELECT 1 FROM pg_stat_statements LIMIT 1").catch((err: Error) => { queryStatsError = err.message; });
  }
  return {
    canSeeSessions: found.sessions,
    queryStats: found.stats && queryStatsError === null,
    queryStatsError,
    hypopg: found.hypopg,
  };
}
