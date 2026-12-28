# PG Vitals — UAT Test Plan

> **Version:** 1.0 | **Date:** 2026-08-05
> **Environment:** UAT (pre-production)
> **Tester:** _______________

> Cases marked "Automated" are covered by `pnpm test:e2e:full` (tests in `apps/web/e2e-fullstack/`).

---

## 1. UAT Environment Setup

### 1.1 Test Accounts & Organizations

Create these test entities before starting:

| # | Organization | Plan | Owner Email | Purpose |
|---|-------------|------|-------------|---------|
| 1 | **Acme Corp** | `pro` | `admin@acme-test.com` | Primary testing — full feature access |
| 2 | **StartupX** | `free` | `dev@startupx-test.com` | Free tier — verify retention limits + feature gating |
| 3 | **BigTeam Inc** | `team` | `lead@bigteam-test.com` | Team tier — multi-member + 90-day retention |

### 1.2 Test Team Members (BigTeam Inc)

| # | Email | Role | Purpose |
|---|-------|------|---------|
| 1 | `lead@bigteam-test.com` | `owner` | Full access — can manage members, billing |
| 2 | `alice@bigteam-test.com` | `admin` | Admin access — can manage databases, alerts |
| 3 | `bob@bigteam-test.com` | `member` | Read-only access — can view dashboards |

### 1.3 Test Databases to Monitor

| # | DB Name | Environment | Connection | Purpose |
|---|---------|------------|------------|---------|
| 1 | **UAT-Primary** | `production` | Local TimescaleDB (self-monitoring) | Main test target |
| 2 | **UAT-Staging** | `staging` | Same DB, different name | Multi-env testing |
| 3 | **Fake-DB** | `production` | Invalid connection string | Error handling test |

### 1.4 Seed the UAT Data

Run this SQL after `pnpm db:migrate` to create the test accounts:

```bash
# Option 1: Use the built-in seed (creates 1 org + 1 user + 1 DB)
pnpm db:seed

# Option 2: Create the full UAT dataset via API after starting the app
# (see Section 2 — TC-001 through TC-003)
```

---

## 2. Test Cases

### Legend

| Status | Meaning |
|--------|---------|
| ⬜ | Not tested |
| ✅ | Passed |
| ❌ | Failed |
| ⚠️ | Passed with issues |

---

### Module 1: Database Registration & Management

| ID | Test Case | Steps | Expected Result | Status | Notes |
|----|-----------|-------|----------------|--------|-------|
| TC-001 | Register a valid database | 1. Go to `/databases/new`<br>2. Enter name: "UAT-Primary"<br>3. Paste valid connection string<br>4. Select environment: production<br>5. Click "Test the connection", then "Add database" | The database opens and is listed on All databases; the collector starts polling within 10s | ⬜ | Automated: `monitoring.spec.ts` |
| TC-002 | Register with invalid connection | 1. Go to `/databases/new`<br>2. Enter an address that doesn't work<br>3. Click "Test the connection" | The cause is shown, database NOT created | ⬜ | Automated: `onboarding.spec.ts` |
| TC-003 | Register second database | 1. Add "UAT-Staging" with staging environment | Both databases show on dashboard with different environment badges | ⬜ | |
| TC-004 | Delete a database | 1. Delete "Fake-DB"<br>2. Confirm deletion | Database removed from dashboard, all associated data purged | ⬜ | Automated: `monitoring.spec.ts` |
| TC-005 | Connection string encryption | 1. Register a DB<br>2. Query `monitored_databases` table directly | `connection_string_encrypted` is in `iv:authTag:ciphertext` format, NOT plaintext | ⬜ | |

---

### Module 2: Dashboard & Real-Time Monitoring

