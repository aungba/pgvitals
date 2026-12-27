# PG Vitals — Frequently Asked Questions (FAQ)

Comprehensive answers to common questions about PG Vitals architecture, performance overhead, security, configuration, and troubleshooting.

---

## Table of Contents

1. [General & Architecture](#1-general--architecture)
2. [Performance & Overhead](#2-performance--overhead)
3. [Security & Credentials](#3-security--credentials)
4. [Target Database Compatibility](#4-target-database-compatibility)
5. [Extensions & Advanced Features](#5-extensions--advanced-features)
6. [Alerting & Integrations](#6-alerting--integrations)
7. [Troubleshooting & Common Errors](#7-troubleshooting--common-errors)

---

## 1. General & Architecture

### What is PG Vitals?
It watches PostgreSQL databases, tells you when something goes wrong, and shows what caused it: the session that blocks the others, the query that got slower, the index that is missing, or the setting that doesn't fit.

### How does PG Vitals differ from tools like pgAdmin or Datadog?
- **pgAdmin, DBeaver**: show a database while you look at it. PG Vitals keeps watching, so you can also see what happened last night.
- **Datadog, New Relic**: watch your whole system. PG Vitals only does PostgreSQL, and goes from the symptom to the session, plan or index behind it, with the SQL that helps.

### What is the architecture of PG Vitals?
PG Vitals is structured as a TypeScript monorepo managed with `pnpm`:
- **`apps/collector`**: Fastify-based ingestion and diagnostic engine with BullMQ job queues, SSE real-time broadcasting, and OpenAPI 3.1 documentation.
- **`apps/web`**: Next.js 14 App Router dashboard with Tailwind CSS, Lucide icons, and Recharts.
- **`packages/db`**: Drizzle ORM schema definitions and database client migrations targeting TimescaleDB.
- **Infrastructure**: TimescaleDB (time-series hypertable storage) and Redis (job queue & rate limiting).

---

## 2. Performance & Overhead

### What is the performance impact on monitored databases?
PG Vitals normally keeps at most two connections open, runs its checks in read-only transactions, and gives up on a check after 15 seconds at the latest. How much its checks cost depends on the server, for example on the number of tables. They carry the comment `/* pgvitals */`, so you can measure them in `pg_stat_statements`. Open browser tabs don't add checks.

### How often does PG Vitals check?
- **Connections, sessions, locks**: every 10 seconds (`POLLING_INTERVAL_MS`)
- **Queries, plans, indexes, schema, vacuum, replication, PgBouncer, server events**: every 5 minutes (`QUERY_STATS_INTERVAL_MS`)
- **Table sizes**: once an hour

---

## 3. Security & Credentials

### What permissions does the monitoring user need?
- `CONNECT` on the database and the role `pg_monitor`, to see sessions, locks and statistics
- The extension `pg_stat_statements`, for the speed of queries
- Optional: `SELECT` on your tables. PostgreSQL only shows the plan of a query to a user who may read its tables
- Optional: the extension `hypopg`, to test an index without creating it

The page **Add database** shows the SQL. PG Vitals doesn't need a superuser and doesn't end sessions itself: it gives you the SQL to run.

### How are connection strings and passwords stored?
Connection strings are encrypted with **AES-256-GCM** (`v1:iv:authTag:ciphertext`) before they are saved. The key is `ENCRYPTION_KEY` in the settings of the collector, 64 hex characters.

### Does PG Vitals store the values in queries?
`pg_stat_statements` replaces them with `$1` before PG Vitals sees them. In running queries, PG Vitals replaces numbers and quoted text itself before saving them. It recognizes them by their form, so a value in an unusual place can be missed.

### Is anything sent to an AI?
Only when someone presses **Get advice** and `GEMINI_API_KEY` or `OPENAI_API_KEY` is set. It then gets the SQL, the plan, and how often and how fast the query runs.

---

## 4. Target Database Compatibility

### Which PostgreSQL versions are supported?
**PostgreSQL 13 and newer.** Older versions name the columns of `pg_stat_statements` differently, so the speed of queries can't be read.

### Which cloud database providers are supported?
PG Vitals works with any standard PostgreSQL endpoint, including:
- **AWS RDS & AWS Aurora PostgreSQL**
- **Google Cloud SQL & AlloyDB**
- **Azure Database for PostgreSQL (Flexible Server)**
- **DigitalOcean Managed Databases**
- **Supabase**
- **Neon Serverless Postgres**
- **Timescale Cloud**
- **Self-Hosted / Bare-Metal / Docker PostgreSQL**

---

## 5. Extensions & Advanced Features

### What is `pg_stat_statements` and do I need it?
`pg_stat_statements` is a standard PostgreSQL contrib module that tracks execution counts, total time, and block I/O per normalized SQL statement. While PG Vitals can monitor active connections and lock trees without it, `pg_stat_statements` is **strongly recommended** for query performance analytics, and index recommendations.

To enable it:
```ini
# postgresql.conf
shared_preload_libraries = 'pg_stat_statements'
pg_stat_statements.track = all
```
```sql
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
```

### How does HypoPG simulation work?
[HypoPG](https://hypopg.readthedocs.io/) is an open-source extension that allows creating hypothetical, in-memory indexes that consume no disk space and do not perform table scans. PG Vitals uses HypoPG to run `EXPLAIN` simulations, proving whether an index will improve query performance before you build it in production.

### Can PG Vitals monitor PgBouncer connection pools?
Yes. Enter the address of its admin console on the Pooler page. PG Vitals reads `SHOW POOLS` every 5 minutes, and shows how many clients wait and for how long.

---

## 6. Alerting & Integrations

### Which alert channels are supported?
- **Slack**: a message with what was seen, the likely cause and a link
- **PagerDuty**: one incident for problems that belong together, closed when they are gone
- **Microsoft Teams**: a card in a channel
- **Email**: through your own SMTP server
- **Webhook**: JSON, signed with HMAC-SHA256

### How does PG Vitals find the cause of a problem?
It compares each number with the hour before: connections and open transactions of each service, waiting sessions, queries, dead rows, WAL and replicas. A cause must have started before its effect, and needs direct evidence to be called likely. The Incidents page shows the evidence for and against every cause it checked. If none fits, it says so.

It only uses SQL, so it works the same on AWS RDS, Azure, DigitalOcean and your own servers. It can't see new releases, the server's CPU and disk, or PostgreSQL's logs.

### Can I end a session from Slack?
No. The message links to the incident, and the app gives you the SQL to run. The endpoint for Slack buttons exists but is switched off unless `SLACK_SIGNING_SECRET` is set, and no message has a button.

---

## 7. Troubleshooting & Common Errors

### Error: `ECONNREFUSED localhost:5432` or `localhost:6379`
- **Cause**: TimescaleDB or Redis Docker containers are not running.
- **Fix**: Run `docker compose up -d` and check status with `docker compose ps`.

### Error: `Missing required environment variable: DATABASE_URL`
- **Cause**: Sub-packages cannot find the `.env` file.
- **Fix**: Copy root `.env` to both `apps/collector/.env` and `packages/db/.env`:
  ```bash
  cp .env apps/collector/.env
  cp .env packages/db/.env
  ```

### Error: `relation "pg_stat_statements" does not exist`
- **Cause**: The extension has not been enabled on the monitored database.
- **Fix**: Connect as superuser and run `CREATE EXTENSION IF NOT EXISTS pg_stat_statements;`. If an error occurs, ensure `pg_stat_statements` is added to `shared_preload_libraries` in `postgresql.conf` and the database server is restarted.

### No plan is saved for a query
- **Cause**: `EXPLAIN` failed. The page shows PostgreSQL's reason, such as a missing permission, a temporary table, or query text that was cut off.
- **Fix**: Verify that the monitoring user may read the tables (`GRANT SELECT`). The SQL is on the page **Add database**, under "Show query plans".

### How do I reset development data or recreate hypertables?
```bash
# Stop containers and wipe volumes
docker compose down -v

# Start fresh containers
docker compose up -d

# Run migrations and seed
pnpm db:migrate
pnpm db:seed
```
