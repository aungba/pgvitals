/* ===================================================================
   The SQL that prepares a database for monitoring. The app, the docs
   and the website all show this one.
   =================================================================== */

export const MONITOR_USER = "pgvitals_monitor";

export interface SetupChoices {
  /** Lets PostgreSQL show the plan of a query, which needs the right to read its tables. */
  plans: boolean;
  /** HypoPG, to test an index without creating it. */
  indexTests: boolean;
}

export function setupSql({ plans, indexTests }: SetupChoices): string {
  return [
    `-- Run this as an administrator, in the database to monitor
CREATE ROLE ${MONITOR_USER} WITH LOGIN PASSWORD 'choose_a_strong_password';
GRANT CONNECT ON DATABASE your_database TO ${MONITOR_USER};

-- See sessions, locks and statistics
GRANT pg_monitor TO ${MONITOR_USER};

-- Collect the speed of queries
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;`,
    plans &&
      `-- Show query plans. Repeat for each schema with tables
GRANT USAGE ON SCHEMA public TO ${MONITOR_USER};
GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${MONITOR_USER};
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${MONITOR_USER};`,
    indexTests && `-- Test an index without creating it\nCREATE EXTENSION IF NOT EXISTS hypopg;`,
  ].filter(Boolean).join("\n\n");
}
