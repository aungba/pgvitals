# PG Vitals — Quick Start Guide

Welcome to **PG Vitals**! This guide walks you through connecting your PostgreSQL database to PG Vitals SaaS, verifying read-only permissions, and exploring live diagnostic vitals in minutes.

---

## ⚡ 3-Step Setup Overview

```mermaid
flowchart LR
    Step1["1. Create Read-Only User\n(Target Database)"] --> Step2["2. Register in Dashboard\n(Paste Connection URI)"]
    Step2 --> Step3["3. Gain Live Vitals\n(Locks, Queries, Bloat, Alerts)"]
```

---

## Step 1: Create a Read-Only Monitoring User

Run this in the database to monitor, as an administrator (e.g. `postgres`). It works on every supported version:

```sql
-- Run this as an administrator, in the database to monitor
CREATE ROLE pgvitals_monitor WITH LOGIN PASSWORD 'choose_a_strong_password';
GRANT CONNECT ON DATABASE your_database TO pgvitals_monitor;

-- See sessions, locks and statistics
GRANT pg_monitor TO pgvitals_monitor;

-- Collect the speed of queries
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- Optional: show query plans. Repeat for each schema with tables
GRANT USAGE ON SCHEMA public TO pgvitals_monitor;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO pgvitals_monitor;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO pgvitals_monitor;

-- Optional: test an index without creating it
CREATE EXTENSION IF NOT EXISTS hypopg;
```

- `pg_stat_statements` must also be listed in `shared_preload_libraries`, which needs a restart. Managed databases have a setting for it.
- **Access to tables is your choice.** PG Vitals reads PostgreSQL's statistics. PostgreSQL only shows the plan of a query to a user who may read its tables, so without `GRANT SELECT` the Plans page stays empty.

---

## Step 2: Register Database in the PG Vitals Dashboard

1. Sign in to your PG Vitals dashboard at **[https://pgvitals.dev](https://pgvitals.dev)** (or your local dashboard).
2. Click **Add database** on All databases, or go to `/databases/new`. Owners and admins can do this.
3. Enter a name (e.g. `orders-prod`), the environment and the address:
   ```text
   postgresql://pgvitals_monitor:choose_a_strong_password@db.example.com:5432/your_database?sslmode=require
   ```
4. Click **Test the connection**. It shows the version, the connection limit, and what works with this user. For what doesn't, it gives the SQL.
5. Click **Add database**. The database opens, with a link to set up notifications.

---

## Step 3: Explore Live Vitals & Actionable Insights

Once registered, your dashboard begins streaming live telemetry:

| Feature | Location | What You'll See |
| :--- | :--- | :--- |
| **Live Sessions & Lock Trees** | `/databases/[id]` | What is wrong with its cause and the SQL that helps, who holds the connections, which session blocks others, and any moment before. |
| **Incidents** | `/databases/[id]/incidents` | Problems that belong together, their likely cause with the evidence, what changed first, SQL to copy, and your team's notes. |
| **Hints** | `/databases/[id]/hints` | What 8 rules noticed in a period, such as blocked sessions, open transactions and services that hold most connections: one row per problem. |
| **Query Performance & P95/P99** | `/databases/[id]/queries` | Statement-aware advice for INSERT/UPDATE/DELETE/SELECT, covering index recommendations (`INCLUDE`), disk spill warnings (`work_mem`), and I/O stall classification. |
| **Indexes** | `/databases/[id]/indexes` | Missing, unused, redundant, invalid and bloated indexes with the SQL to fix them, and a HypoPG test before you create one. |
| **Plans** | `/databases/[id]/plans` | Saved plans of each query, what changed when one got worse, and the cost of each step. |
| **Config** | `/databases/[id]/config` | PostgreSQL settings that suit your server, in the form your host needs. |
| **VACUUM & Storage Health** | `/databases/[id]/health` | Dead tuple ratios, XID wraparound emergency headroom, HOT update efficiency tuning (`fillfactor = 85`), and autovacuum worker starvation detection. |
| **Alerts & Slack ChatOps** | `/databases/[id]/alerts` | Configure Slack webhooks, PagerDuty Events v2, Teams, or Email, with interactive in-channel ⚡ Terminate Blocker actions. |

---

## Next Steps

- 📖 Read the full [End User Manual & Operational Guide](USER_MANUAL.md)
- ❓ Check out the [Frequently Asked Questions (FAQ)](FAQ.md)
- 🚢 Review the [Production Deployment Guide](../deployment_guide.md)