| ID | Test Case | Steps | Expected Result | Status | Notes |
|----|-----------|-------|----------------|--------|-------|
| TC-010 | All databases | 1. Open `/` | One table with every database, those with problems first, and their open problems below | ⬜ | Automated: `now.spec.ts` |
| TC-011 | Numbers update | 1. Open `/`<br>2. Wait 10-20 seconds | Connections refresh without a reload | ⬜ | |
| TC-012 | Now page | 1. Click a database | Time bar, connection ring, main problem or "Nothing is wrong right now", numbers, who holds the connections, sessions, connections over time | ⬜ | Automated: `monitoring.spec.ts`, `now.spec.ts` |
| TC-013 | Go back in time | 1. Open a database<br>2. Click a bar on the time bar<br>3. Reload<br>4. Click "Back to live" | The page shows that moment, also after the reload, and then follows the clock again | ⬜ | Automated: `now.spec.ts` |
| TC-014 | Sessions | 1. Open a database<br>2. Choose "All"<br>3. Click a session | Session, service, user, state, time, wait and statement; the click shows the full statement | ⬜ | Automated: `now.spec.ts` |
| TC-015 | Sessions table sorting | 1. Click column headers | Rows re-sort by clicked column | ⬜ | |
| TC-016 | Sessions filtering | 1. Choose a state, or search | Only matching sessions | ⬜ | Automated: `now.spec.ts` |
| TC-017 | Who holds the connections | 1. Choose Service, User, then Client | Bars with the number of connections of each | ⬜ | |
| TC-018 | Schema change markers | 1. Make a DDL change on monitored DB<br>2. Wait 5 minutes<br>3. Check "Connections over time" | A line marks the change, and the legend names it | ⬜ | |

---

### Module 3: Root-Cause Hints

| ID | Test Case | Steps | Expected Result | Status | Notes |
|----|-----------|-------|----------------|--------|-------|
| TC-020 | Idle-in-transaction hint | 1. Open a psql session: `BEGIN;` then wait 6+ minutes<br>2. Check database detail page | The page names the service that left a transaction open, with the SQL to end it | ⬜ | |
| TC-021 | Connection exhaustion hint | 1. Open connections > 80% of max_connections<br>2. Wait for next poll | "…% of your connections are in use", with the service that holds the most | ⬜ | Difficult to trigger on dev; may need to lower max_connections |
| TC-022 | Blocked sessions | 1. Create two sessions with a lock conflict<br>2. Hold it for over 30 seconds | A tree shows who waits for whom, and the problem names the session that blocks and how to end it | ⬜ | Automated: `monitoring.spec.ts` |
| TC-023 | Several problems | 1. Cause two problems at once<br>2. Choose the second in the list | Its cause and fix show | ⬜ | Automated: `now.spec.ts` |
| TC-024 | Moment without data | 1. Stop the collector for 40 minutes<br>2. Choose a moment in the gap | "No data at this moment", and no numbers of today | ⬜ | Automated: `now.spec.ts` |
| TC-025 | Collection stopped | 1. Stop the collector for a few minutes<br>2. Open `/` | The database says "No data for … min" | ⬜ | Automated: `now.spec.ts` |
| TC-025 | Hints page | 1. Leave a session blocked for several checks<br>2. Open `/databases/[id]/hints`<br>3. Open the row<br>4. Save as CSV | One row for the problem with how long it lasted, the SQL that helps, and a link to that moment. The file has all rows | ⬜ | Automated: `e2e-fullstack/advice.spec.ts`, `advice-pages.spec.ts` |
| TC-027 | A new database | 1. Add a database and wait an hour<br>2. Open Now with 24h | The charts fill their width and say "Since …" | ⬜ | Automated: `now.spec.ts`, `now.test.ts` |
| TC-026 | Many rollbacks | 1. Roll back over 10% of transactions (at least 50) for 10 minutes<br>2. Open Now<br>3. Follow the link | "Worth a look: …% of transactions were rolled back", which leads to a warning in Server events. No incident and no message | ⬜ | Automated: `monitoring.spec.ts`, `events.test.ts` |

---

### Module 4: Alerting System

