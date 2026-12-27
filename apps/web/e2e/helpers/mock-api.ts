import type { Page } from "@playwright/test";
import { configAdvice, hints, indexAdvice, planHistory, queryAdvice } from "./advice-data";
import { autovacuum, health, healthTables, pooler, poolerHistory, replicaHistory, replicas, slots, tableSizes, tableXids } from "./health-data";
import { incidentDetail, incidentList } from "./incident-data";
import { alertSettings, alertsBetween, eventHistory, insightsBetween, overviewAt, queriesBetween, schemaEventsBetween, sessionsOf, snapshotsBetween, summary, trendsBetween } from "./sample-data";

export const MOCK_DB_ID = "00000000-0000-0000-0000-000000000001";
export const OTHER_DB_ID = "00000000-0000-0000-0000-000000000002";

/** What the API sends for a database it has just started to watch, by the end of the address. */
const EMPTY_RESPONSES: Record<string, unknown> = {
  "/api/org": { org: { id: "org-1", name: "Mock Org", planTier: "pro", createdAt: "2026-01-01T00:00:00Z" }, role: "owner" },
  "/api/org/members": {
    members: [
      { id: "m-1", email: "boss@acme.com", role: "owner", invited: false, you: true, createdAt: "2026-01-01T00:00:00Z" },
      { id: "m-2", email: null, role: "admin", invited: false, you: false, createdAt: "2026-02-01T00:00:00Z" },
      { id: "m-3", email: "jo@example.com", role: "member", invited: true, you: false, createdAt: "2026-03-01T00:00:00Z" },
    ],
  },
  "/api/invitations": { invitations: [] },
};

/** Health and Pooler, by the end of the address. */
const HEALTH_RESPONSES: Record<string, () => unknown> = {
  "/health": health, "/vacuum-stats": healthTables, "/autovacuum/starvation": autovacuum, "/xid-per-table": tableXids, "/disk-growth": tableSizes,
  "/replication": replicas, "/replication/history": replicaHistory, "/replication/slots": slots, "/pooler": pooler, "/pooler/history": poolerHistory,
};

