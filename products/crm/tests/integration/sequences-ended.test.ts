import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Fennec stopped sending sequences, on a Fennec with no linked product, through the real database: whoever an older
 * build left in a sequence is ended once, with a line on their record and a count for the managers' notice, and no
 * email is queued for anybody by it, however often it runs.
 */
delete process.env.GROWTH_FENNEC_SECRET;

describe("the people left in a sequence are ended, told about, and never written to", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let s: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let ended: typeof import("@/modules/sequences/ended");
  let dispatchJob: typeof import("@/worker/handlers").dispatchJob;
  const seq = newId("seq");
  const people = [newId("cnt"), newId("cnt"), newId("cnt")];
  const enrolments = people.map(() => newId("enr"));
  let manager: string;

  const rows = () => db.select().from(s.sequenceEnrollments).where(orm.inArray(s.sequenceEnrollments.id, enrolments)).orderBy(s.sequenceEnrollments.id);
  const lines = (contactId: string) => db.select().from(s.activities).where(orm.eq(s.activities.contactId, contactId));
  const mailQueued = async () => (await db.select({ id: s.emailMessages.id }).from(s.emailMessages).where(orm.inArray(s.emailMessages.contactId, people))).length;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    s = await import("@/db/schema");
    orm = await import("drizzle-orm");
    ended = await import("@/modules/sequences/ended");
    ({ dispatchJob } = await import("@/worker/handlers"));
    await db.delete(s.sequencesEnded);
    manager = newId("usr");
    await db.insert(s.users).values({ id: manager, email: `ines-${manager.toLowerCase()}@fallow.test`, name: "Ines", role: "admin" });
    const [brand] = await db.select({ id: s.brands.id }).from(s.brands).limit(1);
    await db.insert(s.emailTemplates).values({ id: newId("tpl"), brandId: brand!.id, language: "en", slug: `nudge-${seq}`, name: "Nudge", subject: "Hello", bodyHtml: "<p>Hello</p>" });
    await db.insert(s.sequences).values({ id: seq, brandId: brand!.id, slug: seq.toLowerCase(), name: "Quote follow-up" });
    await db.insert(s.sequenceSteps).values([0, 1, 2].map((position) => ({ id: newId("sst"), sequenceId: seq, position, templateSlug: `nudge-${seq}`, delayBusinessDays: 1 })));
    await db.insert(s.contacts).values(people.map((id, i) => ({ id, firstName: ["Ana", "Bo", "Cy"][i]!, email: `${id.toLowerCase()}@fallow.test`, normalizedEmail: `${id.toLowerCase()}@fallow.test` })));
    // Two due long ago and still active, as an older build left them; one that had already finished.
    await db.insert(s.sequenceEnrollments).values([
      { id: enrolments[0]!, sequenceId: seq, contactId: people[0]!, status: "active", currentStep: 1, nextRunAt: new Date("2026-11-01T09:00:00Z") },
      { id: enrolments[1]!, sequenceId: seq, contactId: people[1]!, status: "active", currentStep: 0, nextRunAt: new Date("2026-11-01T09:00:00Z") },
      { id: enrolments[2]!, sequenceId: seq, contactId: people[2]!, status: "completed", currentStep: 3, completedAt: new Date("2026-10-01T09:00:00Z") },
    ]);
  });
  afterAll(async () => {
    await db.delete(s.sequencesEnded);
    await sql.end({ timeout: 5 });
  });

  it("ends each active person once, with a line on their record, and queues no email", async () => {
    const done = await ended.endSequences(db);
    expect(done).toMatchObject({ handed: 0 });
    expect(done!.ended).toBeGreaterThanOrEqual(2);
    const after = await rows();
    const byId = new Map(after.map((r) => [r.id, r]));
    for (const id of enrolments.slice(0, 2)) expect(byId.get(id)).toMatchObject({ status: "stopped", stopReason: ended.SEQUENCES_ENDED_REASON, nextRunAt: null });
    // Someone who had finished is not touched, and gets no line.
    expect(byId.get(enrolments[2]!)).toMatchObject({ status: "completed", stopReason: null });
    expect(await lines(people[2]!)).toHaveLength(0);
    const [line] = await lines(people[0]!);
    expect(line).toMatchObject({ kind: "system", subjectType: "contact", dealId: null, title: "Sequence ended: Quote follow-up" });
    expect(line!.body).toContain("1 of 3 had been sent");
    expect(await lines(people[1]!)).toHaveLength(1);
    expect(await mailQueued()).toBe(0);
  });

  it("changes nothing when it runs again, from the worker's start or an older build's tick", async () => {
    expect(await ended.endSequences(db)).toBeNull();
    await dispatchJob({ id: newId("job"), kind: "sequence.tick", payload: {} } as never);
    expect(await lines(people[0]!)).toHaveLength(1);
    expect(await lines(people[1]!)).toHaveLength(1);
    expect(await mailQueued()).toBe(0);
  });

  it("tells managers until one has read it, and lists who it was", async () => {
    const notice = await ended.sequencesNotice(db);
    expect(notice!.ended).toBeGreaterThanOrEqual(2);
    expect(notice!.handed).toBe(0);
    const listed = (await ended.peopleEnded(db, 500)).filter((p) => people.includes(p.contactId));
    expect(listed.map((p) => [p.name, p.sequence, p.sent]).sort()).toEqual([["Ana", "Quote follow-up", 1], ["Bo", "Quote follow-up", 0]]);
    await ended.markSequencesNoticeRead(db, manager);
    expect(await ended.sequencesNotice(db)).toBeNull();
    // Someone an older build enrolled since is ended at the next start, and the notice comes back for them.
    const late = newId("enr");
    await db.insert(s.sequenceEnrollments).values({ id: late, sequenceId: seq, contactId: people[2]!, status: "active", currentStep: 0, nextRunAt: new Date() });
    expect(await ended.endSequences(db)).toMatchObject({ ended: 1, handed: 0 });
    expect(await ended.sequencesNotice(db)).not.toBeNull();
    expect(await lines(people[2]!)).toHaveLength(1);
    expect(await mailQueued()).toBe(0);
  });

  it("makes a rule's sequence actions do nothing, and says so on the rule", async () => {
    const { evaluateRules } = await import("@/modules/automations/service");
    const { withRuleState, SEQUENCES_OFF } = await import("@/modules/automations/rule-state");
    const only = newId("rul");
    const mixed = newId("rul");
    const source = `seq-test-${only.toLowerCase()}`;
    await db.insert(s.automationRules).values([
      { id: only, name: `Enrol ${only}`, trigger: "contact_created", conditions: { source }, actions: [{ type: "enroll_in_sequence", sequenceSlug: seq.toLowerCase() }], enabled: true },
      { id: mixed, name: `Task and enrol ${mixed}`, trigger: "contact_created", conditions: { source }, actions: [{ type: "create_task", title: "Call them" }, { type: "enroll_in_sequence", sequenceSlug: seq.toLowerCase() }], enabled: true },
    ]);
    const state = new Map((await withRuleState(db, await db.select().from(s.automationRules).where(orm.inArray(s.automationRules.id, [only, mixed])))).map((r) => [r.id, r]));
    expect(state.get(only)).toMatchObject({ inactive: SEQUENCES_OFF, stepsOff: null });
    expect(state.get(mixed)).toMatchObject({ inactive: null, stepsOff: SEQUENCES_OFF });
    const fresh = newId("cnt");
    await db.insert(s.contacts).values({ id: fresh, firstName: "Dee", email: `${fresh.toLowerCase()}@fallow.test`, normalizedEmail: `${fresh.toLowerCase()}@fallow.test` });
    await db.transaction((tx) => evaluateRules(tx, { trigger: "contact_created", contactId: fresh, source } as never));
    // The task was made; nobody was enrolled, and nothing says they were.
    expect(await db.select().from(s.sequenceEnrollments).where(orm.eq(s.sequenceEnrollments.contactId, fresh))).toHaveLength(0);
    expect((await db.select().from(s.tasks).where(orm.eq(s.tasks.contactId, fresh))).filter((t) => t.title === "Call them")).toHaveLength(1);
    expect(await db.select().from(s.auditEvents).where(orm.and(orm.eq(s.auditEvents.action, "automation.enroll_in_sequence"), orm.inArray(s.auditEvents.entityId, [only, mixed])))).toHaveLength(0);
    await db.delete(s.automationRules).where(orm.inArray(s.automationRules.id, [only, mixed]));
  });
});
