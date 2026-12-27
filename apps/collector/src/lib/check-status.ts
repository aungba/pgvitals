import { eq, sql } from "drizzle-orm";
import { db, monitoredDatabases } from "@pgvitals/db";

/** Checks that can rightly find nothing. Without this, "found nothing" looks the same as "didn't run". */
export type Check = "replication" | "slots" | "pooler" | "indexes" | "schema";

export interface CheckStatus {
  /** When the check last worked. The rows it stored have this same time. */
  at: string | null;
  /** Why the latest run failed, or null if it worked. */
  error: string | null;
}

/** Pass `at` when the check worked, `error` when it didn't. */
export async function recordCheck(monitoredDbId: string, check: Check, result: { at: Date } | { error: string }) {
  const value = "at" in result ? { at: result.at.toISOString(), error: null } : result;
  await db
    .update(monitoredDatabases)
    .set({
      checkStatus: sql`${monitoredDatabases.checkStatus} || jsonb_build_object(${check}::text,
        COALESCE(${monitoredDatabases.checkStatus} -> ${check}::text, '{}'::jsonb) || ${JSON.stringify(value)}::text::jsonb)`,
    })
    .where(eq(monitoredDatabases.id, monitoredDbId));
}

export async function forgetCheck(monitoredDbId: string, check: Check) {
  await db
    .update(monitoredDatabases)
    .set({ checkStatus: sql`${monitoredDatabases.checkStatus} - ${check}::text` })
    .where(eq(monitoredDatabases.id, monitoredDbId));
}

export async function lastCheck(monitoredDbId: string, check: Check): Promise<CheckStatus> {
  const [row] = await db
    .select({ status: monitoredDatabases.checkStatus })
    .from(monitoredDatabases)
    .where(eq(monitoredDatabases.id, monitoredDbId));
  const found = (row?.status as Record<string, Partial<CheckStatus>> | undefined)?.[check];
  return { at: found?.at ?? null, error: found?.error ?? null };
}