| ID | Test Case | Steps | Expected Result | Status | Notes |
|----|-----------|-------|----------------|--------|-------|
| TC-030 | View the Alerts page | 1. Navigate to `/databases/[id]/alerts` | Open alerts, then resolved ones of the period, the rules in one table, and the channels | ⬜ | Automated: `event-pages.spec.ts` |
| TC-031 | Create alert rule | 1. Enable "Connection Exhaustion" rule<br>2. Set "At least" to 80 and "Repeat after" to 5<br>3. Click "Save changes" | The bar with unsaved changes goes away; the values stay after a reload | ⬜ | |
| TC-032 | Test Slack notification | 1. Next to Slack, click "Set up"<br>2. Enter the webhook URL<br>3. Click "Send a test" | Slack message received with test alert format | ⬜ | Requires real Slack webhook |
| TC-033 | Test Email notification | 1. Set up Email<br>2. Enter the server and a recipient<br>3. Click "Send a test" | Email received with HTML template, severity colors | ⬜ | Requires SMTP server |
| TC-034 | Configure PagerDuty | 1. Set up PagerDuty with a routing key and save<br>2. Reload<br>3. Save any rule<br>4. Edit PagerDuty and save without typing the key | The key is never shown, and alerts still arrive | ⬜ | Automated: `alerts.spec.ts` |
| TC-035 | Configure Teams webhook | 1. Set up Microsoft Teams and save<br>2. Reload | Teams says "On"; its address says "Saved" and isn't shown | ⬜ | |
| TC-036 | Configure generic webhook | 1. Set up Webhook with an address and a secret, and save<br>2. Switch it off and save<br>3. Reload | It says "Off", and its settings are kept | ⬜ | |
| TC-037 | Alert fires on threshold breach | 1. Create rule with low threshold<br>2. Wait for condition to match | Alert appears at the top of the history as open | ⬜ | |
| TC-038 | Alert deduplication | 1. Trigger same condition twice within cooldown | Only ONE alert created (not duplicate) | ⬜ | |
| TC-039 | Alert resolves | 1. Trigger alert<br>2. Fix the condition<br>3. Wait for next poll | Alert status changes to "resolved" with resolved_at timestamp | ⬜ | |
| TC-040 | Alert feedback | 1. Open an alert<br>2. Answer "Was this alert helpful?" | A thank-you that stays after a reload | ⬜ | |

---

### Module 5: Query Performance

| ID | Test Case | Steps | Expected Result | Status | Notes |
|----|-----------|-------|----------------|--------|-------|
| TC-050 | Query stats page loads | 1. Navigate to `/databases/[id]/queries` | Query table loads with top queries | ⬜ | Requires `pg_stat_statements` extension. Automated: `monitoring.spec.ts` |
| TC-051 | Query sorting | 1. Click column headers<br>2. Choose "Disk spill" in "Sort by" | The table re-sorts, and disk spill gets a column | ⬜ | Automated: `queries.spec.ts` |
| TC-052 | What changed | 1. Choose 1h on the Queries page<br>2. Make a query slower and wait for 2 checks<br>3. Sort by "Added time" | The query is first and under "What got slower", with its time before and after | ⬜ | Needs data for the hour before. Automated: `query-periods.spec.ts` |
| TC-053 | EXPLAIN | 1. Open a query<br>2. Click "Run EXPLAIN"<br>3. Repeat with a table the user may not read | The plan with its warnings; then the reason why it failed | ⬜ | Automated: `queries.spec.ts` |
| TC-054 | Query redaction | 1. Run queries with literal values (e.g., `WHERE name = 'John'`)<br>2. Check stored query text | Literals replaced with `$1`, `$N` — no PII visible | ⬜ | |
| TC-055 | Query suggestions | 1. Open the Queries page<br>2. Show the index of a suggestion<br>3. Test it<br>4. Dismiss it | The index and its effect show; no saving is promised; the dismissed suggestion is gone and stays gone after the next check | ⬜ | The test needs HypoPG. Automated: `queries.spec.ts` |
| TC-056 | Share a query | 1. Open a query<br>2. Copy the address into another window | The same query and period open | ⬜ | Automated: `queries.spec.ts` |

---

### Module 6: Index Advisor

