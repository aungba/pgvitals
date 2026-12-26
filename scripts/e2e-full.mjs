/**
 * Runs the integration and full-stack browser tests against a throwaway stack:
 * containers -> migrations -> seed -> integration tests + web build -> Playwright -> clean up.
 *
 *   node scripts/e2e-full.mjs [--keep] [playwright args...]
 *
 * --keep leaves the containers running afterwards for debugging.
 */
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  APP_DB_URL,
  PORTS,
  STRIPE_CUSTOMER_ID,
  TARGET_DB_URL,
  webEnv,
} from "../apps/web/e2e-fullstack/env.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(root, "apps/web");
const dbPackage = join(root, "packages/db");
const postgres = createRequire(join(dbPackage, "package.json"))("postgres");

const args = process.argv.slice(2);
const keep = args.includes("--keep");
const playwrightArgs = args.filter((a) => a !== "--keep");

const composeArgs = ["compose", "-f", join(root, "docker-compose.e2e.yml")];

let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    interrupted = true;
    for (const child of children) child.kill(signal);
  });
}

const children = new Set();

/** Runs a command. Output is held back and only shown on failure, unless `live`. */
function run(command, commandArgs, { cwd = root, env = {}, live = false } = {}) {
  if (interrupted) return Promise.reject(new Error("Interrupted"));
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd,
      env: { ...process.env, ...env },
      stdio: live ? "inherit" : ["ignore", "pipe", "pipe"],
    });
    children.add(child);
    let output = "";
    child.stdout?.on("data", (d) => (output += d));
    child.stderr?.on("data", (d) => (output += d));
    child.on("error", reject);
    child.on("close", (code) => {
      children.delete(child);
      if (code === 0) return resolve();
      if (output) console.error(output);
      reject(new Error(`${command} ${commandArgs[0]} failed (exit ${code})`));
    });
  });
}

function removeContainers() {
  spawnSync("docker", [...composeArgs, "down", "--volumes"], { stdio: "ignore" });
}

function assertPortFree(name, port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", () => reject(new Error(`Port ${port} (${name}) is already in use.`)));
    server.listen(port, "127.0.0.1", () => server.close(resolve));
  });
}

async function prepareDatabases() {
  await Promise.all([
    run("docker", [...composeArgs, "up", "-d", "--wait"]),
    run("node_modules/.bin/tsc", [], { cwd: dbPackage }),
  ]);
  await run("node_modules/.bin/tsx", ["src/migrate.ts"], {
    cwd: dbPackage,
    env: { DATABASE_URL: APP_DB_URL },
  });

  const app = postgres(APP_DB_URL, { max: 1 });
  const target = postgres(TARGET_DB_URL, { max: 1 });
  try {
    const [org] = await app`
      INSERT INTO organizations (name, plan_tier, stripe_customer_id)
      VALUES ('E2E Org', 'pro', ${STRIPE_CUSTOMER_ID}) RETURNING id`;
    await app`INSERT INTO users (org_id, email, role) VALUES (${org.id}, 'e2e@example.com', 'owner')`;

    await target`CREATE EXTENSION pg_stat_statements`;
    await target`CREATE TABLE e2e_orders (id serial PRIMARY KEY, customer_id int NOT NULL, total numeric NOT NULL)`;
    await target`INSERT INTO e2e_orders (customer_id, total) SELECT i % 100, i FROM generate_series(1, 5000) i`;
  } finally {
    await Promise.all([app.end(), target.end()]);
  }
}

function runIntegrationTests() {
  return run("node_modules/.bin/vitest", ["run", "--config", "vitest.integration.config.ts"], { live: true });
}

/** Next.js rewrites these two tracked files when the build folder changes, so put them back. */
async function buildWeb() {
  const files = ["tsconfig.json", "next-env.d.ts"].map((f) => join(web, f));
  const originals = files.map((f) => readFileSync(f));
  try {
    await run("node_modules/.bin/next", ["build"], { cwd: web, env: webEnv });
  } finally {
    files.forEach((f, i) => writeFileSync(f, originals[i]));
  }
}

let started = false;
try {
  if (spawnSync("docker", ["info"], { stdio: "ignore" }).status !== 0) {
    throw new Error("Docker isn't running. Start it and try again.");
  }
  removeContainers(); // left over from --keep or a crash
  await Promise.all(Object.entries(PORTS).map(([name, port]) => assertPortFree(name, port)));

  started = true;
  console.log("Starting the test stack and building the web app...");
  const results = await Promise.allSettled([
    prepareDatabases().then(runIntegrationTests),
    buildWeb(),
  ]);
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw failed.reason;

  await run(
    "node_modules/.bin/playwright",
    ["test", "--config", "playwright.fullstack.config.ts", ...playwrightArgs],
    { cwd: web, live: true },
  );
} catch (err) {
  console.error(`\n${interrupted ? "Interrupted" : err.message}`);
  process.exitCode = 1;
} finally {
  if (started && keep) {
    console.log("Containers left running. Remove them with: docker compose -f docker-compose.e2e.yml down -v");
  } else if (started) {
    removeContainers();
  }
}
