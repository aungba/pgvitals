/**
 * Settings shared by scripts/e2e-full.mjs, playwright.fullstack.config.ts and the tests.
 * Everything here is throwaway: the stack only exists while the tests run.
 *
 * Values are set explicitly, including empty ones, so they win over the .env files.
 */
export const PORTS = { appDb: 55442, targetDb: 55443, pgbouncer: 55444, redis: 56479, web: 3100, collector: 3101 };

export const APP_DB_URL = `postgresql://e2e:e2e@127.0.0.1:${PORTS.appDb}/pgvitals_e2e`;
export const TARGET_DB_URL = `postgresql://e2e:e2e@127.0.0.1:${PORTS.targetDb}/e2e_target`;
/** Reaches the target database through PgBouncer, with one server connection per pool. */
export const POOLED_DB_URL = `postgresql://e2e:e2e@127.0.0.1:${PORTS.pgbouncer}/e2e_target`;
/** PgBouncer's admin console. */
export const PGBOUNCER_URL = `postgresql://e2e:e2e@127.0.0.1:${PORTS.pgbouncer}/pgbouncer`;
export const WEB_URL = `http://127.0.0.1:${PORTS.web}`;
export const API_URL = `http://127.0.0.1:${PORTS.collector}`;

export const STRIPE_WEBHOOK_SECRET = "whsec_e2e";
export const STRIPE_CUSTOMER_ID = "cus_e2e";
export const PRO_PRICE_ID = "price_e2e_pro";
export const TEAM_PRICE_ID = "price_e2e_team";

export const collectorEnv = {
  NODE_ENV: "test",
  LOG_LEVEL: process.env.E2E_LOG_LEVEL ?? "error",
  DATABASE_URL: APP_DB_URL,
  REDIS_URL: `redis://127.0.0.1:${PORTS.redis}`,
  COLLECTOR_PORT: String(PORTS.collector),
  POLLING_INTERVAL_MS: "2000",
  QUERY_STATS_INTERVAL_MS: "5000",
  ENCRYPTION_KEY: "e2".repeat(32),
  DASHBOARD_BASE_URL: WEB_URL,
  // Empty key = the collector's dev mode, which signs in as the first organization
  CLERK_SECRET_KEY: "",
  SLACK_SIGNING_SECRET: "",
  GEMINI_API_KEY: "",
  OPENAI_API_KEY: "",
  STRIPE_SECRET_KEY: "sk_test_e2e",
  STRIPE_WEBHOOK_SECRET,
  STRIPE_PRO_PRICE_ID: PRO_PRICE_ID,
  STRIPE_TEAM_PRICE_ID: TEAM_PRICE_ID,
};

export const webEnv = {
  NEXT_DIST_DIR: ".next-e2e",
  NEXT_PUBLIC_E2E: "true",
  PLAYWRIGHT_TEST: "true",
  NEXT_PUBLIC_API_URL: API_URL,
  // The app needs a well-formed key to build. This one decodes to
  // "clerk.e2e.invalid", so the tests can't reach a real Clerk account.
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from("clerk.e2e.invalid$").toString("base64")}`,
  CLERK_SECRET_KEY: "sk_test_e2e",
  NEXT_PUBLIC_STRIPE_PRO_PRICE_ID: PRO_PRICE_ID,
  NEXT_PUBLIC_STRIPE_TEAM_PRICE_ID: TEAM_PRICE_ID,
};