| ID | Test Case | Steps | Expected Result | Status | Notes |
|----|-----------|-------|----------------|--------|-------|
| TC-060 | Index advice loads | 1. Navigate to `/databases/[id]/indexes`<br>2. Search, and filter by kind | One table with size, reason and SQL. The filters are kept in the address | ⬜ | Automated: `advice-pages.spec.ts` |
| TC-061 | Dismiss advice | 1. Open a row and dismiss it<br>2. Click "Check now" | It moves to "Dismissed" and stays there after the check | ⬜ | Automated: `tests-integration/indexes.test.ts` |
| TC-062 | Bring advice back | 1. Show dismissed advice<br>2. Bring one back | It is in the open list again | ⬜ | Automated: `advice-pages.spec.ts` |
| TC-063 | Follow the advice | 1. Create an index on `(a)` beside one on `(a, b)`<br>2. Click "Check now"<br>3. Run the SQL of the advice<br>4. Click "Check now" | The first is called redundant; after running the SQL the advice is gone | ⬜ | Automated: `e2e-fullstack/advice.spec.ts` |
| TC-064 | Indexes that are needed | 1. Create indexes with another order, condition or type, and one of a constraint<br>2. Click "Check now" | None is called redundant, and that of the constraint isn't called unused | ⬜ | Automated: `tests-integration/indexes.test.ts` |
| TC-065 | Test an index | 1. Open a missing index<br>2. Run the test | The cost before and after | ⬜ | Requires the `hypopg` extension |

---

### Module 7: Vacuum & DB Health

| ID | Test Case | Steps | Expected Result | Status | Notes |
|----|-----------|-------|----------------|--------|-------|
| TC-070 | What needs attention | 1. Delete most rows of a large table with `autovacuum_enabled = false`<br>2. Open `/databases/[id]/health` after the next check | The table is listed first, with a link to it and the SQL that helps. After running that SQL it is gone | ⬜ | Automated: `e2e-fullstack/health.spec.ts` |
| TC-071 | Dead rows by table | 1. Look at the Vacuum tab<br>2. Sort, search, and open a table | Dead and live rows, size, empty space and last vacuum. A table that was never vacuumed but has no dead rows isn't a problem | ⬜ | Automated: `health-pages.spec.ts` |
| TC-072 | Cache hit ratio | 1. Check the tile and the Storage tab | Cache hit of the database and of each table (should be > 99% on dev) | ⬜ | |
| TC-073 | Transaction IDs | 1. Check the tile and "Oldest transaction IDs" | Age as a share of 2.1 billion. No warning below 500 million | ⬜ | Automated: `health.test.ts` |
| TC-074 | Table growth | 1. Open the Storage tab | Sizes with growth per day, and no guess of when the disk is full | ⬜ | Needs half a day of checks. Automated: `history.spec.ts` |

---

### Module 8: Additional Pages (Phases 8–10)

| ID | Test Case | Steps | Expected Result | Status | Notes |
|----|-----------|-------|----------------|--------|-------|
| TC-080 | Server events page | 1. Navigate to `/databases/[id]/logs`<br>2. Cause a deadlock and wait for two checks | The deadlock is counted, charted and listed, with advice and links to that moment | ⬜ | Automated: `event-pages.spec.ts`, `tests-integration/events.test.ts` |
| TC-081 | Schema change page | 1. Change a column type on the monitored DB<br>2. Wait 5 minutes<br>3. Navigate to `/databases/[id]/schema` | The change is listed with the type before and after, and when it was found | ⬜ | Automated: `event-pages.spec.ts`, `tests-integration/events.test.ts` |
| TC-082 | Plans page | 1. Navigate to `/databases/[id]/plans` and choose a query<br>2. Click "Save a plan now"<br>3. Drop an index it uses and save again<br>4. Look at the tree, the list and what changed | The page says that the plan got worse, why, and what helps. Each step shows its own cost | ⬜ | Automated: `advice-pages.spec.ts`, `e2e-fullstack/advice.spec.ts` |
| TC-083 | PgBouncer setup | 1. Open `/databases/[id]/pooler` as an owner<br>2. Enter the address of a normal database, then of PgBouncer, and save<br>3. Remove it | The first is refused with the reason. The second shows the pools, and the address isn't shown again. After removing, the form is back | ⬜ | Automated: `e2e-fullstack/health.spec.ts`, `tests-integration/pooler.test.ts` |
| TC-085 | Config page | 1. Navigate to `/databases/[id]/config`<br>2. Enter the memory and cores, and click "Get advice"<br>3. Choose where the server runs<br>4. Reload | First only the current settings. Then advice, as `ALTER SYSTEM` or as values for a managed database. Risky changes are off. The description is remembered | ⬜ | Automated: `advice-pages.spec.ts`, `e2e-fullstack/advice.spec.ts` |
| TC-086 | Advice for a query | 1. Open a query and click "Get advice"<br>2. Read who receives it<br>3. Ask, close and open it again | Nothing is sent before the button is pressed, and the answer is kept | ⬜ | An AI needs `GEMINI_API_KEY` or `OPENAI_API_KEY`. Automated without one: `advice-pages.spec.ts` |
| TC-084 | ~~Cost estimator page~~ | — | Removed from the product on 2026-08-26 | N/A | Do not test |

