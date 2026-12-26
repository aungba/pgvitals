/**
 * Checks that ENCRYPTION_KEY is usable and can decrypt the saved connection strings.
 * Read-only. Exits with an error if the collector would refuse to start, or if the
 * key can't decrypt anything that is saved.
 *
 *   pnpm --filter @pgvitals/collector encryption:check
 */
import { config } from "../config.js";
import { encryptionKeyProblem } from "../lib/encryption.js";
import { countReadable } from "../lib/key-rotation.js";

const problem = encryptionKeyProblem(config.encryptionKey);
if (problem) {
  console.error(`${problem}.`);
  process.exit(1);
}

const { total, readable } = await countReadable(config.encryptionKey);
console.log(`ENCRYPTION_KEY is usable and decrypts ${readable} of ${total} saved database(s).`);
if (total > 0 && readable === 0) {
  console.error("It can't decrypt any of them, so this is probably the wrong key.");
  process.exit(1);
}
process.exit(0);
