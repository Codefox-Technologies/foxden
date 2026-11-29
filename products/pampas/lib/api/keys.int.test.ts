import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createApiKey, keyPlaintextShape, revokeApiKey, verifyBearer } from "@/lib/api/keys";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { db, sql } from "@/lib/db/client";
import { apiKeys, users } from "@/lib/db/schema";
import { resetDb } from "@/lib/test/db";

const USER_ID = "usr_api_keys_int";

describe("api keys mint/verify/revoke", () => {
  beforeEach(async () => {
    await resetDb();
    await db.insert(users).values({
      id: USER_ID,
      email: "api-keys@example.test",
      name: "Key Minter",
      passwordHash: "not-used-in-this-test",
      role: "admin",
    });
  });

  it("mints a pfk_ key, stores only the digest, and verify accepts it", async () => {
    const { id, key } = await createApiKey(db, {
      label: "ci reader",
      createdBy: USER_ID,
      scope: "read",
    });
    expect(key).toMatch(keyPlaintextShape);

    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    expect(row.digestSha256).toBe(sha256Hex(key));
    expect(Object.values(row)).not.toContain(key); // the plaintext never lands in the row
    expect(row.lastUsedAt).toBeNull();

    const result = await verifyBearer(db, key);
    if (!result.ok) throw new Error(`expected acceptance, got ${result.cause}`);
    expect(result.key.id).toBe(id);
    expect(result.key.scope).toBe("read");
    expect(result.key.lastUsedAt).not.toBeNull();
  });

  it("revoke sets revokedAt (never deletes) and verify answers revoked", async () => {
    const { id, key } = await createApiKey(db, {
      label: "to revoke",
      createdBy: USER_ID,
      scope: "readwrite",
    });
    await revokeApiKey(db, id);

    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    expect(row.revokedAt).not.toBeNull();

    expect(await verifyBearer(db, key)).toEqual({ ok: false, cause: "revoked" });
  });

  it("distinguishes malformed from unknown", async () => {
    expect(await verifyBearer(db, "garbage")).toEqual({ ok: false, cause: "malformed" });
    expect(await verifyBearer(db, "csk_abcdefghijklmnopqrstuvwxyz012345")).toEqual({
      ok: false,
      cause: "malformed",
    });
    expect(await verifyBearer(db, "pfk_abcdefghijklmnopqrstuvwxyz012345")).toEqual({
      ok: false,
      cause: "unknown",
    });
  });

  it("bumps lastUsedAt only on acceptance", async () => {
    const { id, key } = await createApiKey(db, {
      label: "revoked stays unused",
      createdBy: USER_ID,
      scope: "read",
    });
    await revokeApiKey(db, id);

    await verifyBearer(db, key);
    await verifyBearer(db, key);

    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    expect(row.lastUsedAt).toBeNull();
  });

  it("the 0009 scope check refuses anything outside read/readwrite", async () => {
    await expect(
      sql`INSERT INTO api_keys (id, label, digest_sha256, created_by, scope)
          VALUES ('key_badscope0009', 'bad', 'digest-badscope', ${USER_ID}, 'full')`,
    ).rejects.toThrow(/api_keys_scope_check/);
  });
});