---

### Module 9: Adding a Database

| ID | Test Case | Steps | Expected Result | Status | Notes |
|----|-----------|-------|----------------|--------|-------|
| TC-090 | SQL to prepare access | 1. Go to `/databases/new`<br>2. Turn "Show query plans" off and on | The SQL gives access to tables only when it is on | ⬜ | Automated: `setup-pages.spec.ts` |
| TC-091 | Connection test | 1. Enter name and address<br>2. Click "Test the connection" | Version, database, connection limit, and what works with this user. Nothing is saved yet | ⬜ | Automated: `onboarding.spec.ts` |
| TC-092 | Failed test | 1. Enter a wrong password<br>2. Click "Test the connection" | The cause in plain words, and "Add it anyway" | ⬜ | Automated: `onboarding.spec.ts` |
| TC-093 | Missing rights | 1. Test with a user without `pg_monitor` | "Sessions and locks" is "Not allowed", with the SQL to fix it | ⬜ | Automated: `team-and-setup.test.ts` |
| TC-094 | Add it | 1. Click "Add database" | The database opens with its recommended alerts on, and a link to set up notifications | ⬜ | Automated: `onboarding.spec.ts` |

---

### Module 10: Team & Organization Management

| ID | Test Case | Steps | Expected Result | Status | Notes |
|----|-----------|-------|----------------|--------|-------|
| TC-100 | Team settings page | 1. Navigate to `/settings/team` | Name, people with their real addresses, and open invitations | ⬜ | Automated: `setup-pages.spec.ts` |
| TC-101 | Update org name | 1. Change org name<br>2. Save | Name updated in settings; members only see it | ⬜ | |
| TC-102 | Invite member | 1. Enter email + select role (admin)<br>2. Click "Invite" | Listed as "Invited" with the role, and a message to send, because no email is sent | ⬜ | Automated: `onboarding.spec.ts` |
| TC-103 | Change member role | 1. As an owner, change Alice from admin → member | Role updated in list. Admins and members see no choice | ⬜ | |
| TC-104 | Remove member | 1. Remove Bob from team<br>2. Confirm in the row | Member removed from list | ⬜ | Automated: `setup-pages.spec.ts` |
| TC-105 | Accept an invite | 1. Invite a new email address<br>2. Sign in with that address<br>3. Click "Accept" in the banner | User joins the inviting organization with the invited role | ⬜ | Needs two real Clerk accounts |
| TC-106 | Decline an invite | 1. Invite a new email address<br>2. Sign in with that address<br>3. Click "Decline" | Banner and pending member disappear; user keeps their own organization | ⬜ | |

---

### Module 11: UI / UX / Cross-Cutting

