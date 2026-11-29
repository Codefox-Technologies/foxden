import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Migration 0031 and `modules/llm/evaluated.ts` against real Postgres: the
 * per-(app, tier) list of evaluated models the gateway reports on, who marked
 * each and when, the audit rows, and the routing editor's warning.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */
describe("evaluated models", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let drizzle: typeof import("drizzle-orm");
  let evaluated: typeof import("@/modules/llm/evaluated");
  const orgId = newId("org");
  const ownerId = newId("idn");

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    drizzle = await import("drizzle-orm");
    evaluated = await import("@/modules/llm/evaluated");
    await db.delete(schema.llmEvaluatedModels);
    await db.insert(schema.orgs).values({ id: orgId, name: `Org ${orgId}`, kind: "client" });
    await db.insert(schema.identities).values({ id: ownerId, email: `${ownerId}@test.local`, name: "Olive Owner", orgId });
  });

  afterAll(async () => {
    await db.delete(schema.llmEvaluatedModels);
    await db.delete(schema.identities).where(drizzle.eq(schema.identities.id, ownerId));
    await db.delete(schema.orgs).where(drizzle.eq(schema.orgs.id, orgId));
  });

  // This run's rows only: audit_log is append-only and outlives earlier runs.
  const audits = (entityId: string) =>
    db
      .select({ action: schema.auditLog.action, actor: schema.auditLog.actorIdentityId, before: schema.auditLog.before, after: schema.auditLog.after })
      .from(schema.auditLog)
      .where(
        drizzle.and(
          drizzle.eq(schema.auditLog.entityType, "llm_evaluated_model"),
          drizzle.eq(schema.auditLog.entityId, entityId),
          drizzle.eq(schema.auditLog.actorIdentityId, ownerId),
        ),
      )
      .orderBy(schema.auditLog.createdAt);

  it("starts with nothing evaluated: the gateway would answer false for Culpeo's replies", async () => {
    expect(await evaluated.isModelEvaluated(db, "communications", "fast", "claude-haiku-4-5")).toBe(false);
    expect(await evaluated.listEvaluatedModels(db)).toEqual([]);
  });

  it("marks a model for one app and tier only, with who and when, and audits it", async () => {
    expect(await evaluated.markModelEvaluated(db, { app: "communications", tier: "fast", model: "claude-haiku-4-5", actorIdentityId: ownerId })).toBe(true);

    expect(await evaluated.isModelEvaluated(db, "communications", "fast", "claude-haiku-4-5")).toBe(true);
    // Per app and per tier: a mark vouches for nothing else.
    expect(await evaluated.isModelEvaluated(db, "communications", "best", "claude-haiku-4-5")).toBe(false);
    expect(await evaluated.isModelEvaluated(db, "fennec", "fast", "claude-haiku-4-5")).toBe(false);
    expect(await evaluated.isModelEvaluated(db, "communications", "fast", "claude-sonnet-5")).toBe(false);

    const [row] = await evaluated.listEvaluatedModels(db);
    expect(row).toMatchObject({ app: "communications", tier: "fast", model: "claude-haiku-4-5", markedByName: "Olive Owner", markedByEmail: `${ownerId}@test.local` });
    expect(row?.markedAt).toBeInstanceOf(Date);
    expect(await audits("communications:fast:claude-haiku-4-5")).toEqual([
      { action: "llm_evaluated_model.marked", actor: ownerId, before: null, after: { app: "communications", tier: "fast", model: "claude-haiku-4-5" } },
    ]);
  });

  it("marking the same model twice is a no-op, not a second row or audit", async () => {
    expect(await evaluated.markModelEvaluated(db, { app: "communications", tier: "fast", model: "claude-haiku-4-5", actorIdentityId: ownerId })).toBe(false);
    expect(await evaluated.listEvaluatedModels(db)).toHaveLength(1);
    expect(await audits("communications:fast:claude-haiku-4-5")).toHaveLength(1);
  });

  it("refuses a model the gateway could never answer with (attack: vouching for a typo or a classifier)", async () => {
    await expect(evaluated.markModelEvaluated(db, { app: "communications", tier: "fast", model: "claude-haiku-4.5", actorIdentityId: ownerId })).rejects.toMatchObject({ code: "invalid_model" });
    await expect(evaluated.markModelEvaluated(db, { app: "communications", tier: "fast", model: "jev-1.13.0", actorIdentityId: ownerId })).rejects.toMatchObject({ code: "invalid_model" });
    await expect(evaluated.markModelEvaluated(db, { app: "communications", tier: "decide", model: "claude-haiku-4-5", actorIdentityId: ownerId })).rejects.toMatchObject({ code: "invalid_tier" });
    expect(await evaluated.listEvaluatedModels(db)).toHaveLength(1);
  });

  it("warns before routing Culpeo's fast tier to a model not marked for it, and only then", async () => {
    const warning = await evaluated.routingEvaluationWarning(db, { app: "communications", tier: "fast", model: "claude-sonnet-5" });
    expect(warning).toContain("claude-sonnet-5 is not marked evaluated for Culpeo's fast tier");
    expect(warning).toContain("withholds every visitor reply and hands the conversation to people");
    expect(warning).toContain('"Route anyway"');
    // The evaluated model: nothing to warn about.
    expect(await evaluated.routingEvaluationWarning(db, { app: "communications", tier: "fast", model: "claude-haiku-4-5" })).toBeNull();
    // Culpeo's summaries (best) and every other product's tiers need no mark.
    expect(await evaluated.routingEvaluationWarning(db, { app: "communications", tier: "best", model: "claude-sonnet-5" })).toBeNull();
    expect(await evaluated.routingEvaluationWarning(db, { app: "fennec", tier: "fast", model: "claude-sonnet-5" })).toBeNull();
  });

  it("unmarking takes it back from the next call, audited", async () => {
    expect(await evaluated.unmarkModelEvaluated(db, { app: "communications", tier: "fast", model: "claude-haiku-4-5", actorIdentityId: ownerId })).toBe(true);
    expect(await evaluated.isModelEvaluated(db, "communications", "fast", "claude-haiku-4-5")).toBe(false);
    expect(await evaluated.unmarkModelEvaluated(db, { app: "communications", tier: "fast", model: "claude-haiku-4-5", actorIdentityId: ownerId })).toBe(false);
    expect((await audits("communications:fast:claude-haiku-4-5")).map((row) => row.action)).toEqual([
      "llm_evaluated_model.marked",
      "llm_evaluated_model.unmarked",
    ]);
  });

  it("a mark outlives the person who made it (marked_by is SET NULL, not a cascade)", async () => {
    const leaverId = newId("idn");
    await db.insert(schema.identities).values({ id: leaverId, email: `${leaverId}@test.local`, orgId });
    await evaluated.markModelEvaluated(db, { app: "communications", tier: "fast", model: "claude-sonnet-5", actorIdentityId: leaverId });
    await db.delete(schema.identities).where(drizzle.eq(schema.identities.id, leaverId));
    expect(await evaluated.isModelEvaluated(db, "communications", "fast", "claude-sonnet-5")).toBe(true);
    expect((await evaluated.listEvaluatedModels(db))[0]).toMatchObject({ model: "claude-sonnet-5", markedByEmail: null });
  });
});
