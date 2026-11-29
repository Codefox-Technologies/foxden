import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * `llm_app_limits` against real Postgres — the three things unit tests with a
 * fake `db` structurally cannot check:
 *
 *  1. **The CHECK constraints are real.** `limits.ts` refuses a zero or
 *     negative ceiling in application code; these assert the database refuses
 *     it too, so a hand-run `UPDATE` on the box cannot leave a row that
 *     `resolveLimitsFromRow` then has to paper over.
 *  2. **The kill switch round-trips.** `enabled = false` written by the editor
 *     is what `resolveAppLimits` reads back — the two halves of the feature
 *     agree through an actual column, not a mock's return value.
 *  3. **The audit row commits with the flip, or neither does** — the same
 *     transactional guarantee `llm-policy.test.ts` asserts for routing, forced
 *     the same real way (an `actorIdentityId` with no `identities` row, so
 *     `writeAudit`'s insert violates the FK inside the transaction).
 *
 * Uses `pulse` throughout: a recognized app id with no deployment and no
 * secret, so nothing this suite writes can affect a real product's row.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

describe("llm_app_limits", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let limits: typeof import("@/modules/llm/limits");

  const NONEXISTENT_IDENTITY_ID = "idn_does_not_exist_00000000";

  /** A real, findable actor — `writeAudit`'s FK needs one for the success cases. */
  async function makeActor(): Promise<{ orgId: string; identityId: string }> {
    const orgId = newId("org");
    const identityId = newId("idn");
    await db.insert(schema.orgs).values({ id: orgId, name: `Org ${orgId}`, kind: "client" });
    await db
      .insert(schema.identities)
      .values({ id: identityId, email: `${identityId}@test.local`, orgId });
    return { orgId, identityId };
  }

  async function dropActor({ orgId, identityId }: { orgId: string; identityId: string }) {
    await db.delete(schema.identities).where(eq(schema.identities.id, identityId));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    limits = await import("@/modules/llm/limits");
  });

  afterAll(async () => {
    await db.delete(schema.llmAppLimits).where(eq(schema.llmAppLimits.app, "pulse"));
    await db.delete(schema.auditLog).where(eq(schema.auditLog.entityId, "pulse"));
    await sql.end();
  });

  it("returns the permissive defaults for an app with no row — an empty table changes nothing", async () => {
    expect(await limits.resolveAppLimits(db, "pulse")).toEqual(limits.DEFAULT_LIMITS);
  });

  it("round-trips a disabled app through a real column", async () => {
    const actor = await makeActor();

    await limits.upsertAppLimits(db, {
      app: "pulse",
      enabled: false,
      dailyCallLimit: 25,
      monthlySpendLimitMicroUsd: 3_000_000,
      actorIdentityId: actor.identityId,
    });

    const resolved = await limits.resolveAppLimits(db, "pulse");
    expect(resolved).toMatchObject({
      enabled: false,
      dailyCallLimit: 25,
      monthlySpendLimitMicroUsd: 3_000_000,
      configured: true,
    });
    // And the gateway's own decision function refuses on that row.
    expect(limits.evaluateLimits(resolved, { dailyCalls: 0, monthlySpendMicroUsd: 0 })).toMatchObject(
      { allowed: false, code: "app_disabled" },
    );

    await db.delete(schema.llmAppLimits).where(eq(schema.llmAppLimits.app, "pulse"));
    await db.delete(schema.auditLog).where(eq(schema.auditLog.entityId, "pulse"));
    await dropActor(actor);
  });

  it("clears both ceilings back to their defaults when the editor submits blanks", async () => {
    const actor = await makeActor();

    await limits.upsertAppLimits(db, {
      app: "pulse",
      enabled: true,
      dailyCallLimit: 25,
      monthlySpendLimitMicroUsd: 3_000_000,
      actorIdentityId: actor.identityId,
    });
    await limits.upsertAppLimits(db, {
      app: "pulse",
      enabled: true,
      dailyCallLimit: null,
      monthlySpendLimitMicroUsd: null,
      actorIdentityId: actor.identityId,
    });

    expect(await limits.resolveAppLimits(db, "pulse")).toMatchObject({
      dailyCallLimit: limits.DEFAULT_DAILY_CALL_LIMIT,
      monthlySpendLimitMicroUsd: limits.DEFAULT_MONTHLY_SPEND_LIMIT_MICRO_USD,
      configured: true,
    });

    await db.delete(schema.llmAppLimits).where(eq(schema.llmAppLimits.app, "pulse"));
    await db.delete(schema.auditLog).where(eq(schema.auditLog.entityId, "pulse"));
    await dropActor(actor);
  });

  it("the database itself refuses a non-positive ceiling, not just limits.ts", async () => {
    await expect(
      db.insert(schema.llmAppLimits).values({
        id: newId("lal"),
        app: "pulse",
        enabled: true,
        dailyCallLimit: 0,
      }),
    ).rejects.toBeTruthy();

    await expect(
      db.insert(schema.llmAppLimits).values({
        id: newId("lal"),
        app: "pulse",
        enabled: true,
        monthlySpendLimitMicroUsd: -1,
      }),
    ).rejects.toBeTruthy();
  });

  it("refuses a second row for the same app — 'is this app enabled' must not depend on row order", async () => {
    const actor = await makeActor();
    await limits.upsertAppLimits(db, {
      app: "pulse",
      enabled: true,
      dailyCallLimit: null,
      monthlySpendLimitMicroUsd: null,
      actorIdentityId: actor.identityId,
    });

    await expect(
      db.insert(schema.llmAppLimits).values({ id: newId("lal"), app: "pulse", enabled: false }),
    ).rejects.toBeTruthy();

    await db.delete(schema.llmAppLimits).where(eq(schema.llmAppLimits.app, "pulse"));
    await db.delete(schema.auditLog).where(eq(schema.auditLog.entityId, "pulse"));
    await dropActor(actor);
  });

  it("rolls back the flip when its audit row fails (attack: broken transaction boundary)", async () => {
    await expect(
      limits.upsertAppLimits(db, {
        app: "pulse",
        enabled: false,
        dailyCallLimit: null,
        monthlySpendLimitMicroUsd: null,
        actorIdentityId: NONEXISTENT_IDENTITY_ID,
      }),
    ).rejects.toBeTruthy();

    // Nothing landed — a kill switch that flips with no audit row is a
    // production change nobody can later explain.
    const rows = await db
      .select({ id: schema.llmAppLimits.id })
      .from(schema.llmAppLimits)
      .where(eq(schema.llmAppLimits.app, "pulse"));
    expect(rows).toHaveLength(0);
  });
});