| ID | Test Case | Steps | Expected Result | Status | Notes |
|----|-----------|-------|----------------|--------|-------|
| TC-110 | Dark mode | 1. Open the account menu<br>2. Choose Dark<br>3. Reload | All pages are dark, also after the reload | ⬜ | Automated: `theme.spec.ts` |
| TC-111 | System theme | 1. Choose System in the account menu<br>2. Change the theme of the computer | The app follows without a reload | ⬜ | Automated: `theme.spec.ts` |
| TC-112 | Switch database | 1. Open Tune > Config of a database<br>2. Choose another database in the sidebar | Config opens for the other database | ⬜ | Automated: `smoke-navigation.spec.ts` |
| TC-113 | Account menu | 1. Click Account at the bottom of the sidebar (top right on a phone) | Shows the plan, Billing, Team, theme, Docs, Website and Sign out | ⬜ | |
| TC-114 | Menu by keyboard | 1. Tab to the database switcher<br>2. Press Enter, then Escape | Opens and closes, and focus returns to the button | ⬜ | Automated: `smoke-navigation.spec.ts` |
| TC-115 | Responsive layout | 1. Resize browser to mobile width | Layout adjusts, no horizontal overflow | ⬜ | |
| TC-116 | Auto-refresh | 1. Open database detail<br>2. Wait 10+ seconds | Data refreshes without manual reload | ⬜ | |
| TC-117 | Navigation between pages | 1. Click every menu group and every page under it | All pages load without errors | ⬜ | Automated: `smoke-navigation.spec.ts` |
| TC-118 | 404 handling | 1. Navigate to `/databases/invalid-uuid` | Graceful error or redirect (not crash) | ⬜ | |
| TC-119 | Billing page | 1. Navigate to `/settings/billing` | Billing page loads (placeholder if Stripe not configured) | ⬜ | Automated: `billing.spec.ts` |
| TC-119a | Minimize the sidebar | 1. Click the button next to the logo<br>2. Point at an icon<br>3. Reload | Only icons show, a panel lists the pages, and it stays minimized | ⬜ | Automated: `smoke-navigation.spec.ts` |
| TC-146 | Public pages | 1. Signed out, open `/`, `/quickstart`, `/docs`, `/faq`, `/security`, `/privacy` and `/terms`, also on a phone | Each opens in the new look, doesn't scroll sideways, and promises only what the app does | ⬜ | Automated: `public-pages.spec.ts` |
| TC-147 | Docs by link | 1. Open `/docs#pooler-monitoring`<br>2. Go to the next topic and back | The topic of the address opens, and the browser's back button returns to it | ⬜ | Automated: `public-pages.spec.ts` |
| TC-148 | Icon | 1. Look at the browser tab<br>2. On an iPhone, add the site to the Home Screen | Both show the blue mark | ⬜ | Partly automated: `public-pages.spec.ts` |

---

### Module 12: Data Retention & Security

| ID | Test Case | Steps | Expected Result | Status | Notes |
|----|-----------|-------|----------------|--------|-------|
| TC-120 | Free tier retention | 1. Set org to `free` plan<br>2. Insert data older than 1 day<br>3. Wait for retention job | Old data purged, only last 24h remains | ⬜ | Automated: `team-and-setup.test.ts` |
| TC-121 | Pro and trial retention | 1. Verify that a Pro org and one in its trial keep 30 days of data | Data older than 30 days purged | ⬜ | Automated: `team-and-setup.test.ts` |
| TC-122 | Collector health endpoint | 1. `curl http://localhost:3001/health` | Returns `{"status":"ok"}` | ⬜ | |
| TC-123 | API error handling | 1. Send malformed requests to API | Returns proper error codes (400/404/500), no crashes | ⬜ | |

---

### Module 13: Spec 5 Extended Features (Phase 11)

