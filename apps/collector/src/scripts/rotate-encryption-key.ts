/**
 * Re-encrypts saved connection strings from OLD_ENCRYPTION_KEY to ENCRYPTION_KEY.
 * Stop the collector and back up the database first.
 *
 *   OLD_ENCRYPTION_KEY=... pnpm --filter @pgvitals/collector encryption:rotate            # dry run
 *   OLD_ENCRYPTION_KEY=... pnpm --filter @pgvitals/collector encryption:rotate --apply
 */
import { config } from "../config.js";
import { rotateEncryptionKey } from "../lib/key-rotation.js";

const apply = process.argv.includes("--apply");
try {
  const count = await rotateEncryptionKey(process.env.OLD_ENCRYPTION_KEY ?? "", config.encryptionKey, apply);
  console.log(
    apply
      ? `Re-encrypted ${count} database(s) with the new key.`
      : `Dry run: ${count} database(s) can be re-encrypted. Add --apply to do it.`
  );
  process.exit(0);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
