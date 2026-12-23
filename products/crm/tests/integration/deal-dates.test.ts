import { and, eq, inArray, sql as dsql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

describe("a date on an opportunity that is near", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let s: typeof import("@/db/schema");
  let dates: typeof import("@/modules/deals/date-rules");
  let rules: typeof import("@/modules/automations/service");
  const stamp = Date.now().toString(36);
  const ids = { ruth: newId("usr"), brand: newId("brd"), pipeline: newId("pip"), open: newId("stg"), won: newId("stg"), contact: newId("cnt") };
  const TODAY = "2031-03-01";

  const deal = async (set: Partial<typeof s.deals.$inferInsert>) => {
    const id = newId("dl");
    const won = set.status === "won";
    await db.insert(s.deals).values({ id, title: `Racking ${id.slice(-4)}`, pipelineId: ids.pipeline, stageId: won ? ids.won : ids.open, contactId: ids.contact, ownerId: ids.ruth, status: "open", ...set });
    return id;
  };
  const rule = (dateField: string, daysAway: number, extra: object = {}) =>
    db.transaction((tx) => rules.createRule(tx, rules.ruleInputSchema.parse({ name: "Renewal", trigger: "deal_date_near", conditions: { dateField, daysAway, ...extra }, actions: [{ type: "create_task", title: "Talk about the renewal", toOwner: true }] })));
  const look = async (today: string) => {
    await db.transaction((tx) => dates.runDealDates(tx, today));
    const jobs = await db.select().from(s.jobOutbox).where(and(eq(s.jobOutbox.kind, "automation.evaluate"), dsql`${s.jobOutbox.payload}->>'trigger' = 'deal_date_near'`));
    for (const job of jobs) await db.transaction((tx) => rules.evaluateRules(tx, job.payload as never));
  };
  const tasksOn = async (dealId: string) => db.select({ title: s.tasks.title, body: s.tasks.body, ownerId: s.tasks.ownerId }).from(s.tasks).where(eq(s.tasks.dealId, dealId));
  const queued = async (dealId: string) => (await db.select({ key: s.jobOutbox.idempotencyKey }).from(s.jobOutbox).where(dsql`${s.jobOutbox.payload}->>'dealId' = ${dealId}`)).map((j) => j.key);

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    s = await import("@/db/schema");
    dates = await import("@/modules/deals/date-rules");
    rules = await import("@/modules/automations/service");
    await db.insert(s.users).values({ id: ids.ruth, email: `ruth-${stamp}@larkmoor.test`, name: "Ruth" });
    await db.insert(s.brands).values({ id: ids.brand, name: "Larkmoor", slug: `b-${stamp}` });
    await db.insert(s.pipelines).values({ id: ids.pipeline, brandId: ids.brand, name: "Sales", slug: `p-${stamp}` });
    await db.insert(s.pipelineStages).values([
      { id: ids.open, pipelineId: ids.pipeline, name: "Open", slug: "open", position: 0 },
      { id: ids.won, pipelineId: ids.pipeline, name: "Won", slug: "won", position: 1, isWon: true },
    ]);
    await db.insert(s.contacts).values({ id: ids.contact, firstName: "Ivo", lastName: "Santini" });
    await db.insert(s.customFieldDefs).values({ id: newId("cf"), entity: "deal", key: `lease_${stamp}`, label: "Lease ends", type: "date", position: 99 });
  });
  afterAll(async () => {
    await db.delete(s.automationRules).where(eq(s.automationRules.trigger, "deal_date_near"));
    await sql.end();
  });

  it("makes the owner's task once, on the day, with the date in it", async () => {
    await rule("renewsOn", 30, { pipelineSlug: `p-${stamp}` });
    const [due, later, stillOpen] = [await deal({ status: "won", renewsOn: "2031-03-31" }), await deal({ status: "won", renewsOn: "2031-04-01" }), await deal({ renewsOn: "2031-03-31" })];
    await look(TODAY);
    expect(await tasksOn(due)).toEqual([{ title: "Talk about the renewal", body: expect.stringContaining("Renews on: 31 Mar 2031"), ownerId: ids.ruth }]);
    expect([await tasksOn(later), await tasksOn(stillOpen)]).toEqual([[], []]);
    // The same morning again, and the next one, ask nothing new of it.
    await db.transaction((tx) => dates.runDealDates(tx, TODAY));
    await db.transaction((tx) => dates.runDealDates(tx, "2031-03-02"));
    expect(await queued(due)).toHaveLength(1);
    expect(await queued(later)).toHaveLength(1);
    // Renewed: a new date is a new reminder.
    await db.update(s.deals).set({ renewsOn: "2032-03-31" }).where(eq(s.deals.id, due));
    await db.transaction((tx) => dates.runDealDates(tx, "2032-03-01"));
    expect(await queued(due)).toHaveLength(2);
  });

  it("tells late of a morning the server was off and of a date set late, and never of a day already past", async () => {
    await rule("expectedClose", 7);
    const [missed, past] = [await deal({ expectedClose: "2031-03-06" }), await deal({ expectedClose: "2031-02-28" })];
    await db.transaction((tx) => dates.runDealDates(tx, TODAY));
    expect([(await queued(missed)).length, (await queued(past)).length]).toEqual([1, 0]);
    await db.update(s.deals).set({ expectedClose: "2031-03-03" }).where(eq(s.deals.id, past));
    await db.transaction((tx) => dates.runDealDates(tx, "2031-03-02"));
    expect([(await queued(missed)).length, (await queued(past)).length]).toEqual([1, 1]);
  });

  it("leaves the dates already near when a rule starts, and tells nobody twice when its days change", async () => {
    // Only this rule: the ones above still watch. Its start is today's, so these dates are counted from today.
    await db.delete(s.automationRules).where(eq(s.automationRules.trigger, "deal_date_near"));
    const { businessDateString } = await import("@/common/business-days");
    const day = (n: number) => new Date(Date.parse(businessDateString()) + n * 86_400_000).toISOString().slice(0, 10);
    const starts = (n: number) => new Date(`${day(n)}T12:00:00Z`);
    const [old, due, next] = [await deal({ agreedStartAt: starts(10) }), await deal({ agreedStartAt: starts(30) }), await deal({ agreedStartAt: starts(32) })];
    const id = await rule("agreedStartAt", 30);
    const lookOn = async (n: number) => {
      await db.transaction((tx) => dates.runDealDates(tx, day(n)));
      return Promise.all([old, due, next].map(async (d) => (await queued(d)).length));
    };
    expect(await lookOn(0)).toEqual([0, 1, 0]);
    // Off and on again: what came near meanwhile is old, too.
    await db.transaction((tx) => rules.setRuleEnabled(tx, id, false));
    const meanwhile = await deal({ agreedStartAt: starts(5) });
    await db.transaction((tx) => rules.setRuleEnabled(tx, id, true));
    expect(await lookOn(0)).toEqual([0, 1, 0]);
    expect(await queued(meanwhile)).toEqual([]);
    const [saved] = await db.select().from(s.automationRules).where(eq(s.automationRules.id, id));
    const save = (daysAway: number) => db.transaction((tx) => rules.updateRule(tx, id, rules.ruleInputSchema.parse({ ...saved, conditions: { dateField: "agreedStartAt", daysAway } })));
    await save(31);
    expect(await lookOn(1)).toEqual([0, 1, 1]);
    // To fewer days and back the same day: what was told of stays told of.
    await save(5);
    await save(31);
    expect(await lookOn(1)).toEqual([0, 1, 1]);
    // Fewer days: the old one comes near under the new number, and is told of then.
    await save(5);
    expect((await lookOn(5))[0]).toBe(1);
    expect((await lookOn(27)).slice(1)).toEqual([1, 1]);
  });

  it("tells of a deal that moves into the rule's stage while its date is near", async () => {
    await db.delete(s.automationRules).where(eq(s.automationRules.trigger, "deal_date_near"));
    await rule("agreedStartAt", 7, { stageSlug: "won" });
    const moved = await deal({ agreedStartAt: new Date("2031-03-08T12:00:00Z") });
    await db.transaction((tx) => dates.runDealDates(tx, TODAY));
    expect(await queued(moved)).toEqual([]);
    await db.update(s.deals).set({ stageId: ids.won, status: "won" }).where(eq(s.deals.id, moved));
    await db.transaction((tx) => dates.runDealDates(tx, "2031-03-03"));
    expect(await queued(moved)).toHaveLength(1);
  });

  it("runs only the rule whose date it is", async () => {
    await db.delete(s.automationRules).where(eq(s.automationRules.trigger, "deal_date_near"));
    await rule("expectedClose", 7);
    const near = await deal({ expectedClose: "2031-03-08" });
    await look(TODAY);
    await rule("expectedClose", 7);
    await look(TODAY);
    // Each rule's own task, once, however often the first one's job is looked at beside the second.
    expect(await db.select({ rule: dsql`payload->>'ruleId'` }).from(s.jobOutbox).where(dsql`${s.jobOutbox.payload}->>'dealId' = ${near}`)).toHaveLength(2);
  });

  it("watches a date field of the team's own, and says when that field is gone", async () => {
    const field = `cf.lease_${stamp}`;
    const id = await rule(field, 10);
    const leased = await deal({ status: "won", customFields: { [`lease_${stamp}`]: "2031-03-11" } });
    await deal({ customFields: { [`lease_${stamp}`]: "soon" } });
    await db.transaction((tx) => dates.runDealDates(tx, TODAY));
    expect(await queued(leased)).toHaveLength(1);
    await expect(rule("cf.nothing", 10)).rejects.toThrow("is not a date a rule can watch");
    expect(() => rules.ruleInputSchema.parse({ name: "x", trigger: "deal_date_near", actions: [{ type: "prepare_quote_shell" }] })).toThrow("needs dateField");

    await db.update(s.customFieldDefs).set({ archivedAt: new Date() }).where(eq(s.customFieldDefs.key, `lease_${stamp}`));
    const { withRuleState } = await import("@/modules/automations/rule-state");
    const stored = await db.select().from(s.automationRules).where(inArray(s.automationRules.id, [id]));
    expect((await withRuleState(db, stored))[0]!.inactive).toContain("no longer a field");
  });
});
