import { and, eq } from "drizzle-orm";
import { db, monitoredDatabases } from "@pgvitals/db";

/** Every /api/databases/:id route must check this before using the id. */
export async function verifyDbOwnership(dbId: string, orgId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: monitoredDatabases.id })
    .from(monitoredDatabases)
    .where(and(eq(monitoredDatabases.id, dbId), eq(monitoredDatabases.orgId, orgId)))
    .limit(1);
  return !!row;
}