export async function setupApiMocks(page: Page) {
  page.on("console", (msg) => console.log("BROWSER CONSOLE:", msg.text()));
  page.on("request", (req) => console.log("REQUEST:", req.method(), req.url()));
  page.on("response", (res) => console.log("RESPONSE:", res.status(), res.url()));

  await page.route(/.*\/api\/.*/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;

    // 1. GET /api/databases (exact match)
    if (path === "/api/databases" && method === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          databases: [
            {
              id: MOCK_DB_ID,
              name: "production-primary",
              connectionString: "postgresql://***:***@localhost:5432/production",
              environment: "production",
              isActive: true,
              createdAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:00:00Z",
            },
            {
              id: OTHER_DB_ID,
              name: "staging-replica",
              connectionString: "postgresql://***:***@localhost:5432/staging",
              environment: "staging",
              isActive: true,
              createdAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:00:00Z",
            },
          ],
        }),
      });
    }

    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

    if (path === "/api/databases/summary") return json(summary(MOCK_DB_ID, OTHER_DB_ID));

    // 2. The state of a database, now or at a moment
    if (path === `/api/databases/${MOCK_DB_ID}/overview`) {
      return json(overviewAt(MOCK_DB_ID, url.searchParams.get("at")));
    }
    if (path === `/api/databases/${MOCK_DB_ID}/trends`) return json(trendsBetween(url.searchParams));
    if (path === `/api/databases/${MOCK_DB_ID}/alerts`) return json(alertsBetween(url.searchParams));
    if (path === `/api/databases/${MOCK_DB_ID}/alert-rules` && method === "GET") return json(alertSettings());
    if (path === `/api/databases/${MOCK_DB_ID}/log-insights`) return json(insightsBetween(url.searchParams));
    if (path === `/api/databases/${MOCK_DB_ID}/error-stats`) return json(eventHistory(url.searchParams));
    if (path === `/api/databases/${MOCK_DB_ID}/schema-events`) return json(schemaEventsBetween(url.searchParams));

    const healthPart = HEALTH_RESPONSES[path.replace(`/api/databases/${MOCK_DB_ID}`, "")];
    if (healthPart && method === "GET") return json(healthPart());

    // 3. GET /api/databases/:id/query-stats/status
    if (path === `/api/databases/${MOCK_DB_ID}/query-stats/status`) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          available: true,
          version: "1.10",
        }),
      });
    }

    // 4. GET /api/databases/:id/query-suggestions
    if (path === `/api/databases/${MOCK_DB_ID}/query-suggestions`) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          suggestions: [],
        }),
      });
    }

    if (path === `/api/databases/${MOCK_DB_ID}/queries/ai-provider`) return json({ provider: "gemini" });
    if (path === `/api/databases/${MOCK_DB_ID}/queries/ai-optimize`) return json(queryAdvice(request.postDataJSON().rulesOnly ? "rules" : "gemini"));
    if (path === `/api/databases/${MOCK_DB_ID}/queries/plan-tracked`) return json({ queryids: [1001, 4242] });
    if (/\/queries\/\d+\/plans$/.test(path)) return json(path.includes("/1001/") ? planHistory() : { plans: [] });
    if (path === `/api/databases/${MOCK_DB_ID}/index-recommendations`) return json(indexAdvice());

    // 6. GET /api/databases/:id/queries/:queryid/explains
    if (path.includes(`/api/databases/${MOCK_DB_ID}/queries/`) && path.endsWith("/explains")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          explains: [],
        }),
      });
    }

    // 7. GET /api/databases/:id/queries/:queryid (single query detail)
    const singleQueryMatch = path.match(new RegExp(`/api/databases/${MOCK_DB_ID}/queries/(\\d+)`));
    if (singleQueryMatch) {
      const qid = parseInt(singleQueryMatch[1], 10);
      const q = {
        id: "q-1",
        queryid: qid,
        queryText: "SELECT * FROM orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 20",
        calls: 15400,
        totalTimeMs: 462000,
        meanTimeMs: 30.0,
        maxTimeMs: 250.0,
        minTimeMs: 1.2,
        rowsReturned: 308000,
        rowsPerCall: 20,
        sharedBlksHit: 95000,
        sharedBlksRead: 4500,
        tempBlksWritten: 0,
        pctOfTotalTime: 38.5,
      };
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          query: q,
          timeSeries: [q],
        }),
      });
    }

    // 8. GET /api/databases/:id/queries
    if (path === `/api/databases/${MOCK_DB_ID}/queries`) return json(queriesBetween(MOCK_DB_ID, url.searchParams));

    if (path.endsWith("/guc-advice")) return json(configAdvice(url.searchParams));

    // 10. GET /api/databases/:id (single database lookup)
    if (path === `/api/databases/${MOCK_DB_ID}` && method === "GET") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          database: {
            id: MOCK_DB_ID,
            name: "production-primary",
            connectionString: "postgresql://***:***@localhost:5432/production",
            environment: "production",
            isActive: true,
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
        }),
      });
    }

    // 11. Billing status
    if (path === "/api/billing/status") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          planTier: "pro",
          effectivePlanTier: "pro",
          isTrialActive: false,
          trialDaysRemaining: null,
          trialEndsAt: null,
          hasStripeCustomer: true,
          hasSubscription: true,
          currentDbCount: 1,
          maxDatabases: 5,
        }),
      });
    }

    // 12. GET /api/databases/:id/alerts/active
    if (path.includes("/alerts/active")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ alerts: [] }),
      });
    }

    if (path === `/api/databases/${MOCK_DB_ID}/hints`) return json(hints());
    if (path === `/api/databases/${MOCK_DB_ID}/incidents`) return json(incidentList(url.searchParams));
    const [, incidentId] = path.match(/\/incidents\/([^/]+)$/) ?? [];
    if (incidentId) {
      const found = incidentDetail(incidentId);
      return found ? json(found) : route.fulfill({ status: 404, json: { error: "Incident not found" } });
    }

    // 14. GET /api/databases/:id/sessions
    if (path.includes("/sessions")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(sessionsOf(url.searchParams.get("snapshotId"))),
      });
    }

    // 15. GET /api/databases/:id/snapshots
    if (path.includes("/snapshots")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ snapshots: snapshotsBetween(MOCK_DB_ID, url.searchParams) }),
      });
    }

    const [, empty] = Object.entries(EMPTY_RESPONSES).find(([end]) => path.endsWith(end)) ?? [];
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(empty ?? {}),
    });
  });
}
