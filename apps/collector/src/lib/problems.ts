import { and, desc, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
import { alerts, db, rootCauseHints } from "@pgvitals/db";
import { generateFingerprint, hintToAlertType } from "../alerting/fingerprint.js";
import type { GeneratedHint } from "../collector/rules-engine.js";
import { config } from "../config.js";

/* ===================================================================
   Problems — what was wrong at a moment: the alerts that were open, and
   the hints of that moment's snapshot that no alert covers. Databases
   without alert rules only have hints.
   =================================================================== */

export interface Problem {
  id: string;
  /** The alert type, or the hint's rule when no alert type exists for it. */
  type: string;
  severity: "warning" | "critical";
  /** Only hints have one. */
  title: string | null;
  description: string | null;
  details: Record<string, unknown>;
  /** When its alert fired. Null for a hint without an alert. */
  since: Date | null;
}

/** Enough for every group of problems; one stuck pool can cause hundreds of the same. */
const MAX_PER_DATABASE = 200;
/** Alerts of a snapshot are fired and resolved shortly after it. */
const EVALUATION_MS = Math.min(5_000, config.pollingIntervalMs / 2);

/** @param at the moment to look at when there is no snapshot. Leave both out for "now". */
export async function problemsAt(
  monitoredDbId: string,
  snapshot: { id: string; timestamp: Date } | null,
  at?: Date
): Promise<Problem[]> {
  const moment = at && (snapshot ? new Date(snapshot.timestamp.getTime() + EVALUATION_MS) : at);
  const [open, hints] = await Promise.all([
    db.select().from(alerts)
      .where(and(
        eq(alerts.monitoredDbId, monitoredDbId),
        moment
          ? and(lte(alerts.firedAt, moment), or(isNull(alerts.resolvedAt), gt(alerts.resolvedAt, moment)))
          : isNull(alerts.resolvedAt)
      ))
      .orderBy(desc(alerts.firedAt)).limit(MAX_PER_DATABASE),
    snapshot
      ? db.select().from(rootCauseHints)
          .where(and(
            eq(rootCauseHints.monitoredDbId, monitoredDbId),
            eq(rootCauseHints.snapshotId, snapshot.id),
            inArray(rootCauseHints.severity, ["warning", "critical"])
          ))
          .limit(MAX_PER_DATABASE)
      : [],
  ]);

  const problems = new Map<string, Problem>();
  for (const a of open) {
    problems.set(a.fingerprint, {
      id: a.id,
      type: a.alertType,
      severity: a.severity as Problem["severity"],
      title: null,
      description: a.rootCauseHint,
      details: (a.details ?? {}) as Record<string, unknown>,
      since: a.firedAt,
    });
  }
  for (const h of hints) {
    const details = (h.metadata ?? {}) as Record<string, unknown>;
    // The fingerprint is unknown:… for rules without an alert type, so two of those need the hint's id
    const known = hintToAlertType(h.ruleType);
    const key = known ? generateFingerprint(monitoredDbId, { ...h, metadata: details } as GeneratedHint) : h.id;
    const alert = problems.get(key);
    // An alert keeps the measurements it fired with. The hint has those of this moment.
    problems.set(key, {
      id: alert?.id ?? h.id,
      type: known ?? h.ruleType,
      severity: h.severity as Problem["severity"],
      title: h.title,
      description: h.description,
      details,
      since: alert?.since ?? null,
    });
  }
  return [...problems.values()].sort(
    (a, b) => Number(b.severity === "critical") - Number(a.severity === "critical")
  );
}
