import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

process.env.GROWTH_FENNEC_SECRET = "growth-fennec-ended-integration-secret-000000";
process.env.GROWTH_ORIGIN = "https://growth.test.invalid";

describe("with Swift linked, the people left in a sequence are kept for the hand-over", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let s: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let ended: typeof import("@/modules/sequences/ended");
  let growth: typeof import("@/modules/integrations/growth/sequences");
  const seq = newId("seq");
  const people = [newId("cnt"), newId("cnt")];
  const enrolments = people.map(() => newId("enr"));
  const manager = newId("usr");
  const managerEmail = `tamsin-${manager.toLowerCase()}@fallow.test`;

  const mine = (list: Array<{ id: string; enrolments: Array<{ id: string; contactId: string; currentStep: number }> }>) =>
    list.find((x) => x.id === seq)!.enrolments.map((e) => [e.id, e.contactId, e.currentStep]).sort();

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    s = await import("@/db/schema");
    orm = await import("drizzle-orm");
    ended = await import("@/modules/sequences/ended");
    growth = await import("@/modules/integrations/growth/sequences");
    await db.delete(s.sequencesEnded);
    await db.delete(s.growthSequenceHandover);
    await db.insert(s.users).values({ id: manager, email: managerEmail, name: "Tamsin", role: "admin" });
    const [brand] = await db.select({ id: s.brands.id }).from(s.brands).limit(1);
    await db.insert(s.emailTemplates).values({ id: newId("tpl"), brandId: brand!.id, language: "en", slug: `nudge-${seq}`, name: "Nudge", subject: "Hello", bodyHtml: "<p>Hello</p>" });
    await db.insert(s.sequences).values({ id: seq, brandId: brand!.id, slug: seq.toLowerCase(), name: "Welcome" });
    await db.insert(s.sequenceSteps).values([0, 1].map((position) => ({ id: newId("sst"), sequenceId: seq, position, templateSlug: `nudge-${seq}`, delayBusinessDays: 1 })));
    await db.insert(s.contacts).values(people.map((id, i) => ({ id, firstName: ["Ana", "Bo"][i]!, email: `${id.toLowerCase()}@fallow.test`, normalizedEmail: `${id.toLowerCase()}@fallow.test` })));
    await db.insert(s.sequenceEnrollments).values(
      enrolments.map((id, i) => ({ id, sequenceId: seq, contactId: people[i]!, status: "active" as const, currentStep: i, nextRunAt: new Date("2026-11-01T09:00:00Z") })),
    );
  });
  afterAll(async () => {
    await db.delete(s.sequencesEnded);
    await db.delete(s.growthSequenceHandover);
    await sql.end({ timeout: 5 });
  });

  it("keeps them in the snapshot, stops them here with a line on their record, and queues no email", async () => {
    const done = await ended.endSequences(db);
    expect(done!.ended).toBe(0);
    expect(done!.handed).toBeGreaterThanOrEqual(2);
    const rows = await db.select().from(s.sequenceEnrollments).where(orm.inArray(s.sequenceEnrollments.id, enrolments));
    for (const r of rows) expect(r).toMatchObject({ status: "stopped", stopReason: "handed_to_growth", nextRunAt: null });
    const [kept] = await db.select().from(s.growthSequenceHandover);
    expect(kept!.handedBy).toBeNull();
    expect(mine(kept!.snapshot as never)).toEqual(enrolments.map((id, i) => [id, people[i], i]).sort());
    const [line] = await db.select().from(s.activities).where(orm.eq(s.activities.contactId, people[0]!));
    expect(line).toMatchObject({ kind: "system", subjectType: "contact", dealId: null, title: "Sequence stopped in Fennec: Welcome" });
    expect(await db.select({ id: s.emailMessages.id }).from(s.emailMessages).where(orm.inArray(s.emailMessages.contactId, people))).toHaveLength(0);
    expect(await ended.sequencesNotice(db)).toMatchObject({ ended: 0, handed: done!.handed });
    // Again: nobody is active, and the snapshot is not taken twice.
    expect(await ended.endSequences(db)).toBeNull();
    expect(await db.select().from(s.growthSequenceHandover)).toHaveLength(1);
  });

  it("answers a manager's hand-over from Swift with the same people", async () => {
    const read = await growth.sequencesForGrowth(db);
    expect(read.handedAt).not.toBeNull();
    expect(mine(read.sequences)).toEqual(enrolments.map((id, i) => [id, people[i], i]).sort());
    const handed = await growth.handSequencesToGrowth(db, managerEmail);
    expect(handed).toMatchObject({ ok: true, replay: true });
    if (handed.ok) expect(mine(handed.sequences)).toEqual(enrolments.map((id, i) => [id, people[i], i]).sort());
  });

  it("lets a rule's sequence actions ask Swift from then on, and shows the rule as running", async () => {
    const { evaluateRules } = await import("@/modules/automations/service");
    const { withRuleState } = await import("@/modules/automations/rule-state");
    const rule = newId("rul");
    const source = `seq-test-${rule.toLowerCase()}`;
    await db.insert(s.automationRules).values({ id: rule, name: `Enrol ${rule}`, trigger: "contact_created", conditions: { source }, actions: [{ type: "enroll_in_sequence", sequenceSlug: seq.toLowerCase() }], enabled: true });
    const [state] = await withRuleState(db, await db.select().from(s.automationRules).where(orm.eq(s.automationRules.id, rule)));
    expect(state).toMatchObject({ inactive: null, stepsOff: null });
    const fresh = newId("cnt");
    await db.insert(s.contacts).values({ id: fresh, firstName: "Dee", email: `${fresh.toLowerCase()}@fallow.test`, normalizedEmail: `${fresh.toLowerCase()}@fallow.test` });
    await db.transaction((tx) => evaluateRules(tx, { trigger: "contact_created", contactId: fresh, source } as never));
    const asked = await db.select().from(s.jobOutbox).where(orm.and(orm.eq(s.jobOutbox.kind, "growth.sequence_enrol"), orm.sql`${s.jobOutbox.payload}->>'contactId' = ${fresh}`));
    expect(asked).toHaveLength(1);
    expect(await db.select().from(s.sequenceEnrollments).where(orm.eq(s.sequenceEnrollments.contactId, fresh))).toHaveLength(0);
    await db.delete(s.automationRules).where(orm.eq(s.automationRules.id, rule));
  });
});
