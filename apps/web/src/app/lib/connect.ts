import type { ConnectionDetails } from "./api";

/* ===================================================================
   Adding a database — what went wrong, and what a test found
   =================================================================== */

const CAUSES: [RegExp, string][] = [
  [/password authentication failed|no password supplied|SASL/i, "The user or password is wrong."],
  [/no pg_hba\.conf entry/i, "The server doesn't accept this user from our address. Allow it in pg_hba.conf, or in the network settings of your provider."],
  [/database ".*" does not exist/i, "There is no database with this name on the server."],
  [/role ".*" does not exist/i, "There is no such user on the server."],
  [/ENOTFOUND|EAI_AGAIN/, "There is no server with this name. Check the host."],
  [/ECONNREFUSED/, "Nothing answers on this host and port. Check the port, and that PostgreSQL accepts connections from outside."],
  [/timeout|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/i, "The server didn't answer in time. Check that its firewall or security group lets PG Vitals in."],
  [/too many (clients|connections)|remaining connection slots/i, "All connections of the server are in use."],
  [/ssl|certificate|encryption/i, "The secure connection failed. Try ?sslmode=require at the end of the address."],
];

/** The error in plain words. Null when we only have the server's own text. */
export const explainConnectionError = (message: string): string | null =>
  CAUSES.find(([pattern]) => pattern.test(message))?.[1] ?? null;

export interface AccessCheck {
  label: string;
  state: "good" | "warning" | "neutral";
  status: string;
  text: string;
  sql?: string;
}

/** What will work with this user, and the SQL for what won't. */
export function describeAccess({ access, user }: ConnectionDetails): AccessCheck[] {
  if (!access) return [];
  return [
    access.canSeeSessions
      ? { label: "Sessions and locks", state: "good", status: "Works", text: "The user can see what everyone is doing." }
      : {
          label: "Sessions and locks", state: "warning", status: "Not allowed",
          text: "The user can't see the queries of others, so PG Vitals couldn't name the cause of a problem.",
          sql: `GRANT pg_monitor TO ${user};`,
        },
    access.queryStats
      ? { label: "Query speed", state: "good", status: "Works", text: "pg_stat_statements is on." }
      : access.queryStatsError
        ? { label: "Query speed", state: "warning", status: "Not working", text: `pg_stat_statements is installed but can't be read: ${access.queryStatsError}` }
        : {
            label: "Query speed", state: "warning", status: "Off",
            text: "Queries, Plans and most index advice stay empty without pg_stat_statements. The server must also list it in shared_preload_libraries, which needs a restart.",
            sql: "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;",
          },
    access.hypopg
      ? { label: "Index tests", state: "good", status: "Works", text: "HypoPG is installed." }
      : { label: "Index tests", state: "neutral", status: "Off", text: "Optional. With HypoPG you can test an index without creating it.", sql: "CREATE EXTENSION IF NOT EXISTS hypopg;" },
  ];
}