| ID | Test Case | Steps | Expected Result | Status | Notes |
|----|-----------|-------|----------------|--------|-------|
| TC-124 | Query Percentiles Tracking | 1. Query `/api/databases/:id/queries/percentiles` | Returns P50, P95, P99, and variance ratio per query | ⬜ | Spec §3 |
| TC-125 | Storage I/O Diagnostics | 1. Query `/api/databases/:id/io-diagnostics` | Returns `track_io_timing` status and queries with disk stall warnings | ⬜ | Spec §4 |
| TC-126 | Autovacuum workers and waiting tables | 1. Look at "Autovacuum" on the Vacuum tab<br>2. Repeat with a monitoring user without `pg_monitor` | Busy workers and tables past their limit. Without the role, it says that workers can't be seen | ⬜ | Automated: `tests-integration/health.test.ts` |
| TC-127 | Remote Session Termination API | 1. POST `/api/databases/:id/sessions/:pid/terminate` with Admin role | Executes `pg_terminate_backend` and returns termination confirmation | ⬜ | Spec §6.2 |
| TC-128 | Slack interaction endpoint | 1. POST a form-encoded `payload` to `/api/webhooks/slack/interactions` with a valid Slack signature<br>2. Repeat with a wrong signature<br>3. Repeat with `SLACK_SIGNING_SECRET` unset | 1. Backend PID is terminated<br>2. `401`, nothing terminated<br>3. `503`, nothing terminated | ⬜ | Spec §6.1. The Slack button itself is not sent yet. Automated: `security.spec.ts` (step 3 only) |
| TC-129 | Writes on monitored databases are blocked | 1. POST `SELECT 1; DELETE FROM <table>` as `overrideQueryText` to `/api/databases/:id/queries/1/explain` | Error returned, no rows deleted | ⬜ | Automated: `tests-integration/read-only.test.ts` |
| TC-130 | PagerDuty incident closes itself | 1. Save a PagerDuty routing key on the Alerts page<br>2. Trigger the alert (e.g. create an unused replication slot)<br>3. Wait past the cooldown<br>4. Fix the problem | One incident opens, the reminder does not open another, and it resolves within one check after the last alert of that type is gone | ⬜ | PagerDuty itself is faked in `tests-integration/alerting.test.ts` |
| TC-131 | Connections to other databases count | 1. Open connections to another database on the same server<br>2. Open the monitored database's overview | The ring includes them, and "Who holds the connections" says how many are open to other databases | ⬜ | Automated: `tests-integration/capacity.test.ts` |
| TC-132 | Full server alerts | 1. Save the "Connection Exhaustion" and "Monitoring Failure" rules<br>2. Fill the server until it refuses connections | Connection alert at the first refused check, monitoring failure after 3; both resolve when connections are freed | ⬜ | Automated: `tests-integration/capacity.test.ts` |
| TC-133 | CPU pressure alert | 1. On the Alerts page, enter the CPU cores and save "CPU Pressure"<br>2. Run more busy queries at once than there are cores for over a minute | Alert and hint name the most common query; resolves when the load stops | ⬜ | Compare with the hosting provider's CPU graph. Automated: `alerts.spec.ts` |
| TC-134 | New database alerts by default | 1. Add a database on a trial, Pro or Team plan<br>2. Open its Alerts page | 9 recommended alerts are on; Stalled Replication Slot, Connection Spike and CPU Pressure are off; a notice says alerts only show in the dashboard | ⬜ | Automated: `alerts.spec.ts`, `tests-integration/default-alerts.test.ts` |
| TC-135 | Turn on recommended alerts | 1. Open the Alerts page of a database added before this version<br>2. Click "Turn on recommended alerts" | Only missing alerts are added; saved rules, including ones turned off, don't change | ⬜ | Automated: `alerts.spec.ts`, `tests-integration/default-alerts.test.ts` |
| TC-136 | One message for many alerts | 1. Save a Slack URL<br>2. Leave several sessions idle in transaction past the threshold | One Slack message with the number of other alerts; each alert is listed in the alert history | ⬜ | Slack itself is faked in `tests-integration/alerting.test.ts` |
| TC-137 | Replication, WAL and lock queue thresholds | 1. Change the threshold of each rule<br>2. Cause a value on each side of it | Alerts only from the saved threshold | ⬜ | Replica lag needs a real replica. Automated: `tests-integration/alert-thresholds.test.ts` |
| TC-138 | Queries in a chosen period | 1. Choose Custom, enter From and To, Apply<br>2. Reload | Only queries from that period, with its numbers; the period stays | ⬜ | Automated: `query-periods.spec.ts` |
| TC-139 | Queries around an alert | 1. Open an alert and click "Queries at this time" | The Queries page shows 30 minutes either side of the alert | ⬜ | Automated: `query-periods.spec.ts` |
| TC-140 | Statistics reset | 1. Run `SELECT pg_stat_statements_reset()` on the monitored database<br>2. Wait for a check | No negative or sudden huge numbers | ⬜ | Automated: `tests-integration/query-windows.test.ts` |
| TC-141 | Members can't change alerts | 1. Sign in as a member<br>2. Open the Alerts page | Rules and channels can be read but not changed or tested | ⬜ | Automated: `event-pages.spec.ts`, `tests-integration/default-alerts.test.ts` |
| TC-142 | A failed request is shown | 1. Stop the API<br>2. Open Alerts, Server events and Schema | Each says that it couldn't load, never that all is well | ⬜ | Automated: `event-pages.spec.ts` |
| TC-143 | Clients waiting for PgBouncer | 1. Turn on "Pool Exhaustion"<br>2. Open more transactions than the pool has connections | The Pooler page shows who waits and for how long, and one alert fires. It resolves when nobody waits | ⬜ | Automated: `tests-integration/pooler.test.ts` |
| TC-144 | Members can't change PgBouncer | 1. Sign in as a member<br>2. Open the Pooler page | The pools can be seen, the address can't be set, changed or removed | ⬜ | Automated: `health-pages.spec.ts`, `tests-integration/pooler.test.ts` |
| TC-145 | Slots and replicas that are gone | 1. Create a replication slot and wait for a check<br>2. Drop it and wait again | It is listed with the SQL to drop it, then no longer listed | ⬜ | Automated: `tests-integration/health.test.ts` |
| TC-149 | One incident and one message for related problems | 1. Turn on the recommended alerts and a webhook<br>2. Leave transactions of one service open, so that others wait and connections run out<br>3. Wait for two checks | One message with the service as the likely cause. All alerts have the same incident | ⬜ | Automated: `tests-integration/incidents.test.ts` |
| TC-150 | An incident ends | 1. End the stuck transactions with the SQL of the incident<br>2. Wait 5 minutes | Only those sessions end. The incident is over, and its PagerDuty incident is closed | ⬜ | Automated: `tests-integration/incidents.test.ts`, `tests-integration/alerting.test.ts` |
| TC-151 | A dropped index explains a worse plan | 1. Drop an index that a busy query uses<br>2. Wait two 5-minute checks | An incident says "Its index was dropped", between which checks, with the SQL to create it again | ⬜ | Automated: `tests-integration/incidents.test.ts` |
| TC-152 | Acknowledge and write notes | 1. As a member, acknowledge an incident and add a note<br>2. As another member, try to delete the note<br>3. As an admin, delete it | Reminders stop, but not the message that it got worse. Only the author, owners and admins can delete a note | ⬜ | Automated: `tests-integration/incidents.test.ts`, `tests-integration/alerting.test.ts` |
| TC-153 | From a problem to its cause | 1. Leave a transaction open that blocks another session<br>2. On Now, click "Why it happens, and what changed first"<br>3. Take the incident, write a note, copy the report<br>4. End the transaction and wait 5 minutes | The page names the service that left it open. The report has the cause, the SQL and the note. The incident ends, and no SQL to end sessions is left | ⬜ | Automated: `e2e-fullstack/incidents.spec.ts` |
| TC-154 | Compare moments of an incident | 1. Open an incident<br>2. Drag across the chart, then use the arrow keys<br>3. Click "Open the sessions at …" | The numbers follow the line, beside those of before. Now opens at that moment | ⬜ | Automated: `e2e/incidents.spec.ts` |
| TC-155 | No clear cause, or no data | 1. Open an incident without a clear cause<br>2. Stop the API and reload | It says "No clear cause" and what changed first. A failed request is an error, never "Nothing went wrong" | ⬜ | Automated: `e2e/incidents.spec.ts` |

---

## 3. UAT Sign-Off

### Summary

| Module | Total | Passed | Failed | Blocked | Notes |
|--------|-------|--------|--------|---------|-------|
| DB Registration | 5 | | | | |
| Dashboard & Monitoring | 9 | | | | |
| Root-Cause Hints | 7 | | | | |
| Alerting | 11 | | | | |
| Query Performance | 7 | | | | |
| Index Advisor | 6 | | | | |
| Vacuum & Health | 5 | | | | |
| Phases 8–10 Pages | 7 | | | | |
| Adding a Database | 5 | | | | |
| Team Management | 7 | | | | |
| UI / UX | 14 | | | | |
| Retention & Security | 4 | | | | |
| Spec 5 Extended Features (Phase 11) | 29 | | | | |
| **TOTAL** | **116** | | | | |

### Approval

| Role | Name | Date | Signature |
|------|------|------|-----------|
| Tester | | | |
| Developer | | | |
| Product Owner | | | |

### Known Issues Found

| # | Test ID | Severity | Description | Status |
|---|---------|----------|-------------|--------|
| 1 | | | | |
| 2 | | | | |
| 3 | | | | |
