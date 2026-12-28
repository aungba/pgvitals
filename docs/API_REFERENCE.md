# PG Vitals — API Reference

PG Vitals exposes a fully documented REST and Server-Sent Events (SSE) API built with Fastify, TypeScript, and OpenAPI 3.1.

---

## Interactive Documentation

- **Swagger UI**: Visit `http://localhost:3001/documentation` (or your collector's host URL) for interactive API exploration and direct request execution.
- **OpenAPI 3.1 Spec**: Available as raw JSON at `http://localhost:3001/openapi.json`.

---

## Base URLs & Authentication

- **Development Base URL**: `http://localhost:3001`
- **Authentication**: When Clerk authentication is enabled, supply the JWT Bearer token in the `Authorization` header:
  ```text
  Authorization: Bearer <clerk_session_jwt>
  ```
- **Organization Header**: Multi-tenant endpoints accept an optional `X-Organization-Id` header to scope operations.

---

## Summary of Key Endpoints

### 1. Database Management

| Method | Route | Description |
| :--- | :--- | :--- |
| `GET` | `/api/databases` | List all registered databases for the organization |
| `POST` | `/api/databases` | Register a new monitored database |
| `GET` | `/api/databases/:id` | Get database connection details & status |
| `PATCH` | `/api/databases/:id` | Set the number of CPU cores (`cpuCores`) |
| `DELETE` | `/api/databases/:id` | Unregister and stop monitoring a database |
| `POST` | `/api/databases/validate` | Try an address without saving it (`connectionString`). Answers `{ details }`: version, database, user, connection limit, and what the user may see |

---

### 2. Live Monitoring & Telemetry

| Method | Route | Description |
| :--- | :--- | :--- |
| `GET` | `/api/databases/:id/overview` | Connections, health and problems, now or at a moment (`at`). `rollbacks` is `{ percent, count }` for the hour before when many transactions were rolled back, else null. `firstCheckAt` is the oldest check that is kept |
| `GET` | `/api/databases/:id/live-sessions` | **SSE Stream**: Server-Sent Events real-time stream of active queries and lock waits |
| `GET` | `/api/databases/:id/rollups` | **Not available yet**: answers with an error. Use `/snapshots` for past numbers |
| `GET` | `/api/databases/:id/snapshots` | Retrieve historical connection snapshots (`?from=&to=&limit=&timeframe=`) with automatic `date_bin` bucketing for multi-hour ranges (`6h`, `24h`, `7d`, `all`) |

---

### 3. Query Performance & Execution Plans

| Method | Route | Description |
| :--- | :--- | :--- |
| `GET` | `/api/databases/:id/queries` | Retrieve top queries from `pg_stat_statements` with delta computations |
| `GET` | `/api/databases/:id/queries/percentiles` | Directional P50, P95, P99 tail latency and variance ratio analysis |
| `GET` | `/api/databases/:id/queries/plan-tracked` | Queries that have saved plans |
| `GET` | `/api/databases/:id/queries/:queryid/plans` | Saved plans of a query, and where the plan got worse |
| `POST` | `/api/databases/:id/queries/:queryid/explain` | Run `EXPLAIN` and save the plan. Values for `$1` go in `parameters` |
| `GET` | `/api/databases/:id/queries/ai-provider` | Who would receive a query for advice: `gemini`, `openai` or `null` |
| `POST` | `/api/databases/:id/queries/ai-optimize` | Advice for one query. With `rulesOnly: true` nothing leaves the server |
| `GET` | `/api/databases/:id/guc-advice` | Current settings, and advice with `totalRamGb`, `cpuCores`, `diskType` and `workloadType` |

---

### 4. Index Advisor & HypoPG Simulation

| Method | Route | Description |
| :--- | :--- | :--- |
| `GET` | `/api/databases/:id/index-recommendations` | Index advice (unused, missing, invalid, redundant, bloat), also what was dismissed |
| `POST` | `/api/databases/:id/index-recommendations/analyze` | Check the indexes now |
| `POST` | `/api/databases/:id/index-recommendations/:recId/dismiss` | Dismiss advice; `/restore` brings it back |
| `POST` | `/api/databases/:id/indexes/simulate` | Execute hypothetical index simulation using HypoPG |

---

### 5. VACUUM, Storage & Replication Health

| Method | Route | Description |
| :--- | :--- | :--- |
| `GET` | `/api/databases/:id/health` | Latest health numbers, 24 hours of them, and what was counted in those 24 hours |
| `GET` | `/api/databases/:id/replication` | Replicas of the last check and how far they are behind. Slots are at `/replication/slots` |
| `GET` | `/api/databases/:id/pooler` | PgBouncer's pools, whether it is set up, and how the last check went |
| `POST` | `/api/databases/:id/pooler/test` | Try a PgBouncer `address` without saving it (owners and admins) |
| `PUT` | `/api/databases/:id/pooler` | Save a PgBouncer `address` that works (owners and admins). It is never sent back |
| `DELETE` | `/api/databases/:id/pooler` | Remove the PgBouncer address and its numbers (owners and admins) |

---

### 6. Incident Hints, Alerts & Remediation

| Method | Route | Description |
| :--- | :--- | :--- |
| `GET` | `/api/databases/:id/hints` | What the checks noticed from `from` to `to` (both required), one row per problem |
| `GET` | `/api/databases/:id/alerts` | List alerts (`status=active\|resolved`, `from`, `to`, `limit`, `offset`). Answers `{ alerts, total }`. `lastSeenAt` is the last check that saw the problem, `resolvedAt` the first that didn't |
| `GET` | `/api/databases/:id/alerts/:alertId` | One alert. `incidentId` names its incident |
| `GET` | `/api/databases/:id/incidents` | Incidents that were open in a period (`from`, `to`, `status=open\|ended`), open ones first. Answers `{ incidents, complete }` |
| `GET` | `/api/databases/:id/incidents/:incidentId` | One incident: `incident`, `alerts`, `notes`, and `analysis` with the causes, the steps and the numbers over time. Times in texts are `{{ISO 8601}}` |
| `POST` | `/api/databases/:id/incidents/:incidentId/acknowledge` | Stops reminders. `DELETE` undoes it |
| `POST` | `/api/databases/:id/incidents/:incidentId/notes` | Add a note (`body`, up to 4,000 characters) |
| `DELETE` | `/api/databases/:id/incidents/:incidentId/notes/:noteId` | Delete your own note. Owners and admins can delete all |
| `GET` | `/api/databases/:id/alert-rules` | Alert rules and channels. Saved secrets are only named, never sent |
| `POST` | `/api/databases/:id/alert-rules` | Create or change a rule (`alertType`, `thresholdValue`, `cooldownMinutes`, `enabled`) |
| `PUT` | `/api/databases/:id/alert-channels` | Set the channels. A secret that is missing or empty stays as saved, and `null` removes it |
| `POST` | `/api/databases/:id/alert-rules/test` | Send a test to one channel (`channel`, `config`) |
| `GET` | `/api/databases/:id/log-insights` | Server events of a period (`from`, `to`). Answers `{ insights, complete }`. `share` is the percent of transactions that were rolled back, null for other events |
| `GET` | `/api/databases/:id/error-stats` | Counts of a period (`from`, `to`). Answers `{ points, totals, checkedAt, since }`. `since` is the first check when it is in the period; the points start there. After a pause in the checks, its counts are spread evenly over points marked `averaged` |
| `GET` | `/api/databases/:id/schema-events` | Schema changes of a period (`from`, `to`, `limit` up to 1,000). Answers `{ events, total, checkedAt }` |
| `POST` | `/api/databases/:id/sessions/:pid/terminate` | Terminate a blocking backend process (`pg_terminate_backend`) |
| `POST` | `/api/webhooks/slack/interactions` | For Slack buttons. Switched off unless `SLACK_SIGNING_SECRET` is set, and no message has a button yet |

---

### 7. Organization & Team

| Method | Route | Description |
| :--- | :--- | :--- |
| `GET` | `/api/org` | Your organization, and your `role` in it |
| `PUT` | `/api/org` | Change its name (owners and admins) |
| `GET` | `/api/org/members` | People and open invitations. `invited` marks an invitation, `you` marks yourself, and `email` is null when it can't be read |
| `POST` | `/api/org/members` | Invite someone (`email`, `role`: `admin` or `member`). No email is sent |
| `PUT` | `/api/org/members/:memberId` | Change a role (owners) |
| `DELETE` | `/api/org/members/:memberId` | Remove someone or cancel an invitation (owners and admins) |
| `GET` | `/api/invitations` | Invitations waiting for you |
| `POST` | `/api/invitations/:id/accept` | Join that organization |
| `POST` | `/api/invitations/:id/decline` | Delete the invitation |

---

## Example: Server-Sent Events (SSE) Client

```typescript
const eventSource = new EventSource(
  `http://localhost:3001/api/databases/${databaseId}/live-sessions`
);

eventSource.onmessage = (event) => {
  const snapshot = JSON.parse(event.data);
  console.log("Live Active Sessions:", snapshot.activeSessions);
  console.log("Root Blockers:", snapshot.blockingChains);
};

eventSource.onerror = (err) => {
  console.error("SSE connection error:", err);
};
```
