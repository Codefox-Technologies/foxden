import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Migration 0021 (stage 10): Cape's summaries pin `claude-opus-5-5` and fail
 * any answer from another model, so the seeded `(cape, best)` row must survive
 * `resolveRouting`'s checks (a known, priced, keyed model) rather than fall
 * back to the default `claude-sonnet-5`.
 */
describe("the seeded (cape, best) route", () => {
  it("resolves to claude-opus-5-5, and cape is enabled", async () => {
    const { db } = await import("@/db/client");
    const { resolveRouting } = await import("@/modules/llm/policy");
    const { resolveAppLimits } = await import("@/modules/llm/limits");
    expect(await resolveRouting(db, "cape", "best")).toEqual({ model: "claude-opus-5-5", maxOutputTokens: 8192 });
    expect((await resolveAppLimits(db, "cape")).enabled).toBe(true);
  });
});

/**
 * `upsertRoutingPolicy`'s transactional guarantee against real Postgres: the
 * policy write and its audit row commit together or not at all.
 *
 * The forced failure is a real one, not a mock: `actorIdentityId` is passed as
 * an id with no matching `identities` row, so `writeAudit`'s insert violates
 * `audit_log`'s foreign key — inside the same transaction as the policy
 * write. If the two statements were not in one transaction, the policy write
 * would survive this; the whole point of this test is that it does not.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

describe("upsertRoutingPolicy rolls back atomically with its audit row", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let and: typeof import("drizzle-orm").and;
  let policy: typeof import("@/modules/llm/policy");

  const NONEXISTENT_IDENTITY_ID = "idn_does_not_exist_00000000";

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq, and } = await import("drizzle-orm"));
    policy = await import("@/modules/llm/policy");
  });

  afterAll(async () => {
    await db
      .delete(schema.llmRoutingPolicy)
      .where(
        and(eq(schema.llmRoutingPolicy.app, "pulse"), eq(schema.llmRoutingPolicy.tier, "fast")),
      );
  });

  it("rolls back a brand-new row when the audit write fails (attack: broken transaction boundary)", async () => {
    await expect(
      policy.upsertRoutingPolicy(db, {
        app: "pulse",
        tier: "fast",
        model: "claude-haiku-4-5",
        maxOutputTokens: 512,
        actorIdentityId: NONEXISTENT_IDENTITY_ID,
      }),
    ).rejects.toBeTruthy();

    const rows = await db
      .select({ id: schema.llmRoutingPolicy.id })
      .from(schema.llmRoutingPolicy)
      .where(
        and(eq(schema.llmRoutingPolicy.app, "pulse"), eq(schema.llmRoutingPolicy.tier, "fast")),
      );
    // No row must have landed — the insert and the failed audit write are one
    // transaction.
    expect(rows).toHaveLength(0);
  });

  it("rolls back an update to an existing row when the audit write fails", async () => {
    // A real, findable actor for the successful setup write.
    const orgId = newId("org");
    const identityId = newId("idn");
    await db.insert(schema.orgs).values({ id: orgId, name: `Org ${orgId}`, kind: "client" });
    await db
      .insert(schema.identities)
      .values({ id: identityId, email: `${identityId}@test.local`, orgId });

    await policy.upsertRoutingPolicy(db, {
      app: "pulse",
      tier: "fast",
      model: "claude-haiku-4-5",
      maxOutputTokens: 512,
      actorIdentityId: identityId,
    });

    // Now attempt an update with a bogus actor — this must fail AND leave the
    // row exactly as the successful write above left it.
    await expect(
      policy.upsertRoutingPolicy(db, {
        app: "pulse",
        tier: "fast",
        model: "claude-opus-5",
        maxOutputTokens: 8192,
        actorIdentityId: NONEXISTENT_IDENTITY_ID,
      }),
    ).rejects.toBeTruthy();

    const rows = await db
      .select({ model: schema.llmRoutingPolicy.model, maxOutputTokens: schema.llmRoutingPolicy.maxOutputTokens })
      .from(schema.llmRoutingPolicy)
      .where(
        and(eq(schema.llmRoutingPolicy.app, "pulse"), eq(schema.llmRoutingPolicy.tier, "fast")),
      );
    expect(rows[0]?.model).toBe("claude-haiku-4-5");
    expect(rows[0]?.maxOutputTokens).toBe(512);

    await db.delete(schema.identities).where(eq(schema.identities.id, identityId));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
  });

  it("commits both the policy row and the audit row together on success", async () => {
    const orgId = newId("org");
    const identityId = newId("idn");
    await db.insert(schema.orgs).values({ id: orgId, name: `Org ${orgId}`, kind: "client" });
    await db
      .insert(schema.identities)
      .values({ id: identityId, email: `${identityId}@test.local`, orgId });

    await policy.upsertRoutingPolicy(db, {
      app: "management",
      tier: "best",
      model: "claude-opus-5",
      maxOutputTokens: 4096,
      actorIdentityId: identityId,
    });

    const [policyRows, auditRows] = await Promise.all([
      db
        .select({ model: schema.llmRoutingPolicy.model })
        .from(schema.llmRoutingPolicy)
        .where(
          and(
            eq(schema.llmRoutingPolicy.app, "management"),
            eq(schema.llmRoutingPolicy.tier, "best"),
          ),
        ),
      db
        .select({ id: schema.auditLog.id })
        .from(schema.auditLog)
        .where(eq(schema.auditLog.entityId, "management:best")),
    ]);

    expect(policyRows[0]?.model).toBe("claude-opus-5");
    expect(auditRows.length).toBeGreaterThanOrEqual(1);

    await db
      .delete(schema.llmRoutingPolicy)
      .where(
        and(
          eq(schema.llmRoutingPolicy.app, "management"),
          eq(schema.llmRoutingPolicy.tier, "best"),
        ),
      );
    await db.delete(schema.auditLog).where(eq(schema.auditLog.entityId, "management:best"));
    await db.delete(schema.identities).where(eq(schema.identities.id, identityId));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
  });
});

describe("clearRoutingPolicy removes an override and audits it in one transaction", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let and: typeof import("drizzle-orm").and;
  let policy: typeof import("@/modules/llm/policy");

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq, and } = await import("drizzle-orm"));
    policy = await import("@/modules/llm/policy");
  });

  afterAll(async () => {
    await db
      .delete(schema.llmRoutingPolicy)
      .where(
        and(eq(schema.llmRoutingPolicy.app, "pulse"), eq(schema.llmRoutingPolicy.tier, "best")),
      );
    await db.delete(schema.auditLog).where(eq(schema.auditLog.entityId, "pulse:best"));
    await sql.end();
  });

  it("returns false and writes no audit row when there is no override to clear", async () => {
    const removed = await policy.clearRoutingPolicy(db, {
      app: "pulse",
      tier: "best",
      actorIdentityId: null,
    });
    expect(removed).toBe(false);

    const auditRows = await db
      .select({ id: schema.auditLog.id })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.entityId, "pulse:best"));
    expect(auditRows).toHaveLength(0);
  });

  it("deletes the override and commits its audit row together", async () => {
    const orgId = newId("org");
    const identityId = newId("idn");
    await db.insert(schema.orgs).values({ id: orgId, name: `Org ${orgId}`, kind: "client" });
    await db
      .insert(schema.identities)
      .values({ id: identityId, email: `${identityId}@test.local`, orgId });

    await policy.upsertRoutingPolicy(db, {
      app: "pulse",
      tier: "best",
      model: "claude-opus-5",
      maxOutputTokens: 4096,
      actorIdentityId: identityId,
    });

    const removed = await policy.clearRoutingPolicy(db, {
      app: "pulse",
      tier: "best",
      actorIdentityId: identityId,
    });
    expect(removed).toBe(true);

    const [policyRows, auditRows] = await Promise.all([
      db
        .select({ id: schema.llmRoutingPolicy.id })
        .from(schema.llmRoutingPolicy)
        .where(
          and(eq(schema.llmRoutingPolicy.app, "pulse"), eq(schema.llmRoutingPolicy.tier, "best")),
        ),
      db
        .select({ action: schema.auditLog.action })
        .from(schema.auditLog)
        .where(eq(schema.auditLog.entityId, "pulse:best")),
    ]);

    expect(policyRows).toHaveLength(0);
    expect(auditRows.some((r) => r.action === "llm_routing_policy.cleared")).toBe(true);

    await db.delete(schema.auditLog).where(eq(schema.auditLog.entityId, "pulse:best"));
    await db.delete(schema.identities).where(eq(schema.identities.id, identityId));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
  });
});

