import { and, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { db, rootCauseHints, snapshots } from "@pgvitals/db";
import { hintToAlertType } from "../alerting/fingerprint.js";
import { config } from "../config.js";

/* ===================================================================
   Incidents — every check stores a hint for each problem it sees, so a
   session that is stuck for an hour has hundreds. Here they are one
   incident, with its first and last time.
   =================================================================== */

export interface Incident {
  /** Its latest hint, so it changes while the problem goes on. */
  id: string;
  /** Stays the same, also when the problem comes back later. */
  problem: string;
  /** The alert type, or the rule when no alert type exists for it. As in problems.ts. */
  type: string;
  ruleType: string;
  /** The worst it had. */
  severity: string;
  title: string;
  description: string;
  details: Record<string, unknown>;
  firstSeen: string;
  lastSeen: string;
  /** In how many checks it was seen. */
  checks: number;
  /** The latest check still saw it. */
  ongoing: boolean;
}

const MAX = 1000;
/** Seen again after a longer break, it is a new incident. Some checks run every few minutes. */
const GAP_SECONDS = Math.max(300, (config.pollingIntervalMs * 6) / 1000);

/** What makes two hints of a rule the same problem. Uses the same parts as generateFingerprint. */
const SAME = sql`concat_ws('|', rule_type,
  metadata->>'pid', metadata->>'blocked_pid', metadata->>'blocking_pid', metadata->>'root_pid',
  metadata->>'query_snippet', CASE WHEN rule_type = 'connection_hog' THEN metadata->>'application_name' END)`;

/** The newest first. `complete` is false when there were more. */
export async function incidentsBetween(
  monitoredDbId: string,
  { from, to }: { from: Date; to: Date }
): Promise<{ incidents: Incident[]; complete: boolean; checkedAt: string | null }> {
  const [groups, [latest]] = await Promise.all([
    db.execute(sql`
      WITH hints AS (
        SELECT id, severity, detected_at, ${SAME} AS same
        FROM root_cause_hints
        WHERE monitored_db_id = ${monitoredDbId} AND detected_at >= ${from.toISOString()}::timestamptz AND detected_at <= ${to.toISOString()}::timestamptz
      ), marked AS (
        SELECT *, detected_at - lag(detected_at) OVER (PARTITION BY same ORDER BY detected_at) > make_interval(secs => ${GAP_SECONDS}) AS again
        FROM hints
      ), numbered AS (
        SELECT *, count(*) FILTER (WHERE again) OVER (PARTITION BY same ORDER BY detected_at) AS nr FROM marked
      )
      SELECT
        (array_agg(id ORDER BY detected_at DESC))[1] AS id,
        md5(same) AS problem,
        min(detected_at)::text AS first_seen,
        max(detected_at)::text AS last_seen,
        count(*)::int AS checks,
        CASE max(CASE severity WHEN 'critical' THEN 2 WHEN 'warning' THEN 1 ELSE 0 END) WHEN 2 THEN 'critical' WHEN 1 THEN 'warning' ELSE 'info' END AS severity
      FROM numbered
      GROUP BY same, nr
      ORDER BY max(detected_at) DESC
      LIMIT ${MAX + 1}`) as unknown as Promise<{ id: string; problem: string; first_seen: string; last_seen: string; checks: number; severity: string }[]>,
    db
      .select({ id: snapshots.id, timestamp: snapshots.timestamp })
      .from(snapshots)
      .where(and(eq(snapshots.monitoredDbId, monitoredDbId), lte(snapshots.timestamp, new Date())))
      .orderBy(desc(snapshots.timestamp))
      .limit(1),
  ]);

  const shown = [...groups].slice(0, MAX);
  const rows = shown.length
    ? await db.select().from(rootCauseHints).where(inArray(rootCauseHints.id, shown.map((g) => g.id)))
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  // When collection has stopped, nobody knows whether it still goes on
  const fresh = !!latest && Date.now() - latest.timestamp.getTime() < GAP_SECONDS * 1000;

  return {
    complete: groups.length <= MAX,
    checkedAt: latest?.timestamp.toISOString() ?? null,
    incidents: shown.flatMap((g) => {
      const hint = byId.get(g.id);
      if (!hint) return [];
      return [{
        id: hint.id,
        problem: g.problem,
        type: hintToAlertType(hint.ruleType) ?? hint.ruleType,
        ruleType: hint.ruleType,
        severity: g.severity,
        title: hint.title,
        description: hint.description,
        details: (hint.metadata ?? {}) as Record<string, unknown>,
        firstSeen: new Date(g.first_seen).toISOString(),
        lastSeen: new Date(g.last_seen).toISOString(),
        checks: g.checks,
        ongoing: fresh && hint.snapshotId === latest.id,
      }];
    }),
  };
}
