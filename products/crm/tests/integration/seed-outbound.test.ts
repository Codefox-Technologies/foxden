import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * A fresh install must not answer somebody else's prospect in our voice.
 *
 * `scripts/seed.ts` ships four automation rules. Three of them act inside the
 * company — a task, a notification, a sequence stop. One writes to a third
 * party: it mails the prospect an acknowledgement and enrols them in a
 * three-step follow-up, and the templates behind both are Codefox's own,
 * naming Codefox's own offer.
 *
 * `automation_rules.enabled` defaults to TRUE at the column, so for as long as
 * the seed said nothing about it, the first lead any client instance ever
 * received was answered within seconds, by nobody, in the wrong company's
 * words. This test is the thing that notices if that argument is ever dropped.
 */
describe("the production seed", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("ships the one rule that emails an outsider switched off", async () => {
    const rows = await db.select().from(schema.automationRules);
    const outbound = rows.filter((r) =>
      (r.actions as Array<{ type?: string }>).some(
        (a) => a.type === "send_email" || a.type === "enroll_in_sequence",
      ),
    );
    // The seed has exactly one, and it is off. If a rule is added that reaches
    // outside the company, this fails until somebody decides about it.
    expect(outbound.length).toBeGreaterThan(0);
    for (const rule of outbound) {
      expect(rule.enabled, `${rule.name} must not be enabled by the seed`).toBe(false);
    }
  });

  it("leaves the rules that only act internally switched on", async () => {
    const rows = await db.select().from(schema.automationRules);
    const internal = rows.filter(
      (r) =>
        !(r.actions as Array<{ type?: string }>).some(
          (a) => a.type === "send_email" || a.type === "enroll_in_sequence",
        ),
    );
    expect(internal.length).toBeGreaterThan(0);
    for (const rule of internal) {
      expect(rule.enabled, `${rule.name} should stay enabled`).toBe(true);
    }
  });
});
