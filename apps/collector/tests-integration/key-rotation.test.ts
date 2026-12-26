import { asc } from "drizzle-orm";
import { db, monitoredDatabases } from "@pgvitals/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decrypt, encrypt } from "../src/lib/encryption.js";
import { countReadable, rotateEncryptionKey } from "../src/lib/key-rotation.js";
import { createOrg, orgIds, removeCreatedOrgs } from "./helpers.js";

const OLD = "ab".repeat(32);
const NEW = "cd".repeat(32);

const stored = () => db.select().from(monitoredDatabases).orderBy(asc(monitoredDatabases.name));

let before: Set<string>;
beforeEach(async () => {
  before = await orgIds();
  await db.delete(monitoredDatabases);
  const { id: orgId } = await createOrg("Keys");
  await db.insert(monitoredDatabases).values([
    { orgId, name: "a", connectionStringEncrypted: encrypt("postgres://a", OLD) },
    {
      orgId,
      name: "b",
      connectionStringEncrypted: encrypt("postgres://b", OLD),
      pgbouncerConnectionStringEncrypted: encrypt("postgres://b-pooler", OLD),
    },
  ]);
});
afterEach(() => removeCreatedOrgs(before));

describe("rotateEncryptionKey", () => {
  it("re-encrypts both columns", async () => {
    expect(await rotateEncryptionKey(OLD, NEW, true)).toBe(2);
    const [a, b] = await stored();
    expect(decrypt(a.connectionStringEncrypted, NEW)).toBe("postgres://a");
    expect(a.pgbouncerConnectionStringEncrypted).toBeNull();
    expect(decrypt(b.connectionStringEncrypted, NEW)).toBe("postgres://b");
    expect(decrypt(b.pgbouncerConnectionStringEncrypted!, NEW)).toBe("postgres://b-pooler");
    expect(await countReadable(NEW)).toEqual({ total: 2, readable: 2 });
    expect(await countReadable(OLD)).toEqual({ total: 2, readable: 0 });
  });

  it("changes nothing in a dry run", async () => {
    const original = await stored();
    expect(await rotateEncryptionKey(OLD, NEW, false)).toBe(2);
    expect(await stored()).toEqual(original);
  });

  it("changes nothing if one row can't be decrypted", async () => {
    const { id: orgId } = await createOrg("Other key");
    await db
      .insert(monitoredDatabases)
      .values({ orgId, name: "c", connectionStringEncrypted: encrypt("postgres://c", "ef".repeat(32)) });
    const original = await stored();
    await expect(rotateEncryptionKey(OLD, NEW, true)).rejects.toThrow(/Nothing was changed/);
    expect(await stored()).toEqual(original);
  });

  it("refuses an unusable new key", async () => {
    await expect(rotateEncryptionKey(OLD, "short", true)).rejects.toThrow(/64 hex/);
  });
});
