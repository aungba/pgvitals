import { db, monitoredDatabases } from "@pgvitals/db";
import { eq } from "drizzle-orm";
import { decrypt, encrypt, encryptionKeyProblem } from "./encryption.js";

const encryptedColumns = {
  id: monitoredDatabases.id,
  connectionStringEncrypted: monitoredDatabases.connectionStringEncrypted,
  pgbouncerConnectionStringEncrypted: monitoredDatabases.pgbouncerConnectionStringEncrypted,
};

/** Counts how many monitored databases have connection strings this key can decrypt. */
export async function countReadable(key: string): Promise<{ total: number; readable: number }> {
  const rows = await db.select(encryptedColumns).from(monitoredDatabases);
  const readable = rows.filter((row) => {
    try {
      decrypt(row.connectionStringEncrypted, key);
      if (row.pgbouncerConnectionStringEncrypted) decrypt(row.pgbouncerConnectionStringEncrypted, key);
      return true;
    } catch {
      return false;
    }
  });
  return { total: rows.length, readable: readable.length };
}

/**
 * Re-encrypts every saved connection string with a new key.
 * All or nothing: a row the old key can't decrypt throws and undoes the rest.
 * Without `apply`, everything is checked but nothing is saved.
 */
export async function rotateEncryptionKey(oldKey: string, newKey: string, apply: boolean): Promise<number> {
  const problem = encryptionKeyProblem(newKey);
  if (problem) throw new Error(problem);

  return db.transaction(async (tx) => {
    const rows = await tx.select(encryptedColumns).from(monitoredDatabases).for("update");
    for (const row of rows) {
      const reencrypt = (value: string) => {
        try {
          return encrypt(decrypt(value, oldKey), newKey);
        } catch {
          throw new Error(`OLD_ENCRYPTION_KEY can't decrypt database ${row.id}. Nothing was changed.`);
        }
      };
      const values = {
        connectionStringEncrypted: reencrypt(row.connectionStringEncrypted),
        pgbouncerConnectionStringEncrypted:
          row.pgbouncerConnectionStringEncrypted && reencrypt(row.pgbouncerConnectionStringEncrypted),
      };
      if (apply) {
        await tx.update(monitoredDatabases).set(values).where(eq(monitoredDatabases.id, row.id));
      }
    }
    return rows.length;
  });
}
