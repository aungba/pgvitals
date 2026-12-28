import { and, eq, gte, lte } from "drizzle-orm";
import { db, dbHealthSnapshots } from "@pgvitals/db";
import { added } from "./counters.js";

/* ===================================================================
   Rollbacks — judged by their share of all transactions. A busy service
   rolls back thousands without a problem, a quiet one shouldn't.
   =================================================================== */

/** What was added between two checks. */
export interface Transactions {
  commits: number;
  rollbacks: number;
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const MIN_PERCENT = 10;
/** Per check. Fewer say little about the share. */
const MIN_ROLLBACKS = 50;
/** An hour of checks, before "usual" means anything. */
const MIN_CHECKS = 12;
const RISE = 3;

export const rollbackPercent = ({ commits, rollbacks }: Transactions) =>
  commits + rollbacks > 0 ? (rollbacks / (commits + rollbacks)) * 100 : 0;

const isHigh = (t: Transactions) => t.rollbacks >= MIN_ROLLBACKS && rollbackPercent(t) >= MIN_PERCENT;

/** `usual` are the checks before this one. Only a sudden rise is an error. */
export function judgeRollbacks(now: Transactions, usual: Transactions[]): "error" | "warning" | null {
  if (!isHigh(now)) return null;
  if (usual.length < MIN_CHECKS) return "warning";
  const shares = usual.map(rollbackPercent).sort((a, b) => a - b);
  return rollbackPercent(now) >= RISE * shares[Math.floor(shares.length / 2)] ? "error" : "warning";
}

/** One entry per check that has one before it. */
export function transactionsBetween(rows: { commits: number | null; rollbacks: number | null }[]): Transactions[] {
  const known = rows.filter((r): r is Transactions => r.commits !== null && r.rollbacks !== null);
  return known.slice(1).map((r, i) => ({ commits: added(r.commits, known[i].commits), rollbacks: added(r.rollbacks, known[i].rollbacks) }));
}

async function checksBefore(monitoredDbId: string, to: Date, length: number): Promise<Transactions[]> {
  const h = dbHealthSnapshots;
  return transactionsBetween(
    await db.select({ commits: h.xactCommit, rollbacks: h.xactRollback }).from(h)
      .where(and(eq(h.monitoredDbId, monitoredDbId), gte(h.capturedAt, new Date(to.getTime() - length)), lte(h.capturedAt, to)))
      .orderBy(h.capturedAt)
  );
}

export const usualRollbacks = (monitoredDbId: string, to: Date) => checksBefore(monitoredDbId, to, DAY);

/** A high share in the hour before a moment, or null. */
export async function highRollbacks(monitoredDbId: string, at: Date): Promise<{ percent: number; count: number } | null> {
  const checks = await checksBefore(monitoredDbId, at, HOUR);
  const sum = checks.reduce((a, b) => ({ commits: a.commits + b.commits, rollbacks: a.rollbacks + b.rollbacks }), { commits: 0, rollbacks: 0 });
  // Without a check that stood out, Server events would have nothing to show for it
  return checks.some(isHigh) && rollbackPercent(sum) >= MIN_PERCENT ? { percent: rollbackPercent(sum), count: sum.rollbacks } : null;
}
