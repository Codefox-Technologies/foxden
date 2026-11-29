import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";
import { hashPassword } from "@codefox/shared/auth/password.ts";

/**
 * The portal's answer to "no per-account rate limit" (see `app/portal/actions.ts`).
 *
 * A bucket keyed on the submitted address is filled by attacker-supplied
 * failures, so the refusal lands on the real partner — the portal deliberately
 * has none. What it has instead is an alarm, and an alarm has two ways to be
 * useless: fire so often nobody reads it, or be silenceable by the person it is
 * watching. So the bounds are what this file asserts, not the counting.
 *
 *  1. Per account — one alert per window for a sustained run, not one per
 *     attempt, and decided by presence so a race cannot step over it.
 *  2. A push BUDGET, not a single push. One-per-window would be a switch an
 *     attacker flips with eight failures against any address they know,
 *     silencing the alert about a different account. Five get through; the
 *     sixth is recorded and silent.
 */
describe("portal sign-in burst detection", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let portal: typeof import("@/modules/portal/auth");
  let and: typeof import("drizzle-orm").and;
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;

  const password = "correct horse battery staple";
  const THRESHOLD = 8; // must match SIGNIN_BURST_THRESHOLD
  const BUDGET = 5; // must match SIGNIN_BURST_PUSH_BUDGET

  const brandId = newId("br");
  // Six accounts: one to exercise the per-account gate, then enough to spend the
  // push budget and one more to prove the budget actually bites.
  const accounts = Array.from({ length: 6 }, () => {
    const u = newId("pu");
    return { contactId: newId("ct"), partnerId: newId("prt"), userId: u, email: `${u}@partner.test` };
  });
  const [first, ...rest] = accounts as [(typeof accounts)[number], ...typeof accounts];

  async function bursts(partnerUserId: string) {
    return db
      .select()
      .from(schema.auditEvents)
      .where(
        and(
          eq(schema.auditEvents.action, "portal.signin_burst"),
          eq(schema.auditEvents.entityId, partnerUserId),
        ),
      );
  }

  async function failLogin(email: string, times: number) {
    for (let i = 0; i < times; i++) {
      const result = await portal.loginPartner(db, email, "wrong password entirely");
      expect(result.ok).toBe(false);
    }
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    portal = await import("@/modules/portal/auth");
    ({ and, eq, inArray } = await import("drizzle-orm"));

    const hash = await hashPassword(password);
    await db.insert(schema.brands).values({ id: brandId, name: "Burst Test", slug: brandId });
    await db
      .insert(schema.contacts)
      .values(accounts.map((a) => ({ id: a.contactId, firstName: "Partner", lastName: a.partnerId })));
    await db.insert(schema.partners).values(
      accounts.map((a) => ({
        id: a.partnerId,
        contactId: a.contactId,
        brandId,
        name: `Partner ${a.partnerId}`,
        status: "active" as const,
        kind: "referral" as const,
      })),
    );
    await db.insert(schema.partnerUsers).values(
      accounts.map((a) => ({
        id: a.userId,
        partnerId: a.partnerId,
        email: a.email,
        name: "Portal Person",
        passwordHash: hash,
      })),
    );
  });

  afterAll(async () => {
    const userIds = accounts.map((a) => a.userId);
    await db.delete(schema.auditEvents).where(inArray(schema.auditEvents.entityId, userIds));
    await db.delete(schema.partnerUsers).where(inArray(schema.partnerUsers.id, userIds));
    await db
      .delete(schema.partners)
      .where(inArray(schema.partners.id, accounts.map((a) => a.partnerId)));
    await db
      .delete(schema.contacts)
      .where(inArray(schema.contacts.id, accounts.map((a) => a.contactId)));
    await db.delete(schema.brands).where(eq(schema.brands.id, brandId));
    await sql.end({ timeout: 5 });
  });

  it("stays quiet below the threshold", async () => {
    await failLogin(first.email, THRESHOLD - 1);
    expect(await bursts(first.userId)).toHaveLength(0);
  });

  it("raises one alert on the failure that reaches it, and pushes", async () => {
    await failLogin(first.email, 1);
    const raised = await bursts(first.userId);
    expect(raised).toHaveLength(1);
    expect(raised[0]?.after).toMatchObject({ email: first.email, notified: true });
  });

  it("does not raise a second one while the same run continues", async () => {
    // The bound that matters for a sustained attack. The gate is presence, not
    // an exact count — going PAST the threshold must stay silent too, which is
    // also what makes it safe against two failures racing each other.
    await failLogin(first.email, 4);
    expect(await bursts(first.userId)).toHaveLength(1);
  });

  it("spends a push budget across accounts rather than a single push", async () => {
    // One push per window would be a switch: a decoy account bursting first
    // would silence every real alert behind it. Four more accounts burst, and
    // all four are still notified — five in total, the budget.
    for (const account of rest.slice(0, BUDGET - 1)) {
      await failLogin(account.email, THRESHOLD);
      const raised = await bursts(account.userId);
      expect(raised).toHaveLength(1);
      expect(raised[0]?.after).toMatchObject({ email: account.email, notified: true });
    }
  });

  it("records the burst past the budget but suppresses the push", async () => {
    const overflow = rest[BUDGET - 1]!;
    await failLogin(overflow.email, THRESHOLD);
    const raised = await bursts(overflow.userId);
    expect(raised).toHaveLength(1);
    // Recorded, so the audit trail is complete; silent, so a hundred-address
    // run cannot turn the alarm into a flood.
    expect(raised[0]?.after).toMatchObject({ email: overflow.email, notified: false });
  });

  it("never raises on an unknown address, however many times it is tried", async () => {
    await failLogin(`${newId("pu")}@nobody.test`, THRESHOLD + 2);
    // Two ids to check, because an unknown address takes the same count query
    // as a real one (so the two cannot be told apart by timing) against a
    // sentinel id. Neither the sentinel nor the audit row's own "unknown" may
    // ever accumulate into an alert.
    const stray = await db
      .select()
      .from(schema.auditEvents)
      .where(
        and(
          eq(schema.auditEvents.action, "portal.signin_burst"),
          inArray(schema.auditEvents.entityId, ["unknown", "__no_such_partner_user__"]),
        ),
      );
    expect(stray).toHaveLength(0);
  });
});
