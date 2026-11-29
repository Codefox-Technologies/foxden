import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Migration 0036 and `modules/llm/keys.ts` against real Postgres: a pasted
 * vendor key is stored encrypted, read back only by the gateway, replaced per
 * vendor, removed, and audited by vendor, never by value. Every key here is a
 * made-up string of the right shape.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */
describe("pasted vendor keys", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let drizzle: typeof import("drizzle-orm");
  let keys: typeof import("@/modules/llm/keys");
  const orgId = newId("org");
  const ownerId = newId("idn");
  const FIRST = `sk-ant-${"a".repeat(40)}`;
  const SECOND = `sk-ant-${"b".repeat(40)}`;

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    drizzle = await import("drizzle-orm");
    keys = await import("@/modules/llm/keys");
    await db.delete(schema.llmProviderKeys);
    await db.insert(schema.orgs).values({ id: orgId, name: `Org ${orgId}`, kind: "client" });
    await db.insert(schema.identities).values({ id: ownerId, email: `${ownerId}@test.local`, name: "Olive Owner", orgId });
  });

  afterAll(async () => {
    await db.delete(schema.llmProviderKeys);
    await db.delete(schema.identities).where(drizzle.eq(schema.identities.id, ownerId));
    await db.delete(schema.orgs).where(drizzle.eq(schema.orgs.id, orgId));
  });

  it("places, encrypts and reads back a key; the row never holds it in the clear", async () => {
    expect(await keys.saveProviderKey(db, { key: FIRST, actorIdentityId: ownerId })).toEqual({
      provider: "anthropic",
      via: "key_prefix",
      replaced: false,
    });
    const [row] = await db.select().from(schema.llmProviderKeys);
    expect(row!.keyEncrypted).not.toContain(FIRST.slice(7));
    expect((await keys.loadStoredProviderKeys(db)).get("anthropic")).toBe(FIRST);
    const listed = await keys.listProviderKeys(db);
    expect(listed).toEqual([expect.objectContaining({ provider: "anthropic", via: "key_prefix", addedByName: "Olive Owner" })]);
    expect(JSON.stringify(listed)).not.toContain(FIRST.slice(7));
  });

  it("replaces a vendor's key, and audits by vendor with no value anywhere", async () => {
    expect((await keys.saveProviderKey(db, { key: SECOND, actorIdentityId: ownerId })).replaced).toBe(true);
    expect((await keys.loadStoredProviderKeys(db)).get("anthropic")).toBe(SECOND);
    const audits = await db
      .select({ action: schema.auditLog.action, before: schema.auditLog.before, after: schema.auditLog.after })
      .from(schema.auditLog)
      .where(drizzle.and(drizzle.eq(schema.auditLog.entityType, "llm_provider_key"), drizzle.eq(schema.auditLog.actorIdentityId, ownerId)))
      .orderBy(schema.auditLog.createdAt);
    expect(audits.map((a) => a.action)).toEqual(["llm_provider_key.added", "llm_provider_key.replaced"]);
    const text = JSON.stringify(audits);
    expect(text).not.toContain(FIRST.slice(7));
    expect(text).not.toContain(SECOND.slice(7));
  });

  it("refuses a key it cannot place, writing nothing", async () => {
    await expect(keys.saveProviderKey(db, { key: `zz-${"c".repeat(30)}`, actorIdentityId: ownerId })).rejects.toBeInstanceOf(keys.ProviderKeyRefused);
    expect((await keys.listProviderKeys(db)).length).toBe(1);
  });

  it("removes a key, once", async () => {
    expect(await keys.removeProviderKey(db, { provider: "anthropic", actorIdentityId: ownerId })).toBe(true);
    expect(await keys.removeProviderKey(db, { provider: "anthropic", actorIdentityId: ownerId })).toBe(false);
    expect((await keys.loadStoredProviderKeys(db)).size).toBe(0);
  });
});
