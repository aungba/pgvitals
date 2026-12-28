# PG Vitals — Detailed Technical Specification & Codebase Walkthrough

> **Version:** 0.10.0 | **Last Updated:** 2026-12-26 (synced to commit `5683a7c`, plus the Slack and Stripe fixes of 2026-12-26)  
> **Status:** Phases 1–12 are built, plus Clerk auth, Stripe billing with a 14-day trial, the GUC Configuration Advisor, the AI Query Optimizer and the public site. The cost estimator was removed. Some features have code but do not work end to end; see [§12](#12-current-state-vs-product-spec) and [§13](#13-known-gaps--technical-debt). Tests: 195 unit tests in 21 files, 33 integration tests against a real Postgres, 10 Playwright tests with a mocked API, and 12 full-stack Playwright tests.

---

## Table of Contents

1. [Product Summary](#1-product-summary)
2. [Architecture Overview](#2-architecture-overview)
3. [Monorepo Structure](#3-monorepo-structure)
4. [Technology Stack](#4-technology-stack)
5. [Database Schema (packages/db)](#5-database-schema-packagesdb)
6. [Collector Service (apps/collector)](#6-collector-service-appscollector)
7. [Web Dashboard (apps/web)](#7-web-dashboard-appsweb)
8. [API Reference](#8-api-reference)
9. [Data Flow Walkthrough](#9-data-flow-walkthrough)
10. [Design System](#10-design-system)
11. [Infrastructure & DevOps](#11-infrastructure--devops)
12. [Current State vs. Product Spec](#12-current-state-vs-product-spec)
13. [Known Gaps & Technical Debt](#13-known-gaps--technical-debt)

---

## 1. Product Summary

**PG Vitals** is a PostgreSQL monitoring tool that goes beyond surfacing metrics — it traces database-level problems back to the application service/code path that caused them and provides plain-English root-cause hints with actionable fixes.

### Target Users
- Backend engineers, DevOps/SRE, and engineering managers
- Small-to-mid teams (5–50 engineers) running PostgreSQL in production without a dedicated DBA

### Core Differentiator
Unlike pganalyze, pgHero, or Datadog, PG Vitals correlates **database-level symptoms** (idle connections, slow queries, lock waits) with **application-level context** (`application_name`, endpoint, connection pool config) and produces **plain-English root cause + fix** — not just a chart.

### Scope
- PostgreSQL only (not multi-engine)
- Not a general APM, BI tool, or managed hosting product
- Monitors databases the customer already hosts elsewhere

---

## 2. Architecture Overview

```
┌───────────────────────────┐
│  Customer PostgreSQL DB    │  (read-only role: monitor_readonly)
│  (external, customer-owned)│
└────────────┬──────────────┘
             │ Scheduled polling via BullMQ:
             │   • 10s  — connections/sessions
             │   • 5min — query stats, index advisor, vacuum health
             ▼
┌────────────────────────────┐
│  Collector Service          │  Fastify API + BullMQ Workers
│  (apps/collector)           │  Port 3001
│  ├─ Connection Collector    │  → pg_stat_activity + pg_locks
│  ├─ Rules Engine            │  → heuristic root-cause hints
│  ├─ Alerting Engine         │  → dedup, cooldown, Slack + Email + PagerDuty + Teams + Webhook notify
│  ├─ Query Stats Collector   │  → pg_stat_statements
│  ├─ Index Advisor           │  → unused/missing index detection
│  ├─ Vacuum Health Collector │  → pg_stat_user_tables, pg_stat_database
│  ├─ Replication Collector   │  → pg_stat_replication, LSN diff
│  ├─ Log Insights Collector  │  → pg_stat_database errors, deadlocks
│  ├─ Plan Regression Collector│  → EXPLAIN capture + plan shape diffing
│  ├─ PgBouncer Collector     │  → SHOW POOLS metrics + pool exhaustion
│  ├─ Schema Diff Collector   │  → information_schema DDL change detection
│  ├─ Replication Slot Sentinel│  → pg_replication_slots WAL retention
│  ├─ GUC Advisor (on demand) │  → pg_settings vs. PGTune targets
│  ├─ AI Optimizer (on demand)│  → Gemini / OpenAI / offline heuristics
│  └─ Data Retention          │  → tier-based purge (Free=1d, Pro and trial=30d, Team=90d)
└────────────┬──────────────┘
             │ Writes via Drizzle ORM
             ▼
┌────────────────────────────┐     ┌─────────────────────┐
│  TimescaleDB (PG16)         │     │  Redis 7             │
│  Application database       │     │  BullMQ job queue     │
│  (packages/db)              │     │  Port 6379            │
│  Port 5432                  │     └─────────────────────┘
└────────────┬──────────────┘
             │ API calls (fetch)
             ▼
┌────────────────────────────┐
│  Web Dashboard (Next.js 15) │
│  (apps/web)                 │
│  Port 3000                  │
│  ├─ Dashboard (home)        │
│  ├─ Database Detail + Sessions│
│  ├─ Alerts Management       │
│  ├─ Query Performance       │
│  ├─ Index Advisor           │
│  ├─ Vacuum & DB Health      │
│  ├─ Log Insights / Hints    │
│  ├─ Plans / Schema / Pooler │
│  ├─ Config (GUC Advisor)    │
│  ├─ Public site & docs      │
│  ├─ Team Settings           │
│  └─ Billing Settings        │
└────────────────────────────┘
```

### Communication Pattern

| From | To | Protocol |
|------|-----|----------|
| Collector → Customer DB | `postgres.js` via `TargetDbClientPool` (max 2 connections per DB, 3 min idle eviction) | Monitoring SQL, plus `pg_terminate_backend` on request |
| Collector → TimescaleDB | `drizzle-orm` over `postgres.js` (persistent pool) | SQL |
| Collector → Redis | `ioredis` | BullMQ protocol |
| Web → Collector | `fetch()` over HTTP with Clerk JWT | REST JSON + SSE |
| Collector → Clerk | `@clerk/backend` | JWT verification |
| Collector ↔ Stripe | `stripe` SDK / webhook | Checkout, portal, subscription events |
| Collector → Gemini / OpenAI | `fetch()` (only if an API key is set) | HTTPS JSON; sends query text and plan |
| Collector → Slack | `fetch()` | Webhook POST |
| Collector → Email (SMTP) | `nodemailer` | SMTP/TLS |
| Collector → PagerDuty | `fetch()` | Events API v2 POST |
| Collector → Teams | `fetch()` | Adaptive Cards webhook POST |
| Collector → Generic Webhook | `fetch()` | JSON POST + HMAC-SHA256 signature |

---

## 3. Monorepo Structure

```
pgvitals/
├── apps/
│   ├── collector/          # Fastify backend + BullMQ workers
│   │   ├── src/
│   │   │   ├── index.ts              # Entry point — Fastify server + scheduler startup
│   │   │   ├── config.ts             # Environment variable loader
│   │   │   ├── routes/
│   │   │   │   ├── index.ts          # Route registrar
│   │   │   │   ├── databases.ts      # CRUD for monitored databases
│   │   │   │   ├── monitoring.ts     # Overview, sessions, snapshots, hints
│   │   │   │   ├── alerts.ts         # Alert CRUD, rules CRUD, test notifications
│   │   │   │   ├── queries.ts        # Query stats, EXPLAIN capture
│   │   │   │   ├── indexes.ts        # Index recommendations, dismiss/restore
│   │   │   │   ├── health.ts         # Vacuum stats, DB health snapshots
│   │   │   │   ├── replication.ts    # Replication lag monitor
│   │   │   │   ├── log-insights.ts   # Log insight events + error stats
│   │   │   │   ├── org.ts            # Organization & team member management
│   │   │   │   ├── billing.ts        # Billing/subscription routes
│   │   │   │   ├── schema-events.ts  # Schema change event history
│   │   │   │   ├── pooler.ts         # PgBouncer pool metrics & history
│   │   │   │   ├── guc-advisor.ts    # PostgreSQL configuration advice
│   │   │   │   └── remediation.ts    # Session termination + Slack interactions
│   │   │   ├── collector/
│   │   │   │   ├── scheduler.ts      # BullMQ queue/worker lifecycle
│   │   │   │   ├── connection-collector.ts  # pg_stat_activity + pg_locks polling
│   │   │   │   ├── rules-engine.ts   # 8 heuristic rules → root-cause hints
│   │   │   │   ├── query-stats-collector.ts # pg_stat_statements polling
│   │   │   │   ├── query-counters.ts  # Difference between two pg_stat_statements readings
│   │   │   │   ├── query-windows.ts   # What queries did in a period, and what changed
│   │   │   │   ├── explain-capture.ts      # On-demand EXPLAIN plan capture
│   │   │   │   ├── index-advisor.ts  # Unused/missing index detection
│   │   │   │   ├── vacuum-health-collector.ts # Table bloat + DB health metrics
│   │   │   │   ├── query-suggestions.ts     # What to change about the heaviest queries
│   │   │   │   ├── suggestion-rules.ts      # Their rules, and the numbers they need
│   │   │   │   ├── replication-collector.ts  # pg_stat_replication polling
│   │   │   │   ├── log-insights-collector.ts # Error/deadlock/conflict tracking
│   │   │   │   ├── plan-regression-collector.ts # EXPLAIN plan shape tracking
│   │   │   │   ├── pooler-collector.ts       # PgBouncer SHOW POOLS metrics
│   │   │   │   ├── schema-diff-collector.ts  # DDL change detection via diffing
│   │   │   │   ├── hypopg-simulator.ts       # HypoPG hypothetical index simulation
│   │   │   │   ├── rollup-collector.ts       # 5m/1h/1d rollups (not scheduled, see §13)
│   │   │   │   ├── replication-slot-collector.ts # Slot WAL retention sentinel
│   │   │   │   ├── sql-advisor.ts            # SQL-aware index DDL generation
│   │   │   │   ├── ai-query-optimizer.ts     # Gemini/OpenAI/heuristic query rewriter
│   │   │   │   ├── guc-advisor.ts            # PGTune-style settings engine
│   │   │   │   ├── percentile-calculator.ts  # Log-normal P50/P95/P99 estimation
│   │   │   │   └── retention.ts      # Tier-based data purge
│   │   │   ├── alerting/
│   │   │   │   ├── default-rules.ts  # Default thresholds, recommended rules, shared channels
│   │   │   │   ├── engine.ts         # Alert evaluation, dedup, grouping, fire/resolve
│   │   │   │   ├── fingerprint.ts    # Alert deduplication fingerprints
│   │   │   │   ├── notifier.ts       # Slack webhook sender
│   │   │   │   ├── email-notifier.ts # Email SMTP sender (Nodemailer)
│   │   │   │   ├── message.ts        # What every channel says about an alert
│   │   │   │   └── webhook-notifier.ts # PagerDuty, Teams, generic webhook senders
│   │   │   ├── incidents/            # Groups problems, measures what changed, judges causes (§6.6b)
│   │   │   ├── middleware/
│   │   │   │   ├── auth.ts           # Clerk JWT verification + dev fallback
│   │   │   │   └── plan-limits.ts    # Plan-based feature gating
│   │   │   └── lib/
│   │   │       ├── encryption.ts     # AES-256-GCM encrypt/decrypt + KeyProvider
│   │   │       ├── redis.ts          # Redis connection shared by BullMQ and the collectors
│   │   │       ├── safe-query.ts     # Read-only SQL execution + timer leak prevention
│   │   │       ├── client-pool.ts    # Managed target DB connection pool (LRU + idle eviction)
│   │   │       ├── session-broadcaster.ts # Pub/sub event broadcaster for multi-client SSE live streaming
│   │   │       ├── redact-query.ts   # Query text literal & comment redaction (PII)
│   │   │       ├── explain-executor.ts # EXPLAIN with parameter handling
│   │   │       └── slack-blocks.ts   # Terminate-button Slack payload (unused, see §13)
│   │   ├── tests-integration/        # Vitest tests on a real Postgres (199 tests, 18 files)
│   │   ├── tests/                    # Vitest unit tests (286 tests, 24 files)
│   │   │   ├── encryption.test.ts
│   │   │   ├── redact-query.test.ts
│   │   │   ├── fingerprint.test.ts
│   │   │   ├── safe-query.test.ts
│   │   │   ├── client-pool.test.ts
│   │   │   ├── session-broadcaster.test.ts
│   │   │   ├── rollup-collector.test.ts
│   │   │   └── ...
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   └── web/                # Next.js 15 dashboard
│       ├── src/app/
│       │   ├── layout.tsx            # Root layout, fonts and theme
│       │   ├── page.tsx              # All databases, or the landing page
│       │   ├── styles/tokens.css     # Colors and fonts
│       │   ├── globals.css           # Base styles, and those of Billing and Pricing
│       │   ├── fonts/                # Geist, Geist Mono
│       │   ├── design/               # Preview of the shared components (404 in production)
│       │   ├── lib/
│       │   │   ├── api.ts            # Type-safe API client (all endpoints)
│       │   │   ├── navigation.ts     # The menu of a database
│       │   │   ├── timeView.ts       # Range and moment of the time bar
│       │   │   ├── problems.ts       # Puts problems into words: what, where, why, fix
│       │   │   ├── sessions.ts       # Session states, blocking trees, groups
│       │   │   ├── queries.ts        # Filters, order and texts of the Queries page
│       │   │   ├── plans.ts, hints.ts, indexAdvice.ts, config.ts  # Rules and texts of these pages
│       │   │   ├── fleet.ts, connectionHistory.ts, timeMarks.ts, format.ts
│       │   ├── components/
│       │   │   ├── shell/               # Sidebar, database switcher, account menu
│       │   │   ├── ui/                  # Shared components
│       │   │   ├── Fleet.tsx            # All databases
│       │   │   ├── now/                 # The state of one database at a moment
│       │   │   ├── queries/             # The Queries page
│       │   │   ├── alerts/, events/, schema/, health/, pooler/        # One folder per page
│       │   │   ├── plans/, hints/, indexes/, config/, ai/
│       │   │   ├── connect/, team/      # Add database and Team
│       │   │   ├── public/              # The public pages and their frame
│       │   │   └── ...                  # Full list in §7.3
│       │   └── databases/
│       │       ├── new/page.tsx         # Prepare access, test and add a database
│       │       └── [id]/
│       │           ├── page.tsx         # Now: the state of the database
│       │           ├── alerts/page.tsx  # Alert rules + history
│       │           ├── queries/page.tsx # Query performance + EXPLAIN
│       │           ├── indexes/page.tsx # Index recommendations + HypoPG simulation
│       │           ├── health/page.tsx  # Vacuum & DB health
│       │           ├── logs/page.tsx    # Log insights — errors, deadlocks
│       │           ├── hints/page.tsx   # Root-cause hint history
│       │           ├── config/page.tsx  # GUC configuration advisor
│       │           ├── plans/page.tsx   # Plan regression detection timeline
│       │           ├── pooler/page.tsx  # PgBouncer pool stats dashboard
│       │           └── schema/page.tsx  # Schema change event log
│       │   ├── onboarding/
│       │   │   └── page.tsx            # Redirects to /databases/new
│       │   ├── landing, pricing, quickstart, faq, docs/        # Public site
│       │   ├── security, privacy, terms/                       # Public site
│       │   ├── sign-in, sign-up/       # Clerk auth pages
│       │   └── settings/
│       │       ├── billing/page.tsx     # Billing management
│       │       └── team/page.tsx        # Organization & team settings
│       ├── src/middleware.ts           # Clerk route protection
│       ├── tests/                      # Vitest unit tests (247 tests, 13 files)
│       ├── e2e/                        # Playwright tests, mocked API (124 tests, 12 files)
│       ├── e2e-fullstack/              # Playwright tests, real stack (30 tests, 10 files)
│       ├── package.json
│       ├── next.config.ts
│       └── tsconfig.json
│
├── packages/
│   └── db/                 # Shared Drizzle ORM schema + migrations
│       ├── src/
│       │   ├── index.ts              # DB connection + re-exports
│       │   ├── migrate.ts            # Migration runner + hypertable setup
│       │   ├── seed.ts               # Dev seed data
│       │   └── schema/
│       │       ├── index.ts           # Barrel re-export
│       │       ├── organizations.ts   # orgs, users, monitored_databases
│       │       ├── monitoring.ts      # snapshots, sessions_snapshot, root_cause_hints
│       │       ├── alerting.ts        # alerts, alert_rules
│       │       ├── incidents.ts       # incidents, incident_notes
│       │       ├── query-performance.ts # query_stats, explain_captures
│       │       ├── index-advisor.ts   # index_recommendations
│       │       ├── vacuum-health.ts   # table_bloat_stats, db_health_snapshots, table_size_history
│       │       ├── replication.ts     # replication_snapshots, replication_slot_snapshots
│       │       ├── log-insights.ts    # log_insights, db_error_stats
│       │       ├── schema-events.ts   # schema_events, schema_snapshots
│       │       ├── query-plans.ts     # query_plan_snapshots
│       │       ├── pooler.ts          # pooler_snapshots
│       │       └── rollups.ts         # metric_rollups (5m, 1h, 1d pre-aggregated metrics)
│       ├── drizzle/                   # SQL migrations (23 files, 22 journaled)
│       ├── drizzle.config.ts
│       ├── package.json
│       └── tsconfig.json
│
├── specs/                  # Product specifications
│   ├── DETAILED_SPEC_AND_WALKTHROUGH.md   # This file: the as-built spec
│   ├── UAT_TEST_PLAN.md
│   ├── postgres-monitoring-product-spec*.md # Original plans v1–v5 (historical)
│   ├── dark_mode.txt
│   └── light_mode.txt
│
├── docs/                   # User, API, architecture and auth docs
├── Jenkinsfile             # Build, test, deploy, verify pipeline
├── ecosystem.config.cjs    # PM2 process config
├── docker-compose.yml      # Local dev: TimescaleDB + Redis
├── vitest.config.ts        # Vitest test configuration
├── package.json            # Workspace root scripts
├── pnpm-workspace.yaml     # pnpm workspace config
├── tsconfig.base.json      # Shared TypeScript config
├── .env.example
├── how_to_run.md
└── deployment_guide.md
```

### Workspace Packages

| Package | Name | Purpose |
|---------|------|---------|
| `apps/collector` | `@pgvitals/collector` | Backend API + data collection workers |
| `apps/web` | `@pgvitals/web` | Next.js web dashboard |
| `packages/db` | `@pgvitals/db` | Shared database schema, migrations, seed |

---

## 4. Technology Stack

| Layer | Technology | Version | Purpose |
|-------|-----------|---------|---------|
| **Runtime** | Node.js | ≥ 20 | Server runtime |
| **Package Manager** | pnpm | ≥ 9 | Monorepo workspace management |
| **Language** | TypeScript | 5.7+ | Strict mode, ESNext modules, bundler resolution |
| **Backend Framework** | Fastify | 5.3 | HTTP server + route plugins |
| **ORM** | Drizzle ORM | 0.44 | Type-safe SQL for TimescaleDB |
| **DB Driver** | postgres.js | 3.4 | PostgreSQL wire protocol (both app DB + customer DB) |
| **Job Queue** | BullMQ | 5.34 | Repeatable job scheduling |
| **Cache/Queue** | Redis | 7 (Alpine) | BullMQ backing store |
| **Time-series DB** | TimescaleDB | latest-pg16 | Application data storage (hypertables) |
| **Frontend** | Next.js | 15 | React framework + App Router |
| **Styling** | Vanilla CSS | — | Custom design system with CSS variables |
| **Charts** | Recharts | 2.x | Area charts, reference lines, tooltips + custom SVG gauges |
| **Testing** | Vitest | 4.1 | Unit tests (533 tests in 37 files) |
| **E2E Testing** | Playwright | 1.62 | 124 tests with a mocked API, 30 against a real collector, Postgres and Redis |
| **Auth** | Clerk | `@clerk/nextjs` 7, `@clerk/backend` 3 | Sign-in, JWT verification |
| **Billing** | Stripe | 22 | Checkout, portal, webhooks |
| **Server State** | TanStack React Query | 5 | Client data fetching and cache |
| **API Docs** | `@fastify/swagger` + UI | 9 / 6 | OpenAPI + Swagger UI |
| **Logging** | Pino | 9.6 | Structured JSON logging |
| **Encryption** | Node crypto | built-in | AES-256-GCM for connection strings |

---

## 5. Database Schema (packages/db)

### 5.1 Entity Relationship Diagram

```mermaid
erDiagram
    organizations ||--o{ users : has
    organizations ||--o{ monitored_databases : owns
    monitored_databases ||--o{ snapshots : generates
    monitored_databases ||--o{ sessions_snapshot : captures
    monitored_databases ||--o{ root_cause_hints : triggers
    monitored_databases ||--o{ alerts : fires
    monitored_databases ||--o{ alert_rules : configures
    monitored_databases ||--o{ query_stats : tracks
    monitored_databases ||--o{ explain_captures : stores
    monitored_databases ||--o{ index_recommendations : detects
    monitored_databases ||--o{ table_bloat_stats : measures
    monitored_databases ||--o{ db_health_snapshots : monitors
    monitored_databases ||--o{ table_size_history : tracks
    monitored_databases ||--o{ replication_snapshots : monitors
    monitored_databases ||--o{ log_insights : captures
    monitored_databases ||--o{ db_error_stats : tracks
    monitored_databases ||--o{ schema_events : detects
    monitored_databases ||--o{ schema_snapshots : stores
    monitored_databases ||--o{ query_plan_snapshots : tracks
    monitored_databases ||--o{ pooler_snapshots : monitors
    monitored_databases ||--o{ query_suggestions : suggests
    monitored_databases ||--o{ replication_slot_snapshots : monitors
    monitored_databases ||--o{ autovacuum_starvation_events : records
    monitored_databases ||--o{ metric_rollups : aggregates
```

### 5.2 Tables — Detailed Schema

#### Core Tables

| Table | Type | PK Strategy | Partitioned |
|-------|------|-------------|-------------|
| `organizations` | Regular | UUID | No |
| `users` | Regular | UUID | No |
| `monitored_databases` | Regular | UUID | No |

#### Time-Series Tables (TimescaleDB Hypertables)

| Table | Partition Column | Purpose |
|-------|-----------------|---------|
| `snapshots` | `timestamp` | Aggregate connection metrics per poll |
| `sessions_snapshot` | `timestamp` | Per-session detail at each snapshot |
| `query_stats` | `captured_at` | Per-query metrics from pg_stat_statements |
| `table_bloat_stats` | `captured_at` | Table-level vacuum/bloat metrics |
| `table_size_history` | `captured_at` | Daily table size samples for growth forecast |
| `replication_snapshots` | `captured_at` | Per-replica lag metrics from pg_stat_replication |
| `log_insights` | `captured_at` | Parsed error/warning events (deadlocks, conflicts, etc.) |
| `db_error_stats` | `captured_at` | Aggregate error counters from pg_stat_database |
| `query_plan_snapshots` | `captured_at` | EXPLAIN plan shapes for regression detection |
| `pooler_snapshots` | `captured_at` | PgBouncer pool metrics (cl_active, cl_waiting, etc.) |
| `replication_slot_snapshots` | `captured_at` | Per-slot retained WAL bytes, activity and status |

> [!NOTE]
> Hypertables use composite primary keys `(id, partition_column)` because TimescaleDB requires the partitioning column in any unique index.

#### Regular Tables

| Table | Purpose |
|-------|---------|
| `root_cause_hints` | Heuristic-generated root-cause diagnostics |
| `alerts` | Fired alert instances (with resolve tracking) |
| `incidents` | Problems that belong together, with their worst measurements, likely cause and activity |
| `incident_notes` | What the team wrote about an incident |
| `alert_rules` | Per-database alert configuration (thresholds, channels) |
| `explain_captures` | On-demand EXPLAIN plan captures with warnings |
| `index_recommendations` | Unused/missing index suggestions |
| `db_health_snapshots` | Cluster-wide health metrics (cache hit, checkpoints, etc.) |
| `query_suggestions` | What to change about the heaviest queries (§6.8c) |
| `schema_events` | DDL change events detected via schema diffing |
| `schema_snapshots` | Periodic schema state snapshots for diffing |
| `autovacuum_starvation_events` | Starved tables and worker saturation at detection time |
| `metric_rollups` | 5m/1h/1d aggregates. Defined in Drizzle only: **no migration creates it** (§13) |

### 5.3 Enums

| Enum | Values |
|------|--------|
| `plan_tier` | `free`, `pro`, `team` |
| `user_role` | `owner`, `admin`, `member` |
| `environment` | `production`, `staging`, `development` |
| `alert_type` | `idle_in_transaction`, `connection_hog`, `blocking_chain`, `connection_exhaustion`, `connection_spike`, `replication_lag`, `monitoring_failure`, `pool_exhaustion`, `wal_retention_risk`, `replication_slot_stalled`, `invalid_indexes`, `lock_queue_storm`, `checkpoint_sync_stall`, `cpu_pressure`, `plan_regression` |
| `alert_severity` | `warning`, `critical` |
| `recommendation_type` | `unused`, `missing`, `invalid`, `redundant`, `bloat` |
| `log_severity` | `error`, `warning`, `info` |

### 5.4 Key Schema Details

**`organizations`** — Tenant, plan and billing state:
- `plan_tier`, `clerk_org_id`, `stripe_customer_id`, `stripe_subscription_id`
- `trial_started_at`, `trial_ends_at`, `has_used_trial` — 14-day trial, set when the org is created at first login

**`monitored_databases`** — Central entity linking all monitoring data:
- `connection_string_encrypted` — AES-256-GCM encrypted (format: `iv:authTag:ciphertext`)
- `pgbouncer_connection_string_encrypted` — Optional AES-256-GCM encrypted PgBouncer admin connection, set on the Pooler page. Never sent to a browser
- `check_status` — For the checks `replication`, `slots` and `pooler`: `at`, when it last worked (its rows have the same `captured_at`), and `error`, why the latest one failed. Tells "found none" and "couldn't check" apart (`lib/check-status.ts`)
- `cpu_cores` — CPU cores of the server, entered by the user. The CPU pressure check is off while it is null
- `is_active` — Controls whether the scheduler polls this database (stored as varchar `"true"/"false"`)
- All child tables cascade on delete

**`snapshots`** — Stores aggregated connection metrics:
- `connection_count`, `active_count`, `idle_count`, `idle_in_txn_count`, `idle_in_txn_aborted_count`
- `max_connections` — the server's limit
- `server_connection_count` — connections to every database on the server, which is what the limit applies to. Null on snapshots from before migration `0018`, where `connection_count` is used instead
- `on_cpu_count` — active sessions on the server without a wait event
- `raw_payload` — Blocking pairs only; sessions live in `sessions_snapshot`

**`sessions_snapshot`** — Per-session detail:
- `blocking_pid` — nullable FK-like reference to the blocking session
- No FK to `snapshots` (TimescaleDB doesn't support FK to hypertables)
- `query_text` — truncated to 500 chars

**`query_stats`** — Per-query fingerprint metrics:
- `pct_of_total_time` — precomputed percentage of total database time
- Per check: the top 100 by all-time total, plus the top 100 by time since the previous check
- Most columns are running totals since PostgreSQL's statistics were last reset
- `period_started_at`, `period_calls`, `period_time_ms`, `period_rows`, `period_blks_hit`, `period_blks_read`, `period_temp_blks_written` — what happened since the previous check. NULL when that isn't known, and in rows from before migration `0019`
- `stddev_exec_time`, `p95_exec_time`, `p99_exec_time`, `variance_ratio` — tail latency estimates
- `blk_read_time`, `blk_write_time`, `io_time_percentage` — I/O timing (needs `track_io_timing`)

### 5.5 Migrations

23 SQL files in `drizzle/`, 22 of them in the Drizzle journal:

| Migration | Content |
|-----------|---------|
| `0000_ordinary_the_executioner.sql` | Initial schema: orgs, users, monitored_databases, snapshots, sessions_snapshot, root_cause_hints |
| `0001_lovely_big_bertha.sql` | Alerting: alerts, alert_rules, enums |
| `0002_add_connection_spike_enum.sql` | Not journaled, never runs. `0002_bitter_robbie_robertson` adds `connection_spike` instead |
| `0002_bitter_robbie_robertson.sql` | Query performance: query_stats, explain_captures |
| `0003_late_meltdown.sql` | Index advisor: index_recommendations |
| `0004_loving_lester.sql` | Vacuum health: table_bloat_stats, db_health_snapshots |
| `0005_add_clerk_stripe_columns.sql` | Clerk and Stripe IDs on organizations and users |
| `0005_query_suggestions.sql` | Query suggestions table, `temp_blks_written` |
| `0006_cache_and_growth.sql` | Per-table cache hit ratios, table size history |
| `0007_xid_wraparound.sql` | TX ID wraparound fields in db_health_snapshots |
| `0008_replication_snapshots.sql` | Replication lag monitoring snapshots |
| `0009_log_insights.sql` | Log insights + error stats tables |
| `0010_spec_sync_gaps.sql` | Replication lag + monitoring failure alert types, bloat estimation columns |
| `0011_phase_8_10_features.sql` | Schema events, query plan snapshots, pooler snapshots, PgBouncer connection field, pool exhaustion alert type |
| `0012_alert_feedback.sql` | Alert `feedback` (varchar with CHECK) and `feedback_at` |
| `0013_spec_5_features.sql` | Tail latency and I/O columns, autovacuum starvation events |
| `0014_dba_features_phase1.sql` | Replication slot snapshots, slot/index alert types, new index recommendation types |
| `0015_dba_features_phase2_4.sql` | Lock storm and checkpoint alert types, HOT update, checkpoint, WAL and archiver columns |
| `0016_add_trial_columns.sql` | Trial columns on organizations |
| `0017_table_size_history_indexes.sql` | Table size history indexes |
| `0018_server_connections_cpu_pressure.sql` | Server-wide connection and on-CPU counts, CPU cores, `cpu_pressure` and `plan_regression` alert types |
| `0019_query_periods.sql` | Per-check query columns. `calls` becomes `bigint`, which rewrites `query_stats` and locks it meanwhile (about 1 s for 860,000 rows in a test) |
| `0020_pooler_and_checks.sql` | Pool user and longest wait in `pooler_snapshots`, `check_status` in `monitored_databases` |
| `0021_hint_indexes.sql` | Two indexes on `root_cause_hints`: by database and time, and by snapshot |
| `0022_incidents.sql` | `incidents`, `incident_notes`, and `alerts.incident_id`. Only adds |
| `0023_changes_since_analyze.sql` | `table_bloat_stats.n_mod_since_analyze`: rows changed since the last `ANALYZE`. Only adds |
| `0024_shares_and_last_seen.sql` | `alerts.last_seen_at`, `db_error_stats.commits_count`, `log_insights.share`. Only adds |

The `migrate.ts` script runs Drizzle migrations **then** creates six TimescaleDB hypertables idempotently via raw SQL. The other five are created inside migrations `0008`, `0009` and `0011`.

---

## 6. Collector Service (apps/collector)

### 6.1 Entry Point & Server

**File:** `src/index.ts`

Startup sequence:
1. Load environment via `dotenv/config`
2. Create Fastify instance with Pino structured logging
3. Register CORS (all origins outside production, `ALLOWED_ORIGINS` in production)
4. Register OpenAPI and Swagger UI at `/documentation`
5. Register all route plugins
6. Add `/health` endpoint
7. Start BullMQ scheduler (`startScheduler()`)
8. Start HTTP server on `COLLECTOR_PORT` (default 3001)

Graceful shutdown (`SIGINT`/`SIGTERM`): stops scheduler → closes Fastify → exits.

### 6.2 Configuration

**File:** `src/config.ts`

| Config Key | Env Var | Default | Required |
|-----------|---------|---------|----------|
| `databaseUrl` | `DATABASE_URL` | local dev URL | ✅ in production |
| `redisUrl` | `REDIS_URL` | `redis://localhost:6379` | ❌ |
| `collectorPort` | `COLLECTOR_PORT` | `3001` | ❌ |
| `pollingIntervalMs` | `POLLING_INTERVAL_MS` | `10000` (10s) | ❌ |
| `queryStatsIntervalMs` | `QUERY_STATS_INTERVAL_MS` | `300000` (5min) | ❌ |
| `encryptionKey` | `ENCRYPTION_KEY` | none; the collector refuses to start if it is missing, malformed or the old public default | ✅ |
| `dashboardBaseUrl` | `DASHBOARD_BASE_URL` | `http://localhost:3000` | ❌ |
| `allowedOrigins` | `ALLOWED_ORIGINS` (comma-separated) | dashboard URL + localhost | ❌ |
| `clerkSecretKey` | `CLERK_SECRET_KEY` | empty = auth disabled (dev mode) | ✅ in production |
| `clerkPublishableKey` | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | empty | ✅ in production |
| `slackSigningSecret` | `SLACK_SIGNING_SECRET` | empty = Slack endpoint returns 503 | ❌ |
| `stripeSecretKey` | `STRIPE_SECRET_KEY` | empty = billing returns 503 | ❌ |
| `stripeWebhookSecret` | `STRIPE_WEBHOOK_SECRET` | empty | ❌ |
| `stripeProPriceId` / `stripeTeamPriceId` | `STRIPE_PRO_PRICE_ID` / `STRIPE_TEAM_PRICE_ID` | empty | ❌ |

Read directly from the environment, not through `config.ts`: `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-3.6-flash`), `OPENAI_API_KEY`, `OPENAI_MODEL` (default `gpt-6-luna`), `DISK_LIMIT_BYTES` (growth forecast, default 100 GB) and `LOG_LEVEL`. The web app also reads `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_STRIPE_PRO_PRICE_ID` and `NEXT_PUBLIC_STRIPE_TEAM_PRICE_ID`.

### 6.3 Scheduler (BullMQ)

**File:** `src/collector/scheduler.ts`

Two separate BullMQ queues:

| Queue | Job Name Pattern | Interval | Worker Concurrency |
|-------|-----------------|----------|-------------------|
| `pgvitals-collect` | `collect:{dbId}` | 10s | 5 |
| `pgvitals-query-stats` | `query-stats:{dbId}` | 5min | 3 |

**Connection poll job** (10s cycle):
```
collectSnapshot() → evaluateRules() → evaluateAlerts()
```

**Query stats job** (5min cycle):
```
collectQueryStats() → analyzeIndexes() → collectVacuumHealth()
  → analyzeQuerySuggestions() → collectReplicationLag() → collectReplicationSlots()
  → collectLogInsights() → collectSchemaDiff()
  → collectPlanSnapshots() → collectPoolerStats() → refreshCauses()
```

**Daily jobs** (24h cycle):
```
purgeOldData() — tier-based retention (Free=1d, Pro=30d, Team=90d)
```

Each failed connection poll goes to the alerting engine as `monitoring_failure`, which alerts once the failures in a row reach the rule's threshold (3 by default). If the server refused the connection because no slots are left (SQLSTATE `53300`), it also raises `connection_exhaustion` at once. `rollup-collector.ts` is not part of any cycle.

- On startup: clears stale repeatable jobs → schedules for all active databases
- `scheduleDatabase()` / `unscheduleDatabase()` — called when DBs are added/removed via API
- `purgeOldData()` — runs on startup + every 24h via `setInterval`

### 6.4 Connection Collector

**File:** `src/collector/connection-collector.ts`

**Queries executed on customer DB** (read-only):
1. **`pg_stat_activity`** — all sessions for the current database, excluding own PID. Captures: pid, usename, application_name, client_addr, state, state_duration_seconds (computed from `now() - state_change`), query_text (truncated to 500 chars), wait events. Query text is redacted straight away, so storage, SSE, hints and alerts only see masked text.
2. **`pg_locks` + `pg_stat_activity` join** — builds blocker→blocked pairs by matching lock attributes.
3. **`max_connections`** and the database name.
4. **`pg_stat_activity`, all databases** — connections and on-CPU sessions per database and application. Only counts, no query text. Without `pg_read_all_stats`, other users' sessions are counted as connections but not as on-CPU.

**Output pipeline:**
1. Computes aggregates (active/idle/idle-in-txn counts)
2. Builds blocking map (blocked_pid → blocking_pid)
3. Inserts into `snapshots` table (blocking pairs as JSONB)
4. Inserts per-session rows into `sessions_snapshot` in chunks of 250
5. Publishes sessions to `SessionBroadcaster` for SSE clients
6. Returns `CollectionResult` for downstream rules/alerting

### 6.5 Rules Engine

**File:** `src/collector/rules-engine.ts`

8 heuristic rules evaluated per snapshot. Thresholds are the defaults for showing a hint; an enabled alert rule with a lower threshold lowers it for that database.

| # | Rule | Severity | Threshold | What It Detects |
|---|------|----------|-----------|-----------------|
| 1 | `idle_in_transaction_long` | warning | ≥300s | Sessions stuck in `idle in transaction` state |
| 2 | `connection_hog` | warning | ≥70% of max_connections from one app, server-wide | Single application consuming too many connections |
| 3 | `blocking_chain_long` | critical | ≥30s | Lock chains where the blocked session waits ≥30s |
| 4 | `connection_exhaustion` | critical from 80%, else warning | ≥80% of max_connections, server-wide | Approaching connection limit; lists the busiest databases and checks for a pooler |
| 5 | `connection_spike` | warning | ≥50% increase from previous snapshot, and at least 10 and 2% of max_connections more | Sudden jump in connection count |
| 6 | `micro_query_lock_storm` | warning / critical | ≥3 active sessions with the same write/lock statement wait for a lock; critical from 10. Sessions that only run it at once don't count | Concurrent statements contending on hot rows |
| 7 | `lock_queue_storm` | critical | One session blocking ≥2 others (its default alert needs 5) | Root blocker of a lock cascade; flags DDL and suggests a terminate statement |
| 8 | `cpu_pressure` | warning; critical from 200% | On-CPU sessions ≥100% of `cpu_cores`, averaged over 6 snapshots | More queries want CPU than there are cores. An estimate: PostgreSQL does not report CPU usage |

Each rule generates `GeneratedHint` objects that are:
- Inserted into `root_cause_hints` table
- Passed to the alerting engine for notification

`micro_query_lock_storm` is stored as a hint only: it has no alert type, so it never notifies.

### 6.6 Alerting System

#### Default rules (`src/alerting/default-rules.ts`)

`ALERT_DEFAULTS` is the one list of default thresholds. The Alerts page reads it through the API.

| Alert type | On for a new database | Threshold |
|------------|-----------------------|-----------|
| `idle_in_transaction` | Yes | 300 s |
| `connection_hog` | Yes | 70% |
| `blocking_chain` | Yes | 30 s |
| `connection_exhaustion` | Yes | 80% |
| `monitoring_failure` | Yes | 3 failed checks |
| `plan_regression` | Yes | none |
| `replication_lag` | Yes | 30 s |
| `wal_retention_risk` | Yes | 250 MB |
| `lock_queue_storm` | Yes | 5 blocked sessions |
| `replication_slot_stalled` | No: a consumer restart would alert | none |
| `connection_spike` | No: compares only two checks | 50% |
| `cpu_pressure` | No: needs `cpu_cores` | 100% |
| `pool_exhaustion` | No: needs the address of PgBouncer | 1 waiting client |

- Adding a database creates its recommended rules in the same transaction, if the plan includes alerting (trials do). They have no channels, so alerts show only in the dashboard until one is saved.
- Existing databases, and organizations that upgrade from Free, use "Turn on recommended alerts". It adds only the missing types and never changes or re-enables a saved rule.
- Channels are stored on each rule but set for the whole database. A new rule takes the channels the database already uses.

#### Alerting Engine (`src/alerting/engine.ts`)

**Pipeline per collection cycle:**
1. Fetch the database's `alert_rules`; only enabled ones fire
2. Map rule-engine hints to alert types via `hintToAlertType()`
3. Generate deduplication fingerprint via `generateFingerprint()`
4. For each hint:
   - Skip it if its value is below the rule's threshold. Hints without a value have no adjustable threshold: plan regressions, stalled slots, a replica that is not streaming, and a slot whose WAL is `unreserved` or `lost`
   - If no open alert has its fingerprint → insert one. Every alert is stored and shown separately
   - If the open alert was a warning and is now critical → update it
5. Add the problems to incidents (`src/incidents/track.ts`, §6.6b), and send at most one message per incident. It describes the most severe alert, says how many more there are, and names the likely cause if it is found within 5 seconds. It is sent when:
   - the incident gets its first alert
   - or it changes from warning to critical
   - or the rule's cooldown has passed since its last message, and nobody acknowledged it
6. Resolve open alerts that this check raised earlier and no longer detects. Alerts whose rule was turned off are resolved too. A PagerDuty incident closes when ours ends. Those opened before incidents existed (`{alertType}:{dbId}`) still close with their last alert

All of it is in `evaluateHintsForDb()`. Step 6 runs only when the caller names the check that completed, because each check may only resolve its own alerts:

| Check | Interval | Alerts it resolves |
|-------|----------|--------------------|
| `connections` | 10s | Connection, blocking, lock and CPU alerts, and `monitoring_failure` |
| `replication` | 5min | `replication_lag` |
| `slots` | 5min | `wal_retention_risk`, `replication_slot_stalled` |
| `plans` | 5min | Plan regressions |
| `pooler` | 5min | `pool_exhaustion` |

Channels (`alerting/channels.ts`) can be switched off and keep their settings. Alerts are not sent to one that is off, but its open PagerDuty incidents still close. The API never returns a secret (webhook addresses, routing key, SMTP password, signing secret), only the names of those that are set. Messages link to `/incidents?incident=<id>`.

`alertSource()` maps a fingerprint to its check. A check that could not run returns `null` and resolves nothing. `info` hints never become alerts.

#### 6.6b Incidents (`src/incidents/`)

| File | What it does |
|------|--------------|
| `groups.ts` | Which problems share an incident: `sessions` (transactions, locks, connections, CPU, PgBouncer), `plan:{queryid}`, `replica:{name}`, `slot:{name}`, `unreachable` |
| `track.ts` | Opens one when a problem is seen in two checks in a row or raises an alert. Ends it after 5 quiet minutes, or at the next check for 5-minute checks. A failed check ends nothing. The database allows one open incident per group |
| `measure.ts` | Reads the numbers around it: 80 slots from an hour before the start (longer for long ones), the busiest check of each |
| `series.ts` | Finds where a number left its normal range, which comes from the first half of the time before |
| `causes/` | Judges each possible cause: `likely`, `possible`, `ruled_out` or `unknown`, with evidence. A cause must begin before its effect |
| `analyze.ts` | Puts it together: cause, strength, order of changes, rows for the chart, and what can't be seen |

The cause is saved when an incident opens, changes or ends, and after each 5-minute job while it is open. Texts have times as `{{ISO}}`, so that each reader sees their own time zone. SQL that ends sessions checks the service and state again, and isn't offered once the incident is over. Causes that need query data say so on plans without it; incidents about plans are hidden there.

#### Fingerprinting (`src/alerting/fingerprint.ts`)

Generates unique strings per alert type:
| Alert Type | Fingerprint Pattern |
|------------|-------------------|
| idle_in_transaction | `idle_in_txn:{dbId}:{pid}` |
| connection_hog | `conn_hog:{dbId}:{app_name}` |
| blocking_chain | `block_chain:{dbId}:{blocked_pid}:{blocking_pid}` |
| connection_exhaustion | `conn_exhaust:{dbId}` |
| connection_spike | `conn_spike:{dbId}` |
| cpu_pressure | `cpu_pressure:{dbId}` |
| replication_lag | `repl_lag:{dbId}:{replicaName}` |
| monitoring_failure | `monitor_fail:{dbId}` |
| pool_exhaustion | `pool_exhaust:{dbId}:{poolName}:{userName}` |
| plan_regression | `plan_regress:{dbId}:{queryid}` |
| wal_retention_risk | `wal_retention:{dbId}:{slotName}` |
| replication_slot_stalled | `slot_stalled:{dbId}:{slotName}` |
| lock_queue_storm | `lock_storm:{dbId}:{rootPid}` |
| invalid_indexes (never emitted) | `invalid_idx:{dbId}:{indexName}` |
| checkpoint_sync_stall (never emitted) | `checkpoint_sync:{dbId}` |

#### Notifier (`src/alerting/notifier.ts`)

- Slack Incoming Webhook via `fetch()` POST
- Uses Slack Block Kit with color-coded attachments:
  - 🔴 Critical = `#EF4444`
  - 🟡 Warning = `#F59E0B`
- Includes: severity, alert type, database name, environment, root-cause hint, timestamp
- Test notification feature with 🧪 purple attachment

#### Email Notifier (`src/alerting/email-notifier.ts`)

- SMTP email sending via `nodemailer`
- Professional HTML templates with inline CSS:
  - Severity-colored header (🔴 critical = `#EF4444`, 🟡 warning = `#F59E0B`)
  - Root-cause hint section
  - Alert details key/value table
  - Dashboard link button
  - Timestamp footer
- Test email feature with 🧪 brand-colored header (`#6366F1`)
- Supports any SMTP server (Gmail, AWS SES, company SMTP, etc.)

#### Webhook Notifier (`src/alerting/webhook-notifier.ts`)

3 additional notification channels:

**Generic Webhook:**
- Sends JSON POST to any HTTP endpoint
- `alert_count` is the number of alerts the message covers
- `incident` has its `id`, `title`, `started_at`, `reason` (`new`, `worse`, `reminder`) and `likely_cause`, or is null
- Optional HMAC-SHA256 signature via `X-PgVitals-Signature: sha256=<hex>` header
- Retries once on 5xx responses
- User-Agent: `PgVitals-Alert/1.0`

**PagerDuty:**
- Posts to PagerDuty Events API v2 (`events.pagerduty.com/v2/enqueue`)
- Maps alert severity to PagerDuty severity (critical/warning/error/info)
- Sets `routing_key`, `dedup_key` (`incident:{incidentId}`), `source`, `component`
- Sends `trigger` when an alert fires (a reminder updates the same incident) and `resolve` when it clears
- Retries once on 5xx, 429 or a network error

**Microsoft Teams:**
- Posts Adaptive Cards to Teams Incoming Webhook connector
- Color-coded severity header (red for critical, orange for warning)
- Includes: alert type, database name, environment, root-cause hint, timestamp

### 6.7 Query Stats Collector

**File:** `src/collector/query-stats-collector.ts`

1. Checks if `pg_stat_statements` extension is installed
2. Leaves out PG Vitals' own statements: `queryReadOnly` marks them with the comment `/* pgvitals */`. Those counted before this existed stay until the statistics are reset
3. Reads every statement's counters without its text, and subtracts the previous check's counters (`query-counters.ts`). Those are kept in Redis for an hour, so a collector restart loses nothing
   - A counter that is new or went down counts from zero: the statistics were reset or the entry was replaced
   - The first check, and one after a gap of more than 3 intervals, saves no period
4. Reads the text and totals of the top 100 by all-time total and the top 100 by time since the previous check. Works with the I/O columns PostgreSQL 17 renamed
5. Computes `pct_of_total_time` for each query
6. Masks literals in utility statements, which Postgres keeps as written (e.g. `ALTER ROLE ... PASSWORD`)
7. Inserts into `query_stats` table

#### Comparing periods (`src/collector/query-windows.ts`)

Adds up the checks of a period per query, whichever database user ran it, and compares it with another period by calls and time per minute of data:

| Label | Meaning |
|-------|---------|
| `slower` | Average time up 30% or more, with at least 5 calls on both sides |
| `more_calls` | Calls per minute at least doubled, and not slower |
| `new` | Never ran before the period |

A query that wasn't among those saved in the comparison period is compared with all its calls before the period (`comparedWith: "history"`). Without data for the comparison period, nothing is claimed. The detail is one check (5 minutes), and PostgreSQL counts a query when it finishes, so one that is still running doesn't appear.

Used by the Queries page, the regression suggestion (last 24 hours against the same 24 hours a week earlier) and the choice of plans to capture.

### 6.8 EXPLAIN Capture

**File:** `src/collector/explain-capture.ts`

- Triggered on-demand via API (not automatic)
- Uses `EXPLAIN (FORMAT JSON, COSTS)` through `lib/explain-executor.ts`; the app never adds `ANALYZE`
- Rejects utility statements and truncated query text with a clear error
- Handles `$N` parameters with the values the user typed, then with example values that fit the column. The answer has `exampleValues: true` when any value was made up, because the plan can then differ from that of a real call. Text in quotes, such as `'costs $2'`, isn't a parameter
- Saves to `explain_captures` and `query_plan_snapshots`
- Parses plan tree recursively, detecting 4 warning types:

| Warning | Condition |
|---------|-----------|
| `seq_scan_large_table` | Seq Scan with >10,000 estimated rows |
| `nested_loop_high_rows` | Nested Loop producing >10,000 rows |
| `high_cache_miss` | Read blocks > hit blocks (cannot trigger without `BUFFERS`/`ANALYZE`) |
| `sort_disk_spill` | Sort method contains "external" (cannot trigger without `ANALYZE`) |

### 6.8b SQL-Aware Index & Query Advisor

**Files:** `src/collector/sql-advisor.ts`, `apps/web/src/app/lib/sqlAdvisor.ts`

Parses SQL statements from `pg_stat_statements` and query suggestions to draft an index, both server-side (collector) and client-side (web):

1. **Table & Alias Disambiguation**: Extracts all target relations and table aliases across `FROM`, `JOIN`, `UPDATE`, and `INTO` clauses. Uses keyword-guarded negative lookaheads to prevent reserved SQL words (e.g. `JOIN`, `ON`, `WHERE`) from being erroneously consumed as table aliases.
2. **Predicate Assignment & Prefix Stripping**: Parses column identifiers into `{ prefix, columnName }` and assigns predicates strictly to the table they belong to. Completely strips table and alias qualifiers (`tbl.col` -> `col`) from index columns and partial `WHERE` predicates (`tbl.t7 IS NULL` -> `t7 IS NULL`), eliminating cross-table column pollution in multi-table queries.
3. **Projection Extraction**: Extracts selected columns to recommend covering indexes via `INCLUDE (...)` for Index-Only Scans with zero heap fetches, associating projections with their matching source tables.
4. **Clean DDL & Identifier Generation**: Sanitizes index names to strictly alphanumeric characters and underscores (`idx_{table}_{cols}_opt`), preventing unquoted dots (`.`) from breaking PostgreSQL grammar. Generates safe `CREATE INDEX CONCURRENTLY idx_{table}_{cols}_opt ON "{table}" (...) INCLUDE (...) WHERE ...;`.
5. **Multi-Table Support**: Prioritizes tables with active equality/range filters, and exposes `allRecommendations` with per-table DDL suggestions for complex multi-table joins.
6. **No Savings Claims**: The text alone says nothing about the table or its indexes, so this is only a start for a test with HypoPG. The query suggestions (§6.8c) and the Index Advisor (§6.9) check the table first.

### 6.8c Query Suggestions

**Files:** `src/collector/suggestion-rules.ts` (rules), `src/collector/query-suggestions.ts` (data and saving)

Every 5 minutes, from the last 24 hours and never from the totals since the last reset. Needs at least 30 minutes of data. A query must have at least 5 calls and 1% of the database time.

| Type | Condition | Suggests |
| :--- | :--- | :--- |
| `regression` | 30% slower than in the same 24 hours a week earlier | Compare its plans |
| `missing_index` | At least 100 pages per call and 20 for each row returned; not a sum, count or `GROUP BY`; one table with at least 10,000 rows; the columns exist; no index has them all | An index to test. None for joins, `OR` and CTEs |
| `temp_spill` | At least 1 MB of temporary files per call | Sort fewer rows, or `work_mem` for that user |
| `cache_miss` | At least 80 MB from the disk, and more than from the cache | Look at its plan |
| `n_plus_one`, `unbatched_insert`, `unbatched_update`, `unbatched_delete` | At least 20 calls a second, under 15 ms, one row or none, and 3% of the database time | One statement for many rows |

- **Severity:** `warning` for a regression or from 10% of the database time, else `info` (shown as "Tip"). Never `critical`: what harms the database now is an incident.
- **Which show:** one for each query, one for each index, 10 at most, the heaviest query first.
- **Saving:** in place, so ids stay the same. Dismissed ones stay dismissed, and the query's next one shows instead. What is no longer true goes away.
- No text promises how much a change saves. The HypoPG test compares the estimated cost.

### 6.9 Index Advisor

**File:** `src/collector/index-advisor.ts`

Advice of five types. An index is judged by its full definition: method, keys with operator class, collation and order, included columns, condition and uniqueness.

| Type | Reported when | Not reported |
|------|---------------|--------------|
| `missing` | A table of over 1,000 rows was read in full at least 50 times, and either more often than through an index or for 10 million rows in total. The SQL comes from a recorded query that needs it | An index that exists already |
| `unused` | No scans since the statistics were reset | Indexes of constraints, unique, invalid and partition indexes. The advice says since when, and warns if the server has replicas, because their use isn't counted here |
| `redundant` | A duplicate, or the leading part of another index with the same method, condition and options | `(a, c)` beside `(a, b, c)`, a unique index, or one with another condition |
| `invalid` | Left by a failed `CONCURRENTLY` build | An index that is being built |
| `bloat` | Over 30% and over 10 MB of a B-tree is estimated to be empty | |

Each analysis updates rows in place, so ids and dismissals stay. Advice that no longer applies is removed. When the database can't be read, the last advice stays and the page says why. All SQL uses `CONCURRENTLY` and full names.

### 6.10a HypoPG Index Simulator

**File:** `src/collector/hypopg-simulator.ts`

Allows users to simulate hypothetical indexes using the HypoPG extension (opt-in):

1. Checks if HypoPG extension is installed (`pg_extension`)
2. Automatically normalizes DDL by stripping `CONCURRENTLY` (since HypoPG hypothetical indexes are in-memory and reject `CONCURRENTLY`)
3. Parses target table name supporting quoted identifiers (`ON "table"`)
4. Creates a session-scoped hypothetical index via `SELECT hypopg_create_index(ddl)`
5. Runs `EXPLAIN (FORMAT JSON)` on a user-provided test query before and after
6. Compares plan costs and node types (e.g., Seq Scan → Index Scan)
7. Cleans up via `SELECT hypopg_reset()`
8. Returns: `costBefore`, `costAfter`, `costReductionPct`, `planBefore`, `planAfter`
9. Propagates underlying database error diagnostics on simulation failures
10. All operations use a single connection (HypoPG indexes are session-scoped)

Exposed via `POST /api/databases/:id/indexes/simulate` with `{ indexDdl, testQuery }` body.

### 6.10 Vacuum Health Collector

**Files:** `src/collector/vacuum-health-collector.ts`, `autovacuum.ts`, `checkpoints.ts`

Runs every 5 minutes. Each part can fail without stopping the others.

- **Tables** (`table_bloat_stats`): the 100 with the most dead rows and the 100 largest, in every schema except TimescaleDB's own. Dead and live rows, sizes, vacuum and analyze times and counts, scans, HOT updates, cache hits, and estimated empty space. The estimate is the table's size less `live rows × (4 + (24 + average width) rounded up to 8)`, and is empty before the first `ANALYZE`.
- **Sizes** (`table_size_history`): once an hour. Growth per day is measured against the oldest size of the last 7 days, and needs half a day. No forecast of a full disk: PostgreSQL doesn't know the size of its disk.
- **Database** (`db_health_snapshots`): cache hit, size, connections, commits, rollbacks, conflicts, deadlocks, temp files, checkpoints (`pg_stat_checkpointer` from PostgreSQL 17, else `pg_stat_bgwriter`), WAL archiving, WAL per minute (from the position at the last check, in `metrics.last_wal_lsn`), and transaction ID age as a share of the 2^31 at which PostgreSQL stops writing.
- **Autovacuum starvation** (`autovacuum_starvation_events`): tables past their autovacuum limit with over 10,000 dead rows and over 20%.

### 6.11 Data Retention

**File:** `src/collector/retention.ts`

- **Tier-based retention windows:**
  - Free: 1-day retention
  - Pro: 30-day retention
  - Team: 90-day retention
- Runs on startup + every 24h
- Determines tier per monitored database via org → plan lookup
- Uses `getLimits()`, so an active trial keeps 30 days
- If the plans can't be read, nothing is deleted
- An open incident stays, and so does the newest copy of the schema
- Not purged: `metric_rollups`
- Purges from 20 tables, listed in `PURGED`:
  1. `sessions_snapshot` → 2. `snapshots` → 3. `root_cause_hints` → 4. `alerts` (resolved only) → 5. `query_stats` → 6. `explain_captures` → 7. `index_recommendations` (dismissed only) → 8. `table_bloat_stats` → 9. `db_health_snapshots` → 10. `query_suggestions` → 11. `table_size_history` → 12. `replication_snapshots` → 13. `log_insights` → 14. `db_error_stats` → 15. `query_plan_snapshots` → 16. `pooler_snapshots` → 17. `schema_events` → 18. `schema_snapshots` → 19. `replication_slot_snapshots` → 20. `autovacuum_starvation_events`

### 6.12 Replication Lag Collector

**File:** `src/collector/replication-collector.ts`

- Queries `pg_stat_replication` on each monitored database
- Computes byte lag via `pg_wal_lsn_diff(sent_lsn, replay_lsn)`
- Captures: replica name, state (streaming/catchup/startup), write/flush/replay lag intervals, client address
- Inserts into `replication_snapshots`, and records the check in `check_status`, also when there are no replicas
- Emits `replication_lag` hints from the rule's threshold (30 s by default), or whenever a replica is not streaming

### 6.13 Log Insights Collector (Server Events)

**Files:** `src/collector/log-insights-collector.ts`, `event-counts.ts`, `checkpoints.ts`

Every 5 minutes, reads counters and sessions of the monitored database. It does not read log files.

| Source | What it detects |
|--------|----------------|
| `pg_stat_database` | Deadlocks, replication conflicts, rollbacks, temp files |
| `pg_stat_checkpointer` (PostgreSQL 17) or `pg_stat_bgwriter` | Checkpoints that started early |
| `pg_stat_activity` | Failed transactions left open, sessions waiting for locks |

- `db_error_stats` keeps the counters as PostgreSQL reports them, one row per check. `event-counts.ts` turns them into counts of a period: a counter that went down was reset and counts from zero, and the first check only sets the start.
- `log_insights` gets a row for each thing noticed since the check before. The page joins checks in a row into one event (`lib/events.ts`).
- **Rollbacks** (`src/lib/rollbacks.ts`) are judged by their share of all transactions: a warning from 10% and 50 rollbacks per check, an error when the share is also three times the median of the last 24 hours (from `db_health_snapshots`, at least 12 checks). `GET /overview` returns a high share of the hour before a moment as `rollbacks`; Now shows it as "Worth a look". It is no problem, alert or incident. Rows from before `share` existed show as warnings.

### 6.14 Multi-Factor Plan Regression Engine

**File:** `src/collector/plan-regression-collector.ts`

Detects structural execution plan changes, cost spikes, and degraded access paths:

1. **Snapshots**: Every 5 minutes, captures `EXPLAIN (FORMAT JSON)` for the top 20 queries by total time, up to 20 that were at least 30% slower in the last 15 minutes than in the hour before, up to 20 whose latest plan scans a large table, and any with an open regression alert.
2. **Multi-Factor Regression Scoring (`analyzePlanRegression`)**:
   - **Cost Surge**: Flags planner cost spikes $\ge 30\%$ as `warning` and $\ge 100\%$ as `critical`.
   - **Index Degradation**: Flags transitions from `Index Scan` / `Index Only Scan` to `Seq Scan`, surfacing the unindexed table name and row estimate.
   - **Join Degradation**: Flags transitions from `Hash Join` or `Merge Join` to `Nested Loop` with high row counts.
   - **Same plan**: Compares the steps with their tables and indexes (`stepsOf`). The same plan with a higher estimate is only a regression if the query itself got slower: the last 15 minutes against the hour before, or for an open one against the hour before it began. The estimate of a small, busy table jumps with each `ANALYZE`.
   - **Structural Shifts**: Hashes tree node paths (DFS order) to detect altered plan shapes.
3. **Actionable Remediation**: Generates plain-English root causes and one-click copyable SQL fix commands (e.g. `ANALYZE <table_name>;` for the table whose part of the plan got the most expensive).
   - The incident only blames tables with at least 1,000 rows whose part of the plan changed (other steps or index, or cost or rows by over 20%). Causes: 20% dead rows; statistics are old when 20% of the rows and at least 1,000 changed since the last `ANALYZE`, whatever its age; grown by 20%, which gives no SQL. Partitions of one table are one cause.
4. **Plan Flag Detection**: Captures `seq_scan_large_table` (>10,000 rows), `unindexed_filter`, and `nested_loop_high_rows`.
5. **Comparing**: The Plans page compares any two saved plans and names what changed (§7.8).
6. **Alert Lifetime**: Warning and critical regressions raise an alert. It is compared with the plan from before the regression and stays open until the plan recovers, the query stops running, or 24 hours pass and the new plan is accepted as normal.
7. **On demand**: "Save a plan now" on the Plans page runs `EXPLAIN` and adds the plan to the history.

### 6.15 PgBouncer Collector

**File:** `src/collector/pooler-collector.ts`

For databases with a PgBouncer address (`pgbouncer_connection_string_encrypted`), every 5 minutes:

1. Connects to the admin console with `prepare: false` and `fetch_types: false`: it understands only its own commands
2. Runs `SHOW POOLS`, which has one row per database and user, and leaves out the console itself
3. Stores clients, server connections and the longest wait (`maxwait`) in `pooler_snapshots`, and the result of the check in `check_status`
4. Emits `pool_exhaustion` for each pool with waiting clients: critical over 5, else warning. The number is compared with the rule's threshold

The address is tried before it is saved, has to end in `/pgbouncer`, and is never sent back. Removing it deletes the pool numbers too.

### 6.16 Schema Diff Collector

**File:** `src/collector/schema-diff-collector.ts`

Detects DDL changes (CREATE/DROP table/column/index) via periodic schema diffing:

1. Queries `information_schema.columns` and `pg_indexes` for current schema state
2. Stores a structured snapshot in `schema_snapshots` if it differs from the newest one
3. Diffs against previous snapshot detecting:
   - Table additions/removals (`create_table`, `drop_table`)
   - Column additions/removals (`add_column`, `drop_column`)
   - Index additions/removals (`create_index`, `drop_index`)
   - Changed column types or nullability (`alter_column`) and index definitions (`alter_index`), with the form before and after. The length of a `varchar` is not compared
4. Generates `schema_events` records for each detected change
5. Runs every 5 minutes. A copy is stored only when something changed, and `details.since` in an event is the last check that still saw the old state

### 6.17 Replication Slot Sentinel

**File:** `src/collector/replication-slot-collector.ts`

- Reads `pg_replication_slots` every 5 minutes and computes retained WAL per slot
- Warning from the rule's threshold (250 MB by default), critical at 1,000 MB
- Emits `wal_retention_risk` and `replication_slot_stalled` hints

### 6.18 GUC Configuration Advisor

**Files:** `src/collector/guc-advisor.ts`, `src/routes/guc-advisor.ts`

- Reads 19 settings from `pg_settings` and compares them as sizes and times, so `524288` pages and `4GB` are equal
- Gives no advice until it gets the server's memory, CPU cores, disk, use and connections. `max_connections` and saved CPU cores are filled in
- Detects who runs the server (own, RDS, Azure, DigitalOcean, another provider) from its address, settings and roles. The page turns that into `ALTER SYSTEM` and `postgresql.conf`, or a list of values in the unit that a managed database asks for
- Changes that can do harm have a `risk` and are left out until they are chosen
- If the settings can't be read, it answers 502 with the reason and gives no advice. It never applies changes

### 6.19 AI Query Optimizer

**File:** `src/collector/ai-query-optimizer.ts`

- Asks Gemini if `GEMINI_API_KEY` is set, else OpenAI if `OPENAI_API_KEY` is set. Without a key, or with `rulesOnly`, built-in rules answer and nothing leaves the server
- The provider receives the query text and the plan. The page says so, and sends nothing until the button is pressed
- Returns a summary, problems, another way to write the query, index SQL and the `provider`
- A provider that fails or gives an unusable answer results in 502 with the reason. No other provider is asked

### 6.20 Authentication, Roles & Plan Limits

**Files:** `src/middleware/auth.ts`, `src/middleware/plan-limits.ts`

- **Production:** verifies the Clerk JWT and creates the org and user on first login, with a 14-day trial
- **Dev mode:** without `CLERK_SECRET_KEY`, every request acts as the first org in the database
- **Roles:** `requireRole()` guards writes; org routes check roles inline
- **Isolation:** routes check that the database belongs to the caller's org (exceptions in §13)

| Limit | Free | Trial (14 days) | Pro | Team |
|-------|------|-----------------|-----|------|
| Monitored databases | 1 | 2 | 5 | 15 |
| Team members | 1 | 1 | 1 | Unlimited |
| Retention | 1 day | 30 days | 30 days | 90 days |
| Alert rules, queries, indexes, health | ❌ | ✅ | ✅ | ✅ |

Replication and log insights are meant to be Pro+, but their routes do not enforce it (§13).

### 6.21 Billing

**File:** `src/routes/billing.ts`

- Flat tiers: Pro $39/month, Team $99/month. The Stripe quantity is always 1; `checkDatabaseLimit` enforces the database caps
- An org that already has a subscription gets a Customer Portal URL from the checkout route, so an upgrade cannot create a second subscription. Plan switching must be enabled in the Stripe portal settings
- Stripe Checkout and Customer Portal, owner only
- Webhook handles `checkout.session.completed`, `customer.subscription.updated` and `customer.subscription.deleted`. The signature is checked against the raw request body
- `pnpm --filter @pgvitals/collector billing:check` lists subscriptions with quantity above 1, left by an earlier per-database sync. `--reset` sets them to 1 without refunds

### 6.22 Session Termination

**File:** `src/routes/remediation.ts`

- Owners and admins can call `pg_terminate_backend` through the API. No dashboard button calls it yet
- The monitoring role needs `pg_signal_backend`, which the setup SQL leaves out, because the app only gives SQL to copy
- The Slack interaction endpoint returns 503 unless `SLACK_SIGNING_SECRET` is set, and accepts only form-encoded requests with a valid signature less than 5 minutes old
- One secret serves the whole deployment, so it cannot separate customers. Set it only when a single trusted Slack app is used
- No alert sends the Terminate button yet (§13)

### 6.23 Security Layer

**Encryption (`src/lib/encryption.ts`):**
- Algorithm: AES-256-GCM
- Key: 32-byte hex-encoded (`ENCRYPTION_KEY` env var)
- `pnpm --filter @pgvitals/collector encryption:check` checks the key and how many saved connection strings it decrypts. Jenkins runs it before restarting, so a bad key stops the deploy and the old version keeps running
- `pnpm --filter @pgvitals/collector encryption:rotate` re-encrypts saved connection strings from `OLD_ENCRYPTION_KEY` to `ENCRYPTION_KEY`. Dry run unless `--apply` is given; all or nothing
- Format: `iv:authTag:ciphertext` (all hex)
- IV: 16 random bytes per encryption
- Auth tag: 16 bytes (GCM authentication)

**Safe Query (`src/lib/safe-query.ts`):**
- Validates SQL starts with `SELECT`, `SHOW`, `WITH`, or `EXPLAIN`
- Checks only the first keyword. It does not block a second statement after `;` or functions with side effects, so the database role's own privileges are the real boundary
- Every query runs in a `BEGIN READ ONLY` transaction and is sent as a single statement, so Postgres refuses writes and nothing can be appended
- Does not set `statement_timeout`; the timeout is client-side
- Uses `TargetDbClientPool` by default (max 2 connections per DB, 3 min idle eviction)
- Configurable query timeout (default 10s, override per-call)

**Query Text Redaction (`src/lib/redact-query.ts`):**
- Strips literal values from SQL query text before storage
- Replaces string, numeric, UUID, hex, boolean and dollar-quoted literals with sequential `$1`, `$2`, … and credentials in comments with `[REDACTED]`
- Applied to `sessions_snapshot` and SSE session data; best effort, not a guarantee
- Applied when sessions are collected, so hints, alerts and log insights are masked too. `redactUtilityLiterals()` covers utility statements from `pg_stat_statements`

---

## 7. Web Dashboard (apps/web)

### 7.1 Framework & Routing

- **Next.js 15** with App Router
- All pages are `"use client"` components (client-side rendering + fetch)
- Data fetching via `NEXT_PUBLIC_API_URL` → collector API, with the Clerk token attached
- `src/middleware.ts` protects all non-public routes when Clerk is configured
- 10-second auto-refresh intervals on dashboard pages

### 7.2 Pages

| Route | File | Description |
|-------|------|-------------|
| `/` | `page.tsx`, `components/Fleet.tsx` | All databases in one table, those with problems first: status, connections, last 24 hours, cache hit, replica lag and size. Below it, every open problem. A database that stopped sending data says "No data for 12 min". One request loads everything, every 10 seconds |
| `/databases/new` | `databases/new/page.tsx` | SQL to prepare access (`lib/setupSql.ts`), and a form that tests the address before adding it |
| `/databases/[id]` | `databases/[id]/page.tsx`, `components/now/` | Now: the state of one database, live or at a moment chosen on the time bar. See §7.7 |
| `/databases/[id]/incidents` | `databases/[id]/incidents/page.tsx`, `components/incidents/` | Problems that belong together: a list for a period, and beside it the chosen one with its likely cause, SQL for now and later, a chart to compare any moment with the time before, the causes that were checked, activity and notes, and a report as Markdown (`lib/incidents.ts`). The chosen one (`?incident=`) is kept in the address, and opens also outside the period. An open one refreshes every 15 seconds |
| `/databases/[id]/hints` | `databases/[id]/hints/page.tsx`, `components/hints/` | What the checks noticed in a period: one row per problem with when it was first and last seen, search, a severity filter, details with the SQL that helps, and CSV and JSON files. The open one (`?hint=`) is kept in the address |
| `/databases/[id]/alerts` | `databases/[id]/alerts/page.tsx`, `components/alerts/` | Alert history of a period, open ones first, with details beside it; how long one lasted counts to `last_seen_at`; all rules in one table with one "Save changes"; one set of channels for the database. The filters and the open alert (`?alert=`) are kept in the address |
| `/databases/[id]/queries` | `databases/[id]/queries/page.tsx`, `components/queries/` | Queries of a period (1h to 30d, custom, or since reset), compared with another one: "What got slower", suggestions, a table with search, filters and sorting, and the details of a query beside it. The period and the open query (`?query=`) are kept in the address. See §7.5 |
| `/databases/[id]/indexes` | `databases/[id]/indexes/page.tsx`, `components/indexes/` | Index advice in one table, one row per index (bloat is hidden while other advice for the index is open), by impact and gain, 20 rows first, low impact folded; tiles filter by kind; search (`?search=`), kind and impact filters, dismissed advice, "Check now", and a HypoPG test for missing indexes |
| `/databases/[id]/health` | `databases/[id]/health/page.tsx`, `components/health/` | What needs attention, most serious first; 10 numbers of the last 24 hours; and the tabs Vacuum, Storage and Replication (`?tab=`), with the open table (`?table=`) or slot (`?slot=`) in the address. The rules are in `lib/health.ts`. A failed part is named, never counted as good |
| `/databases/[id]/logs` | `databases/[id]/logs/page.tsx`, `components/events/` | Server events: deadlocks, rollbacks, conflicts and temp files of a period, a chart, and a list of events with causes and advice |
| `/databases/[id]/config` | `databases/[id]/config/page.tsx`, `components/config/` | The current settings; after the server is described, advice for each and the changes in the form its host needs. The description is remembered in the browser |
| `/databases/[id]/plans` | `databases/[id]/plans/page.tsx`, `components/plans/` | Saved plans of each query: what got worse, a tree, a list, JSON, and a comparison. See §7.8 |
| `/databases/[id]/pooler` | `databases/[id]/pooler/page.tsx`, `components/pooler/` | PgBouncer: setup form (owners and admins), clients waiting and served, the last 24 hours, and all pools with their user |
| `/databases/[id]/schema` | `databases/[id]/schema/page.tsx`, `components/schema/` | Schema changes of a period by day, with search, a type filter, and the form before and after |
| `/onboarding` | `onboarding/page.tsx` | Redirects to `/databases/new`, which replaced the wizard |
| `/settings/billing` | `settings/billing/page.tsx` | Billing/subscription management |
| `/settings/team` | `settings/team/page.tsx` | Name of the organization, invitations, people and roles. Shows only what your role may change |
| `/sign-in`, `/sign-up` | `sign-in/`, `sign-up/` | Clerk authentication |
| `/landing` (and `/` when signed out) | `landing/page.tsx` | What PG Vitals does, with the app's own blocking tree and wide chart and made-up data |
| `/pricing` | `pricing/page.tsx` | Plan comparison |
| `/docs`, `/quickstart`, `/faq` | same name | Docs by topic (`#id`), setup in four steps, and questions |
| `/security`, `/privacy`, `/terms` | same name | What the app can see and keeps, and the legal texts |

### 7.3 Components

| Component | Purpose |
|-----------|---------|
| `shell/Header` | Sidebar with the logo, database switcher, menu groups and account menu; rows at the top of a narrow window |
| `shell/DatabaseSwitcher` | Goes to another database on the same page; also "All databases" and "Add database" |
| `shell/AccountMenu` | Plan, billing, team, theme, docs, website and sign out |
| `shell/SectionNav` | Pages of the current group, under it in the sidebar |
| `ui/*` | `Button`, `Panel`, `StatStrip`, `Tag`, `Table`, `SegmentedControl`, `Legend`, `CodeBlock`, `Menu`, loading, empty and error states, chart styles. All of them are shown on `/design` |
| `ui/TimeBar` | Chooses the range and moment a page shows, over a chart of connection use with a mark for each alert |
| `Fleet` | All databases and what needs attention |
| `now/Now` | The page of one database. `Problems`, `Sessions`, `DatabaseMenu` and `stats` are its parts |
| `queries/Queries` | The Queries page. `QueryBar`, `QueryTable`, `QueryDetails` and `Suggestions` are its parts |
| `plans/Plans` | The Plans page. `QueryPlans`, `PlanViews`, `PlanTree`, `PlanSteps`, `PlanCompare` and `PastedPlan` are its parts |
| `incidents/Incidents` | The Incidents page. `IncidentDetails`, `LikelyCause`, `Changes` and `Activity` are its parts |
| `hints/Hints`, `indexes/Indexes`, `config/Config` | These pages, each with its details or form beside it |
| `ai/AiAdvice` | Advice for one query, opened from Queries and Plans |
| `alerts/Alerts` | The Alerts page. `AlertHistory`, `AlertDetails`, `Rules` and `Channels` are its parts |
| `events/ServerEvents` | The Server events page, with `EventDetails` |
| `schema/SchemaChanges` | The Schema page |
| `ScrollToTop` | Floating pill button for smooth 1-click return to top on long dashboard views |
| `QueryProvider` | Global `@tanstack/react-query` context provider |
| `AppShell` | Chooses the dashboard shell or the public layout |
| `AuthTokenProvider` | Makes the Clerk token available to the API client |
| `public/PublicPage` | Frame of the public pages: header with a menu on phones, title, footer with the theme. The texts are in `docsData.tsx` and `faqData.ts`. They may only promise what the code does; `e2e/public-pages.spec.ts` looks for claims that were removed |
| `connect/SetupScript` | The setup SQL with its choices, on Add database and the public pages |
| `Logo` | Brand mark, drawn the same in `icon.svg` and `apple-icon.png` |

### 7.4 Sidebar and Menu

The menu of a database is defined once, in `lib/navigation.ts`:

| Group | Pages under it |
|-------|----------------|
| Now | none |
| Incidents | Incidents, Hints |
| Queries | Queries, Plans |
| Tune | Indexes, Config |
| Health | Health, Pooler |
| Events | Alerts, Server events (`/logs`), Schema |

- A group opens its first page, and shows its pages while one of them is open.
- The sidebar can be minimized to icons. Hovering or focusing an icon then shows its name and pages. The choice is kept in `localStorage` key `pgvitals-sidebar`.
- Outside a database, the menu shows Databases, Team and Billing.
- Menus close on Escape, on a chosen link, and when focus or a click goes elsewhere.
- Up to 900 px wide, the sidebar becomes rows at the top: logo, switcher and account, then the groups, then the pages. The rows scroll sideways.
- Signing out clears the data kept in the browser's memory.

### 7.5 The Queries Page

- **What got slower:** up to three queries that got slower and added the most database time, with the time before and after. Queries under 1% of the database time are left out.
- **Suggestions:** from the last 24 hours, three at first, then "Show more". Each says what share of the database time its query took. It can show its SQL and index, test the index, or be dismissed.
- **Table:** the server picks the 50 queries that are highest for the chosen order; the page shows 20 until "Show all". Sorting by a value without a column, such as disk spill, adds that column.
- **Details:** SQL, numbers, time and calls over the period, an index to test when a suggestion has one, EXPLAIN with earlier plans, a test of an index with HypoPG, and advice from an AI or the built-in rules. A failed EXPLAIN shows the reason. A shared query that isn't in the list shows its totals since the last reset.
- **States:** "Collecting the first numbers", "No data in this period", "Data for 5 minutes of 40 minutes", "Nothing to compare with", and how to turn on `pg_stat_statements`.

### 7.6 API Client

**File:** `src/app/lib/api.ts`

Type-safe fetch wrapper with:
- Centralized error handling (`ApiError` class with HTTP status)
- Auto `Content-Type: application/json` for POST/PUT bodies
- Full TypeScript interfaces for all API responses
- 50+ API functions; billing checkout and portal are called directly from the billing page

### 7.7 The Now Page

From top to bottom:

1. **Time bar:** connection use over the range, with a mark for each alert. A click or the arrow keys show a past moment, kept in the address as `?at=`.
2. **Connection ring and main problem:** what we saw, where, why, and the SQL to copy. With several problems, a list chooses one (`?problem=`).
3. **Numbers:** longest idle transaction, cache hit, commits, replica lag (only with replicas), size, and the deadlocks and temporary files of the range.
4. **Blocking tree** and **who holds the connections**, by service, user or client.
5. **Sessions:** those worth a look first (blocking, waiting, or busy for 30 seconds), then any of them. `?filter=blocked` opens the blocked ones; the Slack message links there.
6. **Connections over time,** with schema changes and a link to the queries around the moment.

Rules:

- `lib/problems.ts` words the problems. Sessions stuck behind one another become one problem that names the session everyone waits for. A type without its own text shows the title and description of the collector.
- **Little data:** charts start at the first check when the database is younger than the period (`sinceFirst` in `lib/timeView.ts`, `since` in `GET /error-stats` and `GET /summary`).
- **Far below the limit:** while the peak is under a quarter of the limit, the chart and the time bar are drawn up to the peak and say so (`isFarBelow` in `lib/connectionHistory.ts`).
- A wait under 30 seconds shows as "A short wait, not a problem yet".
- At a past moment, a fix says to go back to live and check first. Without data within 15 minutes, the page says so and shows no numbers.
- Data is loaded with React Query. Live pages refresh every 10 seconds; past moments don't. A part that fails shows its error and leaves the rest.

### 7.8 Sticky Navigation, Formatting & Usability System

- **Sticky Table Headers (`.alert-table-th`):** Column headers across all data tables (`Health`, `Logs`) stay pinned to the top of their scrollable containers, maintaining column context for wide tables.
- **Floating Return-to-Top (`ScrollToTop`):** Appears automatically after scrolling past 350px, providing smooth one-click return to top-level overview cards and performance charts.
- **Universal Thousands Separators:** All metric values, tuple counts, scan counts, vacuum counts, connection totals, and table pagination numbers are formatted with standard locale separators (`toLocaleString()`).
- **Log Insights Window Deltas:** Deadlock and rollback counters compute true window deltas (`latest - oldest in window`) alongside cumulative lifetime counts, and the collector establishes a clean baseline on initial registration to prevent false alarms.

### 7.8 The Plans Page

- **Queries:** those with saved plans or statistics, on the left. A search and `?query=` find one; Queries and problems on Now link to it.
- **What got worse:** if the plan got worse and hasn't recovered, the page compares it with the last good one, says why, and gives the SQL that helps.
- **Views (`?view=`):** *What changed* names the scan, index, rows and cost that differ. *Tree* and *List* show the cost of each step without the steps below it. *JSON* is the plan itself.
- **Save a plan now** runs `EXPLAIN`. Values for `$1` can be typed; a note says when they were made up.
- **Paste a plan** shows the output of `EXPLAIN (FORMAT JSON)`. It stays in the browser.

---

## 8. API Reference

### Databases

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/databases` | List all monitored databases |
| `POST` | `/api/databases` | Register a new database |
| `GET` | `/api/databases/:id` | Get single database details |
| `PATCH` | `/api/databases/:id` | Set `cpuCores` (1–1024, or null to turn off the CPU pressure check). Owner or admin |
| `DELETE` | `/api/databases/:id` | Remove a database + all data |
| `POST` | `/api/databases/validate` | Tries an address without saving it: `{details: {version, databaseName, user, maxConnections, access}}`. `access` says whether the user sees all sessions, and whether `pg_stat_statements` can be read and HypoPG is installed. It is null when that couldn't be checked |

### Monitoring

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/databases/summary` | Every database with its latest numbers, connection use of the last 24 hours, and open problems |
| `GET` | `/api/databases/:id/overview` | Latest snapshot, or with `?at=` the nearest one within 15 minutes: use of the limit, health numbers, `stale`, and `problems` (open alerts, and hints that have no alert, each with its `incidentId`) |
| `GET` | `/api/databases/:id/trends` | Cache hit, commits, size and replica lag in about 60 points between `from` and `to`, with the deadlocks, temporary files and growth of that period |
| `GET` | `/api/databases/:id/sessions` | Latest or historical session details (`?timestamp=` or `?snapshotId=`). Empty when no snapshot is within 15 minutes of the timestamp |
| `GET` | `/api/databases/:id/live-sessions` | Real-time Server-Sent Events (SSE) stream for live active sessions & locks |
| `GET` | `/api/databases/:id/rollups` | Metric rollups (`?resolution=5m\|1h\|1d&hours=24`). Fails: table is missing (§13) |
| `GET` | `/api/databases/:id/snapshots` | Time-series snapshots (`?from=&to=&limit=&timeframe=`) with automatic PostgreSQL `date_bin` bucketing for multi-hour ranges (`6h`, `24h`, `7d`, `all`). Has the connections of the whole server and the highest value of each step |
| `GET` | `/api/databases/:id/hints` | What the checks noticed in a period (`?from=&to=`, required; limited to the plan's history). One row per problem with `firstSeen`, `lastSeen`, `checks` and `ongoing`; `complete` is false above 1,000 rows |

### Developer Documentation

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/documentation` | Interactive Swagger UI API documentation portal |
| `GET` | `/documentation/json` | OpenAPI JSON specification |

### Alerts

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/databases/:id/alerts` | List alerts (`?status=active\|resolved\|all`, `?from=&to=`, `?limit=&offset=`), with the `total` |
| `GET` | `/api/databases/:id/alerts/:alertId` | One alert |
| `GET` | `/api/databases/:id/alerts/active` | List unresolved alerts |
| `GET` | `/api/databases/:id/alert-rules` | List alert rules, with the `defaults`, the shared `channels`, and `channelsDiffer` when older rules have different ones. Secrets are replaced by `saved`, the names of those that are set. `access` is `edit`, `view` (members) or `plan` (no alerts in the plan) |
| `POST` | `/api/databases/:id/alert-rules` | Create/update alert rule (upsert by type). `thresholdValue` is a whole number ≥1, ≤100 for shares of the connection limit, and ≥2 for `lock_queue_storm`. `cooldownMinutes` is 1 to 10,080. A new rule takes the database's channels |
| `POST` | `/api/databases/:id/alert-rules/recommended` | Add the recommended rules that are missing |
| `PUT` | `/api/databases/:id/alert-channels` | Set the channels of every rule. A secret that is missing or empty stays as saved, `null` removes it, and an SMTP password must be sent again when the host or user changes. `400` for an unknown channel, `409` if there are no rules |
| `PUT` | `/api/databases/:id/alert-rules/:ruleId` | Update specific rule |
| `DELETE` | `/api/databases/:id/alert-rules/:ruleId` | Delete rule |
| `POST` | `/api/databases/:id/alert-rules/test` | Send a test to one channel (`{channel, config}`), owners and admins only |
| `GET` | `/api/databases/:id/incidents` | Incidents open in a period (`?from=&to=&status=open\|ended`), up to 500 |
| `GET` | `/api/databases/:id/incidents/:incidentId` | One incident with its alerts, notes and `analysis` (§6.6b). `analysis` is null if the data couldn't be read |
| `POST`, `DELETE` | `/api/databases/:id/incidents/:incidentId/acknowledge` | Stop reminders, or undo it. Every member |
| `POST`, `DELETE` | `/api/databases/:id/incidents/:incidentId/notes[/:noteId]` | Write a note, or delete it: your own, or any as owner or admin |
| `PATCH` | `/api/alerts/:id/feedback` | Submit alert feedback (`useful` or `not_useful`) |

### Query Performance

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/databases/:id/query-stats/status` | Check pg_stat_statements availability |
| `GET` | `/api/databases/:id/queries` | List top queries (`?sort=total_time\|calls\|mean_time\|rows\|temp_blks`) since the last reset. With `from` and optional `to`: that period only, compared with `compare=previous\|day\|week`; also `sort=change`, and a `trend` of the average time for each query. Limited to the plan's history |
| `GET` | `/api/databases/:id/queries/:queryid` | Query detail + 24h time series, or the period given by `from` and `to` |
| `GET` | `/api/databases/:id/queries/percentiles` | Tail latency percentiles ($P_{50}, P_{95}, P_{99}$) and variance ratio |
| `GET` | `/api/databases/:id/io-diagnostics` | Storage I/O wait times and `track_io_timing` status |
| `POST` | `/api/databases/:id/queries/:queryid/explain` | Run EXPLAIN and save the plan (`{parameters: {"$1": …}}`) |
| `GET` | `/api/databases/:id/queries/:queryid/explains` | List past EXPLAIN captures |
| `GET` | `/api/databases/:id/queries/plan-tracked` | Query IDs that have plan snapshots |
| `GET` | `/api/databases/:id/queries/:queryid/plans` | Plan shape history + regression markers (§2.10) |

### Query Suggestions & AI

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/databases/:id/query-suggestions` | List query suggestions |
| `POST` | `/api/databases/:id/query-suggestions/:sugId/dismiss` | Dismiss a suggestion (Admin+) |
| `GET` | `/api/databases/:id/queries/ai-provider` | Who would receive a query: `gemini`, `openai` or `null` |
| `POST` | `/api/databases/:id/queries/ai-optimize` | Advice for one query (`{queryText, planJson, rulesOnly}`) |

### Configuration Advisor

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/databases/:id/guc-advice` | The current settings, `host` and `known` values. Advice only with `?totalRamGb=&cpuCores=&diskType=&workloadType=&maxConnections=` |

### Index Advisor

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/databases/:id/index-recommendations` | All index advice, also dismissed, with `checkedAt` and the `error` of the last check |
| `POST` | `/api/databases/:id/index-recommendations/:recId/dismiss` | Dismiss a recommendation |
| `POST` | `/api/databases/:id/index-recommendations/:recId/restore` | Restore a dismissed recommendation |
| `POST` | `/api/databases/:id/index-recommendations/analyze` | Check again now. 502 with the reason if the database can't be read |
| `POST` | `/api/databases/:id/indexes/simulate` | HypoPG simulation — compare EXPLAIN cost before/after hypothetical index |

### Vacuum & Health

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/databases/:id/vacuum-stats` | Tables of the last check: `{tables, capturedAt}` |
| `GET` | `/api/databases/:id/health` | `{current, history, day}`: the latest numbers, 24 hours of them, and what was counted in those 24 hours |
| `GET` | `/api/databases/:id/disk-growth` | Table sizes, growth per day, and one size per day for 30 days |
| `GET` | `/api/databases/:id/xid-per-table` | Asks the database: transaction ID age per table, as a share of 2^31. 502 when it can't be asked |
| `GET` | `/api/databases/:id/autovacuum/starvation` | Asks the database: `{enabled, maxWorkers, running, waiting, recentEvents}`. `running` is null without `pg_read_all_stats`. 502 when it can't be asked |

### Replication

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/databases/:id/replication` | Replicas of the last check: `{replicas, capturedAt, error}` |
| `GET` | `/api/databases/:id/replication/history` | The worst lag of each replica per step (`?hours=`, up to 168) |
| `GET` | `/api/databases/:id/replication/slots` | Slots of the last check: `{slots, capturedAt, error}` |

### Log Insights

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/databases/:id/log-insights` | Events of a period (`?from=&to=`): `{insights, complete}` |
| `GET` | `/api/databases/:id/error-stats` | Counts of a period (`?from=&to=`): `{points, totals, checkedAt, since}`. Counts of a pause are spread over points marked `averaged` |

### Schema Events

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/databases/:id/schema-events` | Schema changes of a period (`?from=&to=&limit=`, up to 1,000): `{events, total, checkedAt}` (§2.13) |

### PgBouncer Pooler

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/databases/:id/pooler` | `{configured, access, checkedAt, error, pools}` (§2.12) |
| `GET` | `/api/databases/:id/pooler/history` | Clients waiting and served in the last 24 hours, all pools together (§2.12) |
| `POST` | `/api/databases/:id/pooler/test` | Tries an `address` without saving it. Owners and admins |
| `PUT` | `/api/databases/:id/pooler` | Saves an `address` that works. Owners and admins |
| `DELETE` | `/api/databases/:id/pooler` | Removes the address and the pool numbers. Owners and admins |

### Remote Remediation & ChatOps

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/databases/:id/sessions/:pid/terminate` | Terminate rogue backend session (`pg_terminate_backend`) (Admin+) |
| `POST` | `/api/webhooks/slack/interactions` | Slack interactive button webhook handler for session termination |

### Organization & Team

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/org` | Current organization, and the role of whoever asks |
| `PUT` | `/api/org` | Update organization name |
| `GET` | `/api/org/members` | People and open invitations (`invited: true`). `email` is null when it is only in Clerk and Clerk can't be reached |
| `POST` | `/api/org/members` | Invite a new member |
| `PUT` | `/api/org/members/:memberId` | Update member role |
| `DELETE` | `/api/org/members/:memberId` | Remove member |
| `GET` | `/api/invitations` | Pending invites for the signed-in person's verified Clerk email addresses |
| `POST` | `/api/invitations/:id/accept` | Join the inviting organization. `409` if the person owns an organization with databases, a subscription or other members |
| `POST` | `/api/invitations/:id/decline` | Delete the invite |

### Billing (owner only)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/billing/status` | Plan, trial and database usage |
| `POST` | `/api/billing/checkout` | Create a Stripe Checkout session, or a portal session if already subscribed |
| `POST` | `/api/billing/portal` | Create a Stripe Customer Portal session |
| `POST` | `/api/billing/webhook` | Stripe events, verified by signature instead of Clerk |

### System

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/health` | Collector health check |

---

## 9. Data Flow Walkthrough

### 9.1 Connection Monitoring (10-second cycle)

```mermaid
sequenceDiagram
    participant Redis as Redis (BullMQ)
    participant Worker as Collection Worker
    participant CDB as Customer DB
    participant TDB as TimescaleDB
    participant Rules as Rules Engine
    participant Alert as Alerting Engine
    participant Slack as Slack Webhook

    Redis->>Worker: Trigger collect:{dbId} job
    Worker->>TDB: Fetch monitored_databases record
    Worker->>Worker: Decrypt connection string
    Worker->>CDB: pg_stat_activity query
    Worker->>CDB: pg_locks blocking chain query
    Worker->>CDB: max_connections + connections per database
    Worker->>Worker: Compute aggregates + blocking map
    Worker->>TDB: INSERT snapshots row
    Worker->>TDB: INSERT sessions_snapshot rows
    Worker->>Rules: evaluateRules(result)
    Rules->>Rules: Check 8 heuristic rules
    Rules->>TDB: INSERT root_cause_hints
    Rules-->>Alert: return GeneratedHint[]
    Worker->>Alert: evaluateAlerts(result, hints)
    Alert->>TDB: Check existing alerts (dedup)
    Alert->>TDB: INSERT/UPDATE alerts
    Alert->>Slack: POST webhook (if rule enabled)
    Alert->>TDB: Resolve stale alerts
```

### 9.2 Query Stats Collection (5-minute cycle)

```mermaid
sequenceDiagram
    participant Redis as Redis
    participant Worker as Query Stats Worker
    participant CDB as Customer DB
    participant TDB as TimescaleDB

    Redis->>Worker: Trigger query-stats:{dbId} job
    Worker->>CDB: Check pg_stat_statements extension
    alt Extension available
        Worker->>CDB: Query pg_stat_statements (all counters, then the top queries)
        Worker->>Worker: Compute pct_of_total_time
        Worker->>TDB: INSERT query_stats rows
    end
    Worker->>CDB: Query pg_stat_user_indexes (unused)
    Worker->>CDB: Query pg_stat_user_tables (missing candidates)
    Worker->>TDB: DELETE old non-dismissed recommendations
    Worker->>TDB: INSERT index_recommendations
    Worker->>CDB: Query pg_stat_user_tables (bloat)
    Worker->>CDB: Query pg_stat_database (health)
    Worker->>CDB: Query pg_stat_bgwriter (checkpoints)
    Worker->>TDB: INSERT table_bloat_stats + db_health_snapshots
    Worker->>CDB: Query pg_stat_replication (replicas)
    Worker->>TDB: INSERT replication_snapshots
    Worker->>CDB: Query pg_replication_slots
    Worker->>TDB: INSERT replication_slot_snapshots
    Worker->>CDB: Query pg_stat_database (error counters)
    Worker->>CDB: Query pg_stat_activity (error sessions)
    Worker->>CDB: Query pg_stat_bgwriter (checkpoints)
    Worker->>TDB: INSERT db_error_stats + log_insights
    Worker->>CDB: EXPLAIN (FORMAT JSON) top 20 queries
    Worker->>TDB: INSERT query_plan_snapshots
    Worker->>Worker: Diff plan shapes → regression hints
    opt PgBouncer configured
        Worker->>CDB: SHOW POOLS (PgBouncer admin)
        Worker->>TDB: INSERT pooler_snapshots
        Worker->>Worker: Check cl_waiting → pool exhaustion hints
    end
```

### 9.3 Adding a New Database

```
User fills form on /databases/new
  → POST /api/databases/validate { connectionString } — shown before anything is saved
  → POST /api/databases { name, connectionString, environment }
    → Encrypt connection string (AES-256-GCM)
    → INSERT into monitored_databases
    → scheduleDatabase() — adds BullMQ repeatable jobs
    → First collection starts within 10 seconds
    → User redirected to the database, with a link to set up notifications
```

---

## 10. Design System

### 10.1 Color Palette

The app was redesigned; only Billing and Pricing still have the old look, until pricing is set up. `specs/redesign-mockup/` shows what each screen contains. Its look was replaced by the "Studio" look: colorful tiles, a connection ring, a blocking tree and a wide dark chart. The preview page `/design` (not in production) shows that look with every shared component. Text is 13 px and gaps are 10 px, to keep screens compact.

The colors are in `styles/tokens.css`, with one block per theme. New code uses these `--c-` names. The old names in `globals.css` (`--bg`, `--surface`, `--brand`…) point to them until the last old page is gone.

| Token | Light | Dark | Usage |
|-------|-------|------|-------|
| `--c-page` / `--c-panel` | `#F3F2F7` / `#FFFFFF` | `#12111A` / `#1C1B27` | Page and panels |
| `--c-text` / `--c-muted` | `#1B1A26` / `#5C5A6E` | `#EEEDF6` / `#AAA7BF` | Text |
| `--c-line` / `--c-control` | `#E4E2EC` / `#C3C0D0` | `#302E40` / `#514E68` | Lines and control borders |
| `--c-ink` / `--c-button` | `#1B1A26` / `#2F5BFF` | `#2F2D42` / `#3D63F5` | Database switcher and SQL, main buttons |
| `--c-tile-blue`, `-yellow`, `-coral`, `-mint` | `#E4EBFF`, `#FFF0C2`, `#FFE2D6`, `#D9F5E6` | `#222B52`, `#3A3115`, `#45271E`, `#17382A` | Tinted tiles |
| `--c-series-1` to `-4` | `#2F5BFF`, `#F2592A`, `#E5A800`, `#BECAF4` | `#6C8CFF`, `#FF7D4F`, `#F0BC2E`, `#434C7C` | Sessions: active, open transaction, waiting, idle |
| `--c-link` / `--c-selected` | `#2148D8` / `#E4EBFF` | `#9DB3FF` / `#26305C` | Links, selected rows |
| `--c-warning` / `--c-critical` | `#F2592A` / `#C9281C` | `#FF8A5C` / `#FF6B5E` | Problems, always together with words |

`apps/web/tests/contrast.test.ts` checks that text has a contrast of at least 4.5:1 in both themes.

### 10.2 Typography

- **Text:** Geist (400 to 600, headlines on public pages 700)
- **Code:** Geist Mono (400, 500)
- Both are in `src/app/fonts/` and served by the app, so the browser doesn't contact Google

### 10.3 Theme

- Light, Dark or System, stored in `localStorage` key `pgvitals-theme`
- The script in `lib/themeScript.ts` runs in `<head>` before the first paint. It sets `data-theme` on `<html>` to `light` or `dark`, and follows the computer and other tabs while the page is open

### 10.4 Key CSS Classes of the Old Pages

| Class / Selector | Purpose |
|------------------|---------|
| `.glass-card` | Card |
| `.btn-primary` | Primary action button |
| `.alert-badge` | Alert count badge |
| `.skeleton` | Loading skeleton placeholder |
| `.animate-fade-in-up` | Entry animation |
| `.stagger-children` | Staggered animation for child elements |

---

## 11. Infrastructure & DevOps

### 11.1 Local Development

```bash
# Start infrastructure
docker compose up -d              # TimescaleDB + Redis

# Setup
cp .env.example .env              # Configure env vars
pnpm install                      # Install all workspace deps
pnpm db:migrate                   # Run migrations + create hypertables
pnpm db:seed                      # Seed dev data

# Run
pnpm dev                          # Start collector (3001) + web (3000)
```

### 11.2 Docker Services

| Service | Image | Port | Health Check |
|---------|-------|------|-------------|
| TimescaleDB | `timescale/timescaledb:latest-pg16` | 5432 | `pg_isready` |
| Redis | `redis:7-alpine` | 6379 | `redis-cli ping` |

### 11.3 Available Scripts

| Script | Scope | Action |
|--------|-------|--------|
| `pnpm dev` | All | Start collector + web in parallel |
| `pnpm dev:collector` | Collector | Start collector with tsx watch |
| `pnpm dev:web` | Web | Start Next.js dev server |
| `pnpm db:generate` | DB | Generate Drizzle migration files |
| `pnpm db:migrate` | DB | Apply migrations + hypertable setup |
| `pnpm db:seed` | DB | Seed sample data |
| `pnpm build` | All | Build all packages |
| `pnpm lint` | All | Lint all packages |
| `pnpm typecheck` | All | Type-check all packages |
| `pnpm test` | All | Run Vitest test suite (480 tests) |
| `pnpm test:watch` | All | Run Vitest in watch mode |
| `pnpm test:e2e` | Web | Run Playwright tests (needs a built web app) |
| `pnpm test:e2e:ui` | Web | Run Playwright in UI mode |
| `pnpm test:e2e:full` | All | Run the integration and full-stack Playwright tests. Needs Docker; starts throwaway containers from `docker-compose.e2e.yml`, migrates, seeds, builds the web app into `.next-e2e`, then cleans up. `--keep` leaves the containers running |

### 11.4 Production Deployment

- **Jenkins:** checkout → build and unit test in `node:22-slim` → rsync to the server → migrate → restart PM2 → health check
- **PM2:** `pgvitals-collector` (compiled `dist/`) and `pgvitals-web` (`next start`), one instance each
- **Nginx:** serves one domain, `/api/` and `/health` to the collector and everything else to Next.js
- A failed migration or an unusable encryption key stops the deployment before the PM2 restart
- The pipeline does not run typecheck, lint or E2E tests

---

## 12. Current State vs. Product Spec

| Phase | Spec Feature | Backend | Frontend | Status |
|-------|-------------|---------|----------|--------|
| 1 | Connection & Session Monitoring | ✅ Full | ✅ Full | **Complete** |
| 1 | Root-Cause Hints (Rules Engine) | ✅ 8 rules | ✅ Now, All databases and Hints pages | **Complete** |
| 2 | Alerting Engine | ⚠️ 5-minute-cycle alerts resolve too early | ✅ Rules UI + feedback | **Partial** |
| 2 | Slack Integration | ✅ Block Kit + dashboard link | ✅ Test button | **Complete** |
| 2 | PagerDuty / Teams / Webhook | ✅ All 3 channels + HMAC signing; PagerDuty incidents auto-resolve | ✅ Config UI | **Complete** |
| 2 | Alert Feedback | ✅ Schema + PATCH endpoint | ✅ "Was this alert helpful?" in the details | **Complete** |
| 3 | Auth (Clerk) | ✅ JWT verification, org/user sync, roles | ✅ Sign-in/up, route protection | **Complete** |
| 3 | Billing (Stripe) | ✅ Checkout, portal, verified webhook | ✅ Billing + pricing pages | **Complete** (not yet tested against Stripe) |
| 3 | 14-Day Trial | ⚠️ Works, but data is kept for 1 day | ✅ Trial status in UI | **Partial** |
| 3 | Multi-tenancy | ✅ Invites are accepted or declined after sign-in; no invite email is sent | ✅ Team settings page, account menu and invitation banner | **Complete** |
| 4 | Query Performance (pg_stat_statements) | ✅ Full | ✅ Full | **Complete** |
| 4 | EXPLAIN Capture | ✅ On-demand + warning parser | ✅ Full | **Complete** |
| 4 | Query Speed by Period | ✅ Any period against the one before, yesterday or last week | ✅ Period picker, before/after times | **Complete** |
| 5 | Index Advisor | ✅ Five types of advice, ids and dismissals kept | ✅ Indexes page + HypoPG test | **Complete** |
| 5 | HypoPG Index Simulation | ✅ Cost and plan before and after | ✅ Queries and Indexes pages | **Complete**, not tried with the real extension |
| 5 | Cache Hit Ratio Monitor | ✅ DB-level + per-table (`pg_statio_user_tables`) | ✅ Health page table + chart | **Complete** |
| 6 | VACUUM/Bloat Advisor | ✅ Dead rows, estimated bloat and autovacuum limits, in all schemas | ✅ What needs attention, and SQL per table | **Complete** |
| 6 | TX ID Wraparound Risk | ✅ `age(datfrozenxid)` against 2^31 | ✅ Tile, warning and oldest tables | **Complete** |
| 6 | Table & Disk Growth | ✅ Hourly sizes, growth over 7 days | ✅ Growth per day. No days until the disk is full: its size is unknown | **Complete** |
| 7 | Replication Lag Monitor | ✅ `pg_stat_replication` + root-cause hints | ✅ Replicas of the last check and their lag over 24 hours | **Complete** |
| 8 | Log Insights | ✅ `pg_stat_database` + `pg_stat_activity` + delta tracking | ✅ Server events page | **Complete** |
| 8 | Schema Change Markers | ✅ Schema diff collector + event tracking | ✅ Schema page + chart overlay markers | **Complete** |
| 9 | Query Plan Regression Detection | ✅ EXPLAIN capture + plan shape hash diffing | ✅ Plans page: what got worse, tree, list and comparison | **Complete** |
| 9 | PgBouncer Awareness | ✅ `SHOW POOLS`, alert for waiting clients | ✅ Pooler page with setup | **Complete** |
| 9 | Guided setup | ✅ `lib/inspect-database.ts` | ✅ `/databases/new` | **Complete** |
| 11 | P95/P99 Percentiles & Tail Latency | ✅ Continuous log-normal estimation algorithm | ✅ API endpoint + serializers | **Complete** |
| 11 | Storage I/O Diagnostics (`track_io_timing`) | ✅ `pg_settings` check + disk reads per query | ✅ Diagnostics API + suggestion rules | **Complete** |
| 11 | Autovacuum Starvation Sentinel | ✅ Workers, and tables past their autovacuum limit | ✅ Vacuum tab of Health | **Complete** |
| 11 | Remote Session Termination | ✅ `pg_terminate_backend` API | ❌ No dashboard button | **Partial** |
| 11 | Slack ChatOps Termination | ⚠️ Endpoint secured; button never sent | — | **Not working** |
| 11 | Metric Rollups | ❌ Not scheduled, table missing | ❌ Hook unused | **Not working** |
| 12 | Replication Slot WAL Sentinel | ✅ `pg_replication_slots` LSN diff + alert triggers | ✅ Slots of the last check; SQL to drop one only when nothing reads from it | **Complete** |
| 12 | Invalid & Redundant Index Detector | ✅ Full definitions compared; indexes being built are left out | ✅ Indexes page | **Complete** |
| 12 | B-Tree Index Bloat Estimator | ✅ Tuple packing vs page allocation heuristic | ✅ Indexes page, with `REINDEX INDEX CONCURRENTLY` | **Complete** |
| 12 | Lock Queue Storm & Cascading Blocker | ✅ Root blocker & DDL exclusivity heuristics | ✅ Critical alert rule + kill query generation | **Complete** |
| 12 | Checkpoint Sync/Write & WAL Velocity | ✅ Checkpoints on every version, `pg_stat_archiver`, LSN rate | ✅ Tiles on Health, warnings for early checkpoints and failing archiving | **Complete** |
| 12 | HOT Update Efficiency & Autovacuum Tuner | ✅ `n_tup_hot_upd` / `n_tup_upd` tracking | ✅ Column and advice in a table's details | **Complete** |
| — | Data Retention | ✅ Tier-based (Free=1d, Pro=30d, Team=90d) | — | **Complete** |
| 13 | GUC Configuration Advisor | ✅ 19 settings, host detection | ✅ Config page | **Complete** |
| 13 | AI Query Optimizer | ✅ Gemini, OpenAI or built-in rules | ✅ On Queries and Plans, only when asked | **Complete**, not tried with real keys |
| — | Cost-Per-Query Estimator (§2.11) | — | — | **Removed** (2026-08-26) |
| — | Email Alerting | ✅ Nodemailer SMTP + HTML templates | ✅ SMTP config form + test button | **Complete** |
| — | Query Text Redaction | ⚠️ Sessions redacted, hints and alerts not | — | **Partial** |
| — | Plan-based Feature Gating | ⚠️ Not on replication, logs, pooler, config or AI routes | — | **Partial** |
| — | Test Suite | ✅ Vitest (522 unit tests, 199 integration tests) | ✅ Playwright (81 mocked, 27 full-stack) | **Complete** |

> [!IMPORTANT]
> Status here means the feature works end to end, not only that code exists. §13 explains each Partial, Broken or Not working entry.

---

## 13. Known Gaps & Technical Debt

Found by comparing this spec with commit `5683a7c`. The Slack endpoint, Stripe billing and onboarding wizard (failed after creating the database, and sent no login token), connection history over 1 hour, table growth forecasts, collection failing on long queries, unmasked cut-off values, writes through the read-only path, the public encryption key fallback, cross-organization access to alert feedback, alert rules, index recommendations, query plans, schema events and pooler stats, unusable invites, early-resolving 5-minute alerts, PagerDuty resolution, query stats from other databases, automatic plan captures, raw query text in hints and alerts, connection counts that missed other databases, silent alerts on a full server, unused alert thresholds, new databases without alerts, channels erased by saving a rule, one message per stuck session, query numbers that were all-time averages failed query collection on PostgreSQL 17, channel secrets sent to every member, log insights from other databases, checkpoint counts on PostgreSQL 17 PG Vitals' own queries on the Queries page, trial data deleted after 1 day and the setup wizard that lost the organization name are fixed. Paths are relative to `apps/collector/src/` unless noted.

### Security

| Gap | Location | Impact |
|-----|----------|--------|
| Channel secrets are stored unencrypted | `alert_rules.channels` | Whoever can read the app database can read them |
| SMTP certificates are not checked | `alerting/email-notifier.ts` | `rejectUnauthorized: false` |
| No rate limiting or schema validation | All routes | Validation is manual |

### Broken or Incomplete Features

| Gap | Location | Impact |
|-----|----------|--------|
| Invites send no email | `routes/org.ts` | Invited people only see the invite after signing in. The Team page gives a message to send them |
| Slack terminate button is never sent | `lib/slack-blocks.ts`, `alerting/notifier.ts` | Sending it to customers first needs a signing secret per organization and an ownership check |
| Rollups do not work | `collector/rollup-collector.ts`, `packages/db/drizzle/` | Nothing schedules them and no migration creates `metric_rollups` |
| `/pricing` is not a public route | `apps/web/src/middleware.ts` | Signed-out visitors are sent to sign-in |
| Plans use example values | `lib/explain-executor.ts` | `PREPARE` isn't read-only, so values that the user didn't type are made up. The page says so |
| Deleting a database leaves its PagerDuty incidents open | `routes/databases.ts` | No `resolve` event is sent |
| Alerts continue without a paid plan | `alerting/engine.ts` | Rules keep alerting after a trial ends or a plan is downgraded |
| Summary may be slow with many databases | `routes/summary.ts` | `db_health_snapshots` and `replication_snapshots` have no index by database and time |
| Two alert types never fire | `alerting/fingerprint.ts` | `invalid_indexes` and `checkpoint_sync_stall` have no emitter |
| Plan gates missing | Replication, logs, pooler, config and AI routes | Free orgs can use Pro features |

### Technical Debt

| Item | Location | Issue |
|------|----------|-------|
| `is_active` is a varchar | `packages/db/src/schema/organizations.ts` | Should be boolean |
| Three tables are never purged | `collector/retention.ts` | See §6.11 |

### Environment & Configuration Notes

| Note | Detail |
|------|--------|
| `.env` copies | Copy the root `.env` to `apps/collector/.env` and `packages/db/.env` for local development; Jenkins copies it to both apps and `packages/db` on deploy |
| No Dockerfile in repo | Production uses PM2, not containers |
