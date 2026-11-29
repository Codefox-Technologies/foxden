import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Run-without-asking is an organisation setting: on unless an owner turned it
 * off (product owner), so a new organisation and every one that
 * never chose run without asking, and only a stored `false` is off. It is
 * changed only by `setSuiteRunWithoutAsking`, which audits a real change and
 * nothing else. Migration 0037 wrote `true` where no value was held and
 * never wrote `false`, so it changes nobody's answer under the new default.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */
describe("suite run-without-asking", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let drizzle: typeof import("drizzle-orm");
  let svc: typeof import("@/modules/orgs/service");

  const fresh = newId("org");
  const legacy = newId("org");
  const decided = newId("org");

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    drizzle = await import("drizzle-orm");
    svc = await import("@/modules/orgs/service");
    await db.insert(schema.orgs).values([
      { id: fresh, name: "Fresh" },
      { id: legacy, name: "Legacy" },
      { id: decided, name: "Decided", settings: { suiteRunWithoutAsking: false } },
    ]);
  });

  afterAll(async () => {
    for (const id of [fresh, legacy, decided]) {
      await db.delete(schema.auditLog).where(drizzle.eq(schema.auditLog.entityId, id));
      await db.delete(schema.orgs).where(drizzle.eq(schema.orgs.id, id));
    }
    await sql.end();
  });

  it("is on for an organisation created without a value, off for one that chose off, and off for no organisation", async () => {
    expect(await svc.suiteRunWithoutAsking(db, fresh)).toBe(true);
    expect(await svc.suiteRunWithoutAsking(db, decided)).toBe(false);
    expect(await svc.suiteRunWithoutAsking(db, "org_nobody")).toBe(false);
    expect((await svc.listOrgs(db)).find((o) => o.id === fresh)?.suiteRunWithoutAsking).toBe(true);
    expect((await svc.listOrgs(db)).find((o) => o.id === decided)?.suiteRunWithoutAsking).toBe(false);
  });

  it("only the boolean false is off: a stray stored value reads as on, in the service and the listing alike", async () => {
    await db.update(schema.orgs).set({ settings: { suiteRunWithoutAsking: "false" } }).where(drizzle.eq(schema.orgs.id, legacy));
    expect(await svc.suiteRunWithoutAsking(db, legacy)).toBe(true);
    expect((await svc.listOrgs(db)).find((o) => o.id === legacy)?.suiteRunWithoutAsking).toBe(true);
    await db.update(schema.orgs).set({ settings: {} }).where(drizzle.eq(schema.orgs.id, legacy));
  });

  it("the migration writes true for organisations that hold no value, and leaves a stored choice alone", async () => {
    const migration = readFileSync(new URL("../../src/db/migrations/0037_suite_run_without_asking.sql", import.meta.url), "utf8");
    // Scoped to this test's rows only; the statement itself is the migration's, verbatim.
    const statement = migration.split("\n").filter((l) => !l.startsWith("--")).join("\n").replace(/;\s*$/, "");
    await db.execute(drizzle.sql.raw(`${statement} AND id IN ('${legacy}', '${decided}')`));
    expect(await svc.suiteRunWithoutAsking(db, legacy)).toBe(true);
    expect(await svc.suiteRunWithoutAsking(db, decided)).toBe(false);
    expect(await svc.suiteRunWithoutAsking(db, fresh)).toBe(true);
    await db.execute(drizzle.sql.raw(`${statement} AND id IN ('${legacy}')`)); // again: harmless
    expect(await svc.suiteRunWithoutAsking(db, legacy)).toBe(true);
  });

  it("is changed and audited by the setter, listed by listOrgs, and an unchanged value writes no audit row", async () => {
    // Already on by default: saving on again records nothing.
    await svc.setSuiteRunWithoutAsking(db, { orgId: fresh, value: true, actorIdentityId: null });
    await svc.setSuiteRunWithoutAsking(db, { orgId: fresh, value: false, actorIdentityId: null });
    expect(await svc.suiteRunWithoutAsking(db, fresh)).toBe(false);
    expect((await svc.listOrgs(db)).find((o) => o.id === fresh)?.suiteRunWithoutAsking).toBe(false);

    await svc.setSuiteRunWithoutAsking(db, { orgId: fresh, value: false, actorIdentityId: null });
    await svc.setSuiteRunWithoutAsking(db, { orgId: fresh, value: true, actorIdentityId: null });
    expect(await svc.suiteRunWithoutAsking(db, fresh)).toBe(true);

    const rows = await db
      .select()
      .from(schema.auditLog)
      .where(drizzle.and(drizzle.eq(schema.auditLog.entityId, fresh), drizzle.eq(schema.auditLog.action, "org.suite_run_without_asking")));
    expect(rows.map((r) => (r.before as Record<string, unknown>).suiteRunWithoutAsking).sort()).toEqual([false, true]);
    expect(rows.map((r) => (r.after as Record<string, unknown>).suiteRunWithoutAsking)).toEqual(expect.arrayContaining([true, false]));
    expect(rows).toHaveLength(2);
  });

  it("keeps the organisation's other settings when it writes", async () => {
    await db.update(schema.orgs).set({ settings: { other: 1 } }).where(drizzle.eq(schema.orgs.id, decided));
    await svc.setSuiteRunWithoutAsking(db, { orgId: decided, value: false, actorIdentityId: null });
    const [row] = await db.select({ settings: schema.orgs.settings }).from(schema.orgs).where(drizzle.eq(schema.orgs.id, decided));
    expect(row?.settings).toEqual({ other: 1, suiteRunWithoutAsking: false });
  });

  it("refuses an unknown organisation", async () => {
    await expect(svc.setSuiteRunWithoutAsking(db, { orgId: "org_nobody", value: true, actorIdentityId: null })).rejects.toMatchObject({ code: "org_not_found" });
  });
});
