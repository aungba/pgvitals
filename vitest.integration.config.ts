import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import { collectorEnv } from "./apps/web/e2e-fullstack/env.mjs";
import base from "./vitest.config";

/**
 * Tests that need a real Postgres. Run by scripts/e2e-full.mjs against its
 * throwaway containers, or on their own after `e2e-full.mjs --keep`.
 */
const config = mergeConfig(base, {
  resolve: {
    alias: {
      "@clerk/backend": fileURLToPath(new URL("./apps/collector/tests-integration/clerk-fake.ts", import.meta.url)),
    },
  },
  test: {
    // A Clerk key turns real sign-in on; the library itself is replaced above
    env: { ...collectorEnv, CLERK_SECRET_KEY: "sk_test_e2e" },
    fileParallelism: false,
  },
});
// mergeConfig joins arrays, which would also run the unit tests
config.test!.include = ["apps/collector/tests-integration/**/*.test.ts"];

export default defineConfig(config);
