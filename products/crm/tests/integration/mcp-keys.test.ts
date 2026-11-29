import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";
import {
  authenticateApiKey,
  createApiKey,
  listApiKeys,
  revokeApiKey,
} from "@/modules/mcp-keys/service";

/**
 * Locks in the MCP API-key security path: a raw key authenticates to its owner,
 * the raw key is never stored (only its hash), revoked keys stop working, and a
 * disabled user's key is refused (fail-closed).
 */
describe("mcp api keys integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let userId: string;
  let disabledUserId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    userId = newId("usr");
    disabledUserId = newId("usr");
    await db.insert(schema.users).values([
      { id: userId, email: `${userId}@test.local`, name: "Key Owner", role: "member" },
      {
        id: disabledUserId,
        email: `${disabledUserId}@test.local`,
        name: "Disabled Owner",
        role: "member",
        disabledAt: new Date(),
      },
    ]);
  });

  afterAll(async () => {
    await db.delete(schema.users).where(
      // cascade removes the keys
      (await import("drizzle-orm")).inArray(schema.users.id, [userId, disabledUserId]),
    );
    await sql.end({ timeout: 5 });
  });

  it("mints a key that authenticates to its owner", async () => {
    const { token, row } = await createApiKey(db, userId, "My laptop");
    expect(token).toMatch(/^fmk_/);
    expect(row.prefix).toBe(token.slice(0, 12));
    const auth = await authenticateApiKey(db, token);
    expect(auth).toMatchObject({ userId });
  });

  it("never stores the raw key (only a hash) and lists without it", async () => {
    const { token } = await createApiKey(db, userId, "Second key");
    const keys = await listApiKeys(db, userId);
    // listApiKeys returns no hash/token field at all
    for (const k of keys) {
      expect(JSON.stringify(k)).not.toContain(token);
      expect(k).not.toHaveProperty("tokenHash");
    }
    expect(keys.length).toBeGreaterThanOrEqual(2);
  });

  it("rejects an unknown key", async () => {
    expect(await authenticateApiKey(db, "fmk_nope")).toBeNull();
    expect(await authenticateApiKey(db, "")).toBeNull();
  });

  it("stops working once revoked, and reports the revocation", async () => {
    const { token, row } = await createApiKey(db, userId, "To revoke");
    expect(await authenticateApiKey(db, token)).toMatchObject({ userId });
    expect(await revokeApiKey(db, userId, row.id)).toBe(true); // really revoked
    expect(await authenticateApiKey(db, token)).toBeNull();
    expect(await revokeApiKey(db, userId, row.id)).toBe(false); // re-revoke is a no-op
  });

  it("cannot be revoked by another user (scoped) — and reports no-op", async () => {
    const { token, row } = await createApiKey(db, userId, "Mine");
    expect(await revokeApiKey(db, disabledUserId, row.id)).toBe(false); // wrong owner → no-op
    expect(await authenticateApiKey(db, token)).toMatchObject({ userId });
    expect(await revokeApiKey(db, userId, row.id)).toBe(true); // owner can, cleanup
  });

  it("refuses a key whose owner is disabled, naming the creator gate's cause", async () => {
    const { token } = await createApiKey(db, disabledUserId, "Disabled user's key");
    expect(await authenticateApiKey(db, token)).toEqual({ refused: "creator_off" });
  });
});
