# PG Vitals — PostgreSQL Performance & Diagnostic Platform

<div align="center">

**Watches PostgreSQL databases, tells you when something goes wrong, and shows the session, query or setting behind it.**

[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-blue.svg)](https://www.typescriptlang.org/)
[![Next.js](https://img.shields.io/badge/Next.js-14-black.svg)](https://nextjs.org/)
[![Fastify](https://img.shields.io/badge/Fastify-v4-green.svg)](https://fastify.dev/)
[![TimescaleDB](https://img.shields.io/badge/TimescaleDB-PostgreSQL%2016-orange.svg)](https://www.timescale.com/)
[![Drizzle ORM](https://img.shields.io/badge/Drizzle_ORM-orange.svg)](https://orm.drizzle.team/)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

---

## ⚡ Highlights & Key Capabilities

- **🔴 Session Monitoring, Live and in the Past**: Connections, blocked sessions and the main problem with its cause and fix, now or at any moment on the time bar.
- **🔒 Blocking Sessions**: The session that blocks the others on top of a tree, with the SQL to end it.
- **⚡ Queries**: Their speed in any period, compared with just before, yesterday or last week.
- **💡 Indexes**: Missing, unused, redundant, invalid and bloated ones. HypoPG tests a new index without creating it.
- **🔍 Query Plans**: Tells you when PostgreSQL switches to a worse plan, and what changed.
- **🧹 Vacuum, Storage and Replication**: Dead rows, wasted space, transaction IDs, replicas that are behind and slots that keep WAL.
- **📡 Alerts**: Slack, PagerDuty, Microsoft Teams, email and signed webhooks, with one message per problem.
- **🛡️ Careful with Your Database**: Read-only transactions, at most two connections as a rule, encrypted addresses, and values removed from saved SQL.

---

## 🚀 Quick Start (in 3 Minutes)

### 1. Start Infrastructure
```bash
# Start TimescaleDB & Redis
docker compose up -d
```

### 2. Configure Environment & Migrate
```bash
# Copy and configure environment variables
cp .env.example .env

# Generate encryption key for database connection strings
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# (Paste the generated 64-char key into ENCRYPTION_KEY in .env)

# Propagate env and apply database migrations
cp .env apps/collector/.env && cp .env packages/db/.env
pnpm install
pnpm db:migrate
pnpm db:seed # (Optional) Seed sample data
```

### 3. Launch Development Servers
```bash
pnpm dev
```
- **Web Dashboard**: [http://localhost:3000](http://localhost:3000)
- **Collector API & OpenAPI Swagger Docs**: [http://localhost:3001/documentation](http://localhost:3001/documentation)

👉 *For full step-by-step instructions, see the [Quick Start Guide](docs/QUICK_START.md).*

---

## 📖 Documentation Directory

Explore the complete PG Vitals documentation suite:

| Document | Description |
| :--- | :--- |
| 🚀 **[Quick Start Guide](docs/QUICK_START.md)** | Step-by-step setup, Docker infrastructure, and initial database registration. |
| ❓ **[Frequently Asked Questions (FAQ)](docs/FAQ.md)** | Answers on architecture, overhead, security, supported cloud providers, and debugging. |
| 📚 **[Documentation Master Hub](docs/DOCUMENTATION.md)** | Central index of all guides, architecture docs, and technical references. |
| 📖 **[User Manual & Operations Guide](docs/USER_MANUAL.md)** | Deep dive into every feature: lock trees, index advisor, HypoPG, EXPLAIN regression diffs, and VACUUM health. |
| 🏗️ **[System Architecture](docs/ARCHITECTURE.md)** | Technical design: monorepo layout, TimescaleDB hypertables, BullMQ queues, and in-memory SSE broadcaster. |
| 🔌 **[API Reference](docs/API_REFERENCE.md)** | Fastify REST endpoints, SSE streams, payload schemas, and OpenAPI 3.1 documentation. |
| 🛡️ **[Read-Only User Setup Guide](READONLY_USER_SETUP.md)** | Copy-paste SQL scripts to create the `pgvitals_monitor` role on PostgreSQL 13 and newer. |
| 🔐 **[Clerk Authentication Setup](docs/clerk_auth_setup.md)** | Guide for enabling Clerk multi-tenant authentication, organizations, and user roles. |
| 🚢 **[Production Deployment Guide](deployment_guide.md)** | Comprehensive production guide for Linux/PM2, Nginx reverse proxy, and Jenkins CI/CD pipeline. |

---

## 🛠️ Monorepo Structure & Commands

```text
pgvitals/
├── apps/
│   ├── collector/     # Fastify diagnostic collector, rules engine & SSE broadcaster (port 3001)
│   └── web/           # Next.js 14 Web Dashboard (port 3000)
├── packages/
│   └── db/            # Drizzle ORM schema, TimescaleDB migrations & seeders
├── docs/              # Comprehensive guides (Quick Start, FAQ, User Manual, Architecture)
└── specs/             # Product specifications & test plans
```

### Essential CLI Commands

```bash
pnpm dev              # Run collector and web dashboard in parallel
pnpm dev:collector    # Run Fastify collector only
pnpm dev:web          # Run Next.js dashboard only
pnpm db:generate      # Generate Drizzle migration files
pnpm db:migrate       # Apply pending database migrations
pnpm db:seed          # Seed database with sample development data
pnpm build            # Build all packages for production
pnpm typecheck        # Run TypeScript typechecks across the monorepo
pnpm test             # Run unit and integration tests with Vitest
pnpm lint             # Run ESLint across all packages
```

---

## 🔒 Security & Privacy

- **Read-only**: Checks run in read-only transactions, and PG Vitals gives up on one after 15 seconds at the latest.
- **Encrypted addresses**: Connection strings are encrypted with AES-256-GCM before they are saved.
- **Values removed from SQL**: `pg_stat_statements` replaces them, and PG Vitals does it for running queries, as far as it recognizes them.

---

## 📄 License

This project is licensed under the MIT License.
