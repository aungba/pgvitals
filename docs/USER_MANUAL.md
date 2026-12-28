# PG Vitals — End User Manual & Operational Guide

Welcome to the **PG Vitals User Manual**. This guide provides complete documentation on how to navigate, interpret, and resolve PostgreSQL performance bottlenecks using PG Vitals.

---

## Table of Contents

1. [Quick Start & Onboarding](#1-quick-start--onboarding)
2. [Live Connection & Session Monitoring](#2-live-connection--session-monitoring)
3. [Query Performance & Optimization Engine](#3-query-performance--optimization-engine)
4. [Index Advisor & HypoPG Simulation](#4-index-advisor--hypopg-simulation)
5. [Plan Regression & EXPLAIN Visualizer](#5-plan-regression--explain-visualizer)
6. [VACUUM Health, Bloat & Storage Management](#6-vacuum-health-bloat--storage-management)
7. [Server Events, Deadlocks & Replication](#7-server-events-deadlocks--replication)
8. [Connection Pooler & PgBouncer Monitoring](#8-connection-pooler--pgbouncer-monitoring)
9. [Schema Changes](#9-schema-changes)
10. [Alerts & Multi-Channel Integrations](#10-alerts--multi-channel-integrations)
11. [Tail Latencies (P95/P99) & Storage I/O Diagnostics](#11-tail-latencies-p95p99--storage-io-diagnostics)
12. [Autovacuum Starvation & Worker Contention Sentinel](#12-autovacuum-starvation--worker-contention-sentinel)
13. [Remote Remediation & Slack ChatOps](#13-remote-remediation--slack-chatops)
14. [Production DBA Sentinel Suite](#14-production-dba-sentinel-suite)
15. [Incidents & Root Causes](#15-incidents--root-causes)
16. [Teams, Roles & Subscription Billing](#16-teams-roles--subscription-billing)
17. [Developer API & Interactive OpenAPI Explorer](#17-developer-api--interactive-openapi-explorer)
18. [UI/UX Navigation & Usability Enhancements](#18-uiux-navigation--usability-enhancements)

---

## 1. Quick Start & Onboarding

### 1.1 Read-Only Permissions Setup
PG Vitals connects with its own PostgreSQL user. The page to add a database shows this SQL, and you choose the optional parts:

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

PostgreSQL only shows the plan of a query to a user who may read its tables. Without that right everything else works, and Plans stays empty.

### 1.2 Adding a Database
Located at: `/databases/new`. The old address `/onboarding` leads here. Owners and admins can add databases.

1. Enter a name, the environment and the address (e.g. `postgresql://pgvitals_monitor:pass@db.example.com:5432/production?sslmode=require`). It is hidden like a password, stored encrypted and not shown again.
2. Click **Test the connection**. You see the version, the connection limit, and whether sessions, query speed and index tests will work. If something doesn't, you get the SQL for it. If the connection fails, the page says why.
3. Click **Add database**. After a failed test, **Add it anyway** saves it, and PG Vitals keeps trying to connect.
4. The database opens, with a link to set up notifications.

---

## 2. Live Connection & Session Monitoring

Located at: `/databases/[id]`

### 2.1 What the page shows
- **What is wrong**, the most serious first: what PG Vitals saw, where, why, and the SQL that helps.
- **Connections** to the whole server, compared with `max_connections`. PG Vitals warns from 80%. While you use less than a quarter of the limit, the chart is drawn up to your highest value instead, and says so.
- **Worth a look**: a high share of rolled back transactions in the last hour. It is no problem by itself, so it sends no message.
- **Sessions that wait**: a tree with the session that blocks the others on top.
- **Who holds the connections**: by service, user or client, with how many are active, idle or have an open transaction.
- **Sessions**: first those worth a look. Open one for its full statement and the SQL to end it.

Connections and sessions are checked every 10 seconds. When nothing is wrong, the page links to the last incident of the past week.

### 2.2 Going back in time
- The time bar shows the connections of the chosen period, with a mark for each alert. Click it to see that moment on the whole page.
- If PG Vitals has watched the database for less than the chosen period, the charts start at the first check: "Since 19:25".
- The moment is part of the address, so you can send the link to someone.
- Return to live before you run SQL: the session may be gone by now.

### 2.3 When sessions block each other
Look at the top of the tree. Often it is a transaction that was left open. Check what it is, then run the SQL yourself. It ends the session and undoes what it hasn't committed:
```sql
SELECT pg_terminate_backend(12345);
```

---

## 3. Query Performance & Optimization Engine

Located at: `/databases/[id]/queries`

### 3.1 Finding what got slower
- Choose a period and what to compare it with: just before, the same time yesterday, or last week.
- **Slower** means that the average time rose by 30% or more. **More calls** and **New** point to the application instead.
- **Database time** is the share of all time spent on queries. **Added/min** shows which queries put the most new work on the database.
- The bars compare each query with the heaviest one in the list. The small line shows the average time over the period, once there are six points.
- Long column lists are shortened to `(…)`. Similar statements also show **rows per call**, or the start of the query ID, such as `#520158`. Enter that ID in the search to find the query again.
- **Disk spill** is data that didn't fit into `work_mem`.
- **Suggestions** say what to change about the heaviest queries of the last 24 hours, for example an index to test, or many small inserts to combine. They start after 30 minutes of data, and there are 10 at most.
- A suggested index is worth a test, not a promise. **Test this index** compares the estimated cost with and without it, and creates nothing. This needs the extension HypoPG.
- A dismissed suggestion doesn't come back while its reason stays the same.

### 3.2 When an index is suggested
All of these must be true for the last 24 hours:
- Each call reads much more than it returns: at least 100 pages, and 20 for each row.
- The query reads one table with at least 10,000 rows. For joins, `OR` and `WITH`, look at the plan or use **Get advice**.
- No index has these columns yet.

```sql
CREATE INDEX CONCURRENTLY ON public.orders (customer_id, status);
```

`CONCURRENTLY` lets others write to the table while the index is built. Every write has to update the new index too, so test it first.

---

## 4. Index Advisor & HypoPG Simulation

Located at: `/databases/[id]/indexes`

### 4.1 The table
- All advice is in one table, with the size of the index, the reason and the SQL. The largest gain is first, and advice with a low impact is folded behind one line. Click a number above the table to see only that kind.
- Each index has one row. If one is unused and also bloated, only "Not used" shows, because dropping it solves both. Dismiss it to see "Bloated" instead.
- Search by table or index, or filter by kind and impact. **Check now** looks again at once; otherwise it happens every 5 minutes.
- Advice disappears when you have followed it. Dismissed advice stays dismissed until you bring it back.

### 4.2 The five kinds
| Kind | Meaning |
|---|---|
| Missing | A large table is often read in full, and a recorded query shows which index would help |
| Unused | Nothing read the index since the statistics were reset. If you have replicas, check them too: their reads aren't counted here |
| Redundant | Another index does everything this one does |
| Invalid | A `CREATE INDEX CONCURRENTLY` failed and left it behind |
| Bloated | Over 30% and over 10 MB of it is probably empty |

All SQL uses `CONCURRENTLY`, so writes go on while it runs.

### 4.3 Test an index first
With the `hypopg` extension, a missing index can be tested without creating it. The test uses the query that needs the index, and shows its estimated cost before and after.

---

## 5. Plan Regression & EXPLAIN Visualizer

Located at: `/databases/[id]/plans`

### 5.1 When a plan gets worse
PG Vitals saves the plans of your busiest queries every 5 minutes and compares them. It alerts when:
- the estimated cost rises by 30% (warning) or 100% (critical),
- a table that was read through an index is now read in full,
- a hash or merge join becomes a nested loop over many rows.

The page then compares the plan with the last good one, says what changed, and gives the SQL that helps, often `ANALYZE` for one table.

### 5.2 Reading a plan
- **What changed** compares two saved plans: how each table is read, the index, rows and cost.
- **Tree** and **List** show each step with its own cost, without the steps below it.
- **JSON** is the plan as PostgreSQL gives it.

### 5.3 More plans
- **Save a plan now** runs `EXPLAIN`, never the query itself. For a query with `$1`, type real values for a realistic plan. Without them, PG Vitals makes values up and says so.
- **Paste a plan** shows the output of `EXPLAIN (FORMAT JSON)`. It isn't sent anywhere.

### 5.4 Advice for a query
**Get advice** on the Queries and Plans pages explains a query and suggests changes. If an AI is set up on your server, the page names it, and sends the SQL and plan only when you press the button. The built-in rules work without it.

---

## 6. VACUUM Health, Bloat & Storage Management

Located at: `/databases/[id]/health`

### 6.1 What needs attention
- The page starts with a list of what is wrong, the most serious first, with a link to the details. If a part couldn't be checked, the list says which.
- The numbers below it count the last 24 hours. The cache hit counts since PostgreSQL's statistics were last reset.

### 6.2 Vacuum
- **Dead rows by table**: a table needs a vacuum when 20% or more of its rows are dead, and at least 1,000 of them. Days since the last vacuum don't matter: a table that nobody changes needs none.
- Click a table for its sizes, vacuum times and the SQL that helps. A normal vacuum doesn't block reads or writes:
  ```sql
  VACUUM (ANALYZE) "public"."orders";
  ```
- **Empty, about** is an estimate from the average row size. Giving that space back to the disk needs `VACUUM FULL`, which blocks the table, or the extension `pg_repack`.
- **HOT updates** don't change the indexes, so they are cheaper. Tables with few of them get a `fillfactor` tip.
- **Oldest transaction IDs**: PostgreSQL stops writing when an ID gets 2.1 billion transactions old. Autovacuum normally renews a table at 200 million (`autovacuum_freeze_max_age`), so ages up to there are normal. PG Vitals warns from 500 million.

### 6.3 Storage
- Size of each table and its indexes, growth per day over the last 7 days, and how much is read from memory. Sizes are measured once an hour.
- PG Vitals can't see how large the disk is, so it doesn't say when it will be full.

### 6.4 Checkpoints and WAL
- **Checkpoints**: "early" ones started because WAL reached `max_wal_size`, or because something asked for them.
- **WAL archiving** shows "Failing" while the newest attempt failed. The reason is in PostgreSQL's log.

---

## 7. Server Events, Deadlocks & Replication

Located at: `/databases/[id]/logs` and `/databases/[id]/health` (Replication tab)

### 7.1 Server Events
- Shows deadlocks, rollbacks, queries canceled on a replica and temp files of the chosen period, as totals, a chart and a list of events.
- Read from PostgreSQL's counters every 5 minutes. PG Vitals doesn't read the server's log files. The first numbers need two checks.
- Pale bars mean that PG Vitals didn't check at that time, for example because it was stopped. The next check shows how many there were, but not when, so they are spread evenly.
- Checks in a row that saw the same become one event. Its details say why it happens, what to do, and link to that moment and the queries around it.
- **Rollbacks** are judged by their share of all transactions. From 10% (and 50 rollbacks in 5 minutes) they are a warning. They are critical only when the share is at least three times what it usually was in the last 24 hours. Some services roll back on purpose, so a share that stays the same for days is often normal.
- The statements of a deadlock are only in PostgreSQL's own log.

### 7.2 Replicas
- Shows the replicas that were connected at the last check, how far each one is behind, and the last 24 hours. A replica that is gone isn't listed. Backup tools that only store WAL, such as `pg_receivewal` and Barman, are measured by what they have written.

### 7.3 Replication slots
- A slot keeps WAL on disk until its replica or consumer has read it. Without a reader, it grows until the disk is full.
- PG Vitals warns when a slot has no reader, or keeps 250 MB or more.
- For a slot without a reader, its details have the SQL to drop it. Do this only if the replica or consumer is never needed again: it can't be undone.
  ```sql
  SELECT pg_drop_replication_slot('debezium_cdc');
  ```

---

## 8. Connection Pooler & PgBouncer Monitoring

Located at: `/databases/[id]/pooler`

### 8.1 Setting it up
- Add a user for PG Vitals to `stats_users` in `pgbouncer.ini` and to its user list, and reload PgBouncer.
- An owner or admin enters the address of the admin console, which ends in `/pgbouncer`: `postgresql://user:password@host:6432/pgbouncer`. "Test" tries it, "Save" tries it and stores it encrypted. It isn't shown again.
- The page then shows how many clients wait, the longest wait, and every pool with its database and user. PgBouncer is read every 5 minutes, so short waits can be missed.
- To be told about waiting clients, turn on the alert **Pool Exhaustion**.
- Only PgBouncer can be read. RDS Proxy has no such console.

### 8.2 Safe ORM Configuration & Tuning
- When running in **Transaction Mode**, configure your ORMs (e.g. Prisma, TypeORM, Hibernate) with `pgbouncer=true` or disable prepared statement caching to avoid duplicate prepared statement collisions across shared sessions.
- Recommended baseline configuration for high-concurrency workloads:
  ```ini
  [databases]
  mydb = host=127.0.0.1 port=5432 dbname=mydb pool_mode=transaction

  [pgbouncer]
  max_client_conn = 2000
  default_pool_size = 50
  reserve_pool_size = 10
  reserve_pool_timeout = 5
  ```

---

## 9. Schema Changes

Located at: `/databases/[id]/schema`

- Lists tables, columns and indexes that were created, dropped or changed, by day, with search and a type filter.
- For a changed column type or index definition, shows what it was before.
- The schema is compared every 5 minutes, so a change can be up to 5 minutes older than the time shown.

---

## 10. Alerts & Multi-Channel Integrations

Located at: `/databases/[id]/alerts`

### 10.1 Supported Notification Channels
- **Slack**, **Microsoft Teams**: messages with what was seen, the likely cause and a link to the incident.
- **Email (SMTP)**: the same as an HTML email.
- **PagerDuty**: one incident for problems that belong together (Events API v2), closed when they are gone.
- **Webhook**: JSON POST, signed with HMAC-SHA256 when a secret is set.

Each channel has its own test and can be switched off without losing its settings. Saved addresses, keys and passwords are never shown again; leave a field empty to keep what is saved. Only owners and admins can change rules and channels.

### 10.2 Built-In Alert Rules

| Alert | Fires when |
|---|---|
| Connection Exhaustion | The server uses a share of `max_connections`, or refuses new connections |
| Connection Hog | One application uses a share of `max_connections` |
| Idle in Transaction | A session leaves a transaction open for too long |
| Blocking Chain | A query waits for another transaction for too long |
| Lock Queue | One session blocks several others |
| Monitoring Failure | PG Vitals can't read the database several times in a row |
| Plan Regression | A query switches to a plan that costs over 30% more, or loses an index. With the same plan, only if the query also got slower |
| Replication Lag | A replica is too far behind, or stops copying |
| WAL Retention | A replication slot keeps too much WAL |
| Stalled Replication Slot (off by default) | A replication slot has no reader |
| Connection Spike (off by default) | Connections grow quickly between two checks, by at least 10 and 2% of the limit |
| CPU Pressure (off by default) | Queries need more CPU cores than there are |
| Pool Exhaustion (off by default) | Clients wait for a connection from PgBouncer |

### 10.3 When Messages Are Sent
Problems that affect each other are one **incident**: open transactions, blocking, connections, CPU and PgBouncer. Each query with a worse plan, each replica or slot, and a database that can't be reached has its own.

- One message when an incident raises its first alert, with the likely cause if the data shows one.
- Another when it changes from warning to critical, or as a reminder after the cooldown (15 minutes by default). Acknowledging the incident stops reminders.
- An incident ends when its problems are gone for 5 minutes, or at the next check for those checked every 5 minutes. If they are back sooner, it goes on without a new message.
- Problems whose alert is off never send a message.

### 10.4 History
- Open alerts are listed first, then those of the chosen period that are over, with how long they lasted: from the first check that saw the problem to the last one. "One check" means that the next one no longer saw it.
- An alert's details show the cause, what was measured, the fix, and links to that moment and the queries around it.

---

## 11. Tail Latencies (P95/P99) & Storage I/O Diagnostics

Located at: `/databases/[id]/queries` (Percentiles & I/O tabs)

### 11.1 Directional Percentile Estimation ($P_{50}, P_{95}, P_{99}$)
- PG Vitals models continuous log-normal query latency distributions bounded by $[min, max]$ from `pg_stat_statements`.
- **Variance Ratio**: Computes $(max - mean) / mean$ to highlight queries with extreme tail spikes.
- **High Variance Flag**: Instantly tags queries with $> 10\times$ variance spikes and $max > 500$ms.

### 11.2 Disk vs. CPU Bottleneck Classification (`track_io_timing`)
- Checks `track_io_timing` in PostgreSQL engine settings.
- If enabled, measures block read and write times per query (`blk_read_time` + `blk_write_time`).
- **I/O Stall Detection**: Flags queries spending $\ge 45\%$ of total execution time waiting on storage disk reads/writes with actionable remediation advice (e.g. creating indexes to replace sequential disk scans or provisioning higher AWS EBS IOPS).

---

## 12. Autovacuum Starvation & Worker Contention Sentinel

Located at: `/databases/[id]/health` (Vacuum tab)

- **Workers**: how many of the `autovacuum_max_workers` are busy, with which table, and for how long. The monitoring user needs the role `pg_monitor` to see them.
- **Waiting tables**: those with more dead rows than the limit at which autovacuum starts, with that limit. It is 50 rows plus 20% of the table, unless the server or the table has its own settings.
- If all workers are busy while tables wait, more workers or a higher `autovacuum_vacuum_cost_limit` help. A lower `autovacuum_vacuum_scale_factor` makes it start earlier for one table.

---

## 13. Remote Remediation & Slack ChatOps

### 13.1 Safe Session Cancellation API
- **Endpoint**: `POST /api/databases/:id/sessions/:pid/terminate`
- **Role Requirement**: Requires `admin` or `owner` privileges within the organization.
- Executes `SELECT pg_terminate_backend(pid)` to abort rogue blocking queries or orphan connections.

### 13.2 Interactive Slack Alerts & In-Channel Resolution
- When a blocking chain exceeds the 30-second threshold, PG Vitals sends an interactive Block Kit card to Slack.
- **Terminate Blocker Action**: Authorized team members can click **⚡ Terminate Blocker** with confirmation dialog.
- Validates `X-Slack-Signature` HMAC tokens and updates the Slack alert card in real-time with the acting operator's handle.

---

## 14. Production DBA Sentinel Suite

Summary of automated protections operating across polling cycles:

| Sentinel Guard | Source View | Detection Metric | Remediation |
| :--- | :--- | :--- | :--- |
| **Replication Slot Sentinel** | `pg_replication_slots` | Inactive slot or $\ge 250\text{MB}$ WAL retention | `SELECT pg_drop_replication_slot('slot_name');` |
| **Invalid Index Detector** | `pg_index` | `indisvalid = false` | `DROP INDEX CONCURRENTLY IF EXISTS "idx_name";` |
| **Redundant Index Detector** | `pg_index` (`indkey`) | Leading column prefix overlap on same table | `DROP INDEX CONCURRENTLY IF EXISTS "idx_name";` |
| **B-Tree Index Bloat Advisor** | `pg_class`, `pg_am`, `pg_stats` | Page bloat $> 30\%$ and bloat bytes $> 10\text{MB}$ | `REINDEX INDEX CONCURRENTLY "idx_name";` |
| **Cascading Lock Queue Storm** | `pg_locks`, `pg_stat_activity` | Root blocker session blocking $\ge 2$ queries | `SELECT pg_terminate_backend(root_pid);` |
| **HOT Update Tuner** | `pg_stat_user_tables` | `hot_update_ratio < 60%` on write-heavy tables | `ALTER TABLE ... SET (fillfactor = 85);` |
| **Checkpoint Sync & WAL Velocity** | `pg_stat_bgwriter`, `pg_stat_archiver` | Sync time $> 30\text{s}$ or failed archive $> 0$ | Investigate fsync IOPS / storage archive path |

---

## 15. Incidents & Root Causes

### 15.1 The Incidents page
Located at: `/databases/[id]/incidents`. Problems that affect each other are one incident ([10.3](#103-when-messages-are-sent)). You also get here from a problem on Now or All databases, from an alert, and from every message.

- **The list** has open incidents first, then those that ended in the chosen period.
- **Likely cause** says why it happened and how strong the evidence is, what to do now, and what to do later so that it doesn't come back. If the evidence doesn't fit one cause, it says "No clear cause" and shows what changed first.
- **What changed, in order** has one row of bars for each number, with its value before. Drag across the chart, or use the arrow keys, to compare any moment. **Open the sessions** shows that moment on Now.
- **Causes we checked** lists the evidence for and against each one, and what is unknown.
- **Take this incident** tells your team that you are on it, and stops reminders. You still get a message if it gets worse.
- **Activity and notes** has what happened, who got a message, and what your team wrote. You can delete your own notes; owners and admins can delete all.
- **Copy report** copies the whole incident as Markdown, for a ticket or a review.

PG Vitals can't see new releases, your server's CPU and disk, or PostgreSQL's logs. The page says which of these could matter. Write it down as a note if you know.

Check the SQL before you run it: ending a session undoes what it hasn't committed.

### 15.2 Automated Root Cause Detection Rules
PG Vitals continuously evaluates 8 heuristic diagnostic rules during every collection cycle:
- **Idle in Transaction (`idle_in_transaction_long`)**: Surfaces sessions holding idle transactions $> 300\text{s}$.
- **Connection Hog (`connection_hog`)**: Detects a single client application consuming $> 70\%$ of available connections.
- **Blocking Lock Chain (`blocking_chain_long`)**: Pinpoints active transactions waiting on locks $> 30\text{s}$ with blocker PID and query.
- **Connection Exhaustion (`connection_exhaustion`)**: Flags when total connections surpass $80\%$ of `max_connections`.
- **Connection Spike (`connection_spike`)**: At least 50% more connections than at the check before, and at least 10 and 2% of `max_connections` more.
- **Lock Contention Storm (`micro_query_lock_storm`)**: At least 3 sessions run the same write and wait for a lock. Critical from 10. Sessions that only run it at the same time are normal.
- **Lock Queue Storm (`lock_queue_storm`)**: Alerts on cascading lock queues ($\ge 2$ sessions queued behind a root blocker).
- **CPU Pressure (`cpu_pressure`)**: More queries run than the server has CPU cores, over 6 checks. Enter the cores on the Alerts page to turn it on.

### 15.3 The Hints page
Located at: `/databases/[id]/hints`. It keeps everything that the rules noticed, also what was too short for an incident.
- Choose a period, a severity, or search for a service, SQL or session.
- Each problem is one row with when it was first and last seen, however many checks noticed it.
- A row opens the cause, the measurements, the SQL that helps, and a link to that moment on Now.
- **Save as CSV** and **JSON** save what you see, for a report.

### 15.4 Settings that suit your server
Located at: `/databases/[id]/config`

- The page shows your current settings. PostgreSQL can't say how much memory its server has, so advice starts after you enter it.
- Your own server gets `ALTER SYSTEM` or `postgresql.conf`. For RDS, Azure and DigitalOcean it lists the values for their settings page.
- Changes that can do harm are off until you tick them, with the risk explained.

---

## 16. Teams, Roles & Subscription Billing

Located at: `/settings/team` and `/settings/billing`

### 16.1 Roles
- **Owner**: everything, including billing, roles, and deleting databases.
- **Admin**: adds databases, changes alerts and other settings, invites and removes people. Can't change roles or billing.
- **Member**: sees everything, changes nothing.

### 16.2 People and invitations
- Enter an email address and a role, and click **Invite**. PG Vitals sends **no email**: copy the message it shows and send it yourself.
- The person signs in or signs up with that address and accepts the invitation in the app. Until then they are listed as **Invited**, and you can copy the message again or cancel the invitation.
- Removing someone takes effect at once.

### 16.3 Subscription Tiers
- **Free ($0)**: 1 Monitored Database, 1 User Seat, 24-hour telemetry retention.
- **Pro ($39/mo or $31/mo annual)**: Up to 5 Databases, 3 Seats, 30-day retention, Index Advisor, VACUUM Bloat Sentinel, Slack/Email alerts.
- **Team ($149/mo or $119/mo annual)**: Up to 20 Databases, Unlimited Seats, 90-day retention, Multi-environment grouping, Log Insights, Slack ChatOps, Priority SLA.

---

## 17. Developer API & Interactive OpenAPI Explorer

PG Vitals exposes a fully documented REST and Server-Sent Events API powered by Fastify and OpenAPI 3.1.

### 17.1 Interactive Documentation Portal
- **Swagger UI**: Visit `http://localhost:3001/documentation` (or your production collector URL) to explore and test endpoints interactively.
- **OpenAPI 3.1 Spec**: Available in JSON format at `/openapi.json` for client SDK generation.

### 17.2 Key Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/databases/:id/overview` | Returns latest connection utilization, active sessions, and database health metrics. |
| `GET` | `/api/databases/:id/live-sessions` | Server-Sent Events (SSE) stream pushing real-time active sessions and lock events. |
| `GET` | `/api/databases/:id/rollups` | **Not available yet**: answers with an error. Use `/snapshots` for past numbers. |
| `GET` | `/api/databases/:id/queries` | Queries `pg_stat_statements` delta metrics with P95/P99 latency calculations. |
| `GET` | `/api/databases/:id/indexes` | Lists unused, duplicate, invalid (`indisvalid = false`), and bloat-affected indexes. |
| `GET` | `/api/databases/:id/health` | Latest health numbers, 24 hours of them, and what was counted in those 24 hours. |

### 17.3 Target Database Connection Pooling & Safety
- **LRU Client Pool**: The collector caches target database connections with automatic 3-minute idle eviction to minimize connection churn on monitored instances.
- **Session Read-Only Enforcement**: All diagnostic queries execute with `default_transaction_read_only = on` and query timeout safeguards, guaranteeing non-intrusive monitoring.

### 17.4 High-Throughput Session Broadcasting & Storage Optimization
- **In-Memory Pub/Sub Hub**: Real-time SSE streaming utilizes a centralized `sessionBroadcaster` event hub, ensuring $O(1)$ database query overhead regardless of how many client dashboard tabs are open.
- **Storage Bloat Elimination**: Omits redundant session JSON payloads from `snapshots.rawPayload`, preventing WAL write amplification and disk bloat on high-frequency collection intervals.
- **Chunked Bulk Ingestion**: Ingests snapshot sessions in safe batches of 250 rows to maintain low memory footprints and stay well below PostgreSQL parameter boundaries.

### 17.5 Security, Secret Encryption & Query Redaction
- **Strict Production CORS**: Enforces strict origin validation in production environments, matching against configured `ALLOWED_ORIGINS` and `DASHBOARD_BASE_URL`.
- **Encrypted addresses**: Connection strings are encrypted with AES-256-GCM (`v1:iv:authTag:ciphertext`), with the key in `ENCRYPTION_KEY`.
- **PII & Comment Sanitization**: SQL text sanitization redacts sensitive credentials in comments (`-- password=...`, `/* token: ... */`), nested JSON payloads, and array literals before storage.

---

## 18. UI/UX Navigation & Usability Enhancements

### 18.1 Sticky Sub-Navigation Bar
- The database navigation tab bar (`Overview`, `Hints`, `Queries`, `Indexes`, `Health`, `Alerts`, `Logs`, `Plans`, `Schema`, `Pooler`) is permanently pinned to the top of the viewport with a blurred glassmorphic surface (`backdrop-filter: blur(16px)`).
- Subpage switching is immediately accessible regardless of how far down a table or timeline you scroll.

### 18.2 Sticky Table Headers
- Long tabular data views (`Active Sessions`, `Query Performance`, `Table Bloat Stats`, `Log Insights`) pin column headers to the top of their scrollable containers.
- Column headers remain visible when sorting or inspecting hundreds of active connections or table bloat records.

### 18.3 Quick Return-to-Top Floating Button
- A floating `↑ Top` button appears in the bottom-right corner when scrolled past 350px, providing instant smooth scrolling back to high-level metric cards and performance charts.

### 18.4 Universal Number Formatting
- Every metric, table count, vacuum frequency, and chart coordinate renders with standardized locale formatting (`1,234,567`) for readability across large database instances.




