import { defineConfig, devices } from "@playwright/test";
import { API_URL, PORTS, WEB_URL, collectorEnv, webEnv } from "./e2e-fullstack/env.mjs";

/**
 * Full-stack tests: real collector, Postgres and Redis, no mocked API.
 * Run through `pnpm test:e2e:full`, which prepares the containers and the build.
 */
export default defineConfig({
  testDir: "./e2e-fullstack",
  outputDir: "./test-results/fullstack",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1, // the tests share one organization
  forbidOnly: !!process.env.CI,
  reporter: [["list"]],
  use: {
    baseURL: WEB_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "fullstack", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "node_modules/.bin/tsx src/index.ts",
      cwd: "../collector",
      url: `${API_URL}/health`,
      env: collectorEnv,
      reuseExistingServer: false,
      stdout: "pipe",
    },
    {
      command: `node_modules/.bin/next start --port ${PORTS.web}`,
      url: WEB_URL,
      env: webEnv,
      reuseExistingServer: false,
    },
  ],
});
