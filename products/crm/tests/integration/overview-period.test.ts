import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { newId } from "@/common/ids";
import type { StagePart } from "@/modules/leads/progression";

// Bastian's week is read on Dubai's clock, as the Overview reads it.
const savedZone = process.env.BUSINESS_TIMEZONE;
process.env.BUSINESS_TIMEZONE = "Asia/Dubai";

/**
 * The Overview's numbers after Bastian and Anselm's review: a booking
 * made by moving the lead counts (item 3), opportunities count once however
 * many people were converted into them (item 1), and the pipeline's movement
 * in the dates (item 2), in both ways of counting (item 8). Each test writes
 * inside a transaction it rolls back, with a rep of its own.
 */
let db: typeof import("@/db/client").db;
let sql: typeof import("@/db/client").sql;
let s: typeof import("@/db/schema");
let leads: typeof import("@/modules/leads/service");
let meetings: typeof import("@/modules/meetings/service");
let funnel: typeof import("@/modules/funnel/service");
let reporting: typeof import("@/modules/reporting/sales-overview");
let drills: typeof import("@/modules/reporting/overview-drill");
let period: typeof import("@/app/(crm)/overview-window");

beforeAll(async () => {
  ({ db, sql } = await import("@/db/client"));
  s = await import("@/db/schema");
  leads = await import("@/modules/leads/service");
  meetings = await import("@/modules/meetings/service");
  funnel = await import("@/modules/funnel/service");
  reporting = await import("@/modules/reporting/sales-overview");
  drills = await import("@/modules/reporting/overview-drill");
  period = await import("@/app/(crm)/overview-window");
});

afterAll(async () => {
  process.env.BUSINESS_TIMEZONE = savedZone;
  await sql.end({ timeout: 5 });
});

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function rolledBack(run: (tx: Tx) => Promise<void>) {
  const rollback = new Error("rollback fixture");
  try {
    await db.transaction(async (tx) => { await run(tx); throw rollback; });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

const at = (iso: string) => new Date(iso);

it("counts the week's bookings once each, the one made by moving the lead this morning included", async () => rolledBack(async (tx) => {
  const rep = newId("usr"), brandId = newId("br");
  await tx.insert(s.users).values({ id: rep, email: `${rep}@example.test`, name: "Booking rep" });
  await tx.insert(s.brands).values({ id: brandId, name: "Bookings", slug: brandId });
  const lead = async (extra: { isTest?: boolean } = {}) => {
    const tag = newId("t");
    const { leadId } = await leads.createInboundLead(tx, {
      firstName: "Lee", lastName: tag, email: `lee-${tag}@example.test`, companyName: `Company ${tag}`,
      brandId, source: "manual", createSlaTask: false, ownerId: rep,
    });
    // Made before the month, so only its bookings fall in the dates.
    await tx.update(s.leads).set({ isTest: extra.isTest ?? false, createdAt: at("2026-09-01T08:00:00Z") }).where(eq(s.leads.id, leadId));
    return leadId;
  };
  const book = (leadId: string, agreed: string, starts: string, when = agreed) =>
    meetings.addLeadMeeting(tx, { leadId, scheduledAt: at(starts), bookedAt: at(agreed), actorUserId: rep }, at(when));
  // The move's audit row is dated by the database's clock; set it to the move's own time.
  const moveToBooked = async (leadId: string, when: string) => {
    await leads.advanceLeadStatus(tx, { leadId, to: "discovery_booked", actorUserId: rep }, at(when));
    await tx.update(s.auditEvents).set({ createdAt: at(when) }).where(eq(s.auditEvents.entityId, leadId));
  };

  // Last week: one booked in the Meetings box (it sat this morning) and one
  // moved to Discovery booked first, its meeting added half an hour later.
  const sat = await lead();
  const { meetingId } = await book(sat, "2026-10-05T11:20:00Z", "2026-10-12T07:00:00Z");
  await meetings.setMeetingOutcome(tx, { meetingId, outcome: "sat", actorUserId: rep }, at("2026-10-12T08:00:00Z"));
  const boxedLater = await lead();
  await moveToBooked(boxedLater, "2026-10-08T10:24:00Z");
  await book(boxedLater, "2026-10-07T20:00:00Z", "2026-10-19T11:00:00Z", "2026-10-08T10:53:00Z");
  // This morning, 11:40 in Dubai: moved to Discovery booked, no meeting added.
  const clicked = await lead();
  await moveToBooked(clicked, "2026-10-12T07:40:00Z");
  // Not this week's, nor this month's: agreed, and a test lead.
  await book(await lead(), "2026-09-30T10:00:00Z", "2026-10-14T10:00:00Z");
  await moveToBooked(await lead({ isTest: true }), "2026-10-09T08:00:00Z");

  const now = at("2026-10-12T09:00:00Z");
  const week = period.overviewWindow({ range: "custom", from: "2026-10-05", to: "2026-10-12" }, now);
  expect(week.window).toEqual({ from: at("2026-10-04T20:00:00Z"), to: at("2026-10-12T20:00:00Z") });
  const stats = await funnel.meetingStats(tx, { ...week.window, ownerId: rep, drill: "booked" }, now);
  expect(stats.inThePeriod.meetingsBooked).toBe(3);
  expect(stats.drill!.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ href: `/leads/${clicked}`, at: "2026-10-12T07:40:00.000Z", detail: "Booked from outreach · no meeting added yet" }),
  ]));
  expect(stats.drill!.rows.filter((r) => r.href === `/leads/${boxedLater}`)).toHaveLength(1);
  // A booking is dated the day it was agreed and says when it sits.
  expect(stats.drill!.rows.find((r) => r.href === `/leads/${sat}`)).toMatchObject({ at: "2026-10-05T11:20:00.000Z", detail: "Booked from outreach · sits 12 Oct 2026" });
  // The meetings dated in the week: only the one that sat this morning.
  expect(stats.inThePeriod).toMatchObject({ meetingsToSit: 1, sat: 1 });

  // The Overview: all three booked in the dates under Outreach, whatever the counting; the
  // Meetings section the meetings dated in its whole range, this month's still to come included.
  const month = period.overviewWindow({ range: "month" }, now);
  for (const [dates, toSit] of [[week, 1], [month, 3]] as const) {
    for (const mode of ["cumulative", "distinct"] as const) {
      const window = dates.window;
      const overview = await reporting.salesOverview(tx, { ...window, meetingWindow: dates.meetings.window, ownerId: rep, mode }, now);
      expect({ mode, booked: overview.outreach.booked, toSit: overview.meetings.meetingsToSit }).toEqual({ mode, booked: 3, toSit });
      expect((await drills.overviewDrill(tx, { metric: "outreach_bookings", ...window, ownerId: rep, mode })).total).toBe(3);
      expect((await drills.overviewDrill(tx, { metric: "meetings_to_sit", ...dates.meetings.window, ownerId: rep, mode })).total).toBe(toSit);
      // Lead progress agrees: three leads reached Discovery booked, by when each was booked.
      const atBooked = overview.leadProgress.groups.filter((g) => g.reached.includes("discovery_booked")).reduce((n, g) => n + g.count, 0);
      expect({ mode, atBooked }).toEqual({ mode, atBooked: mode === "distinct" ? 2 : 3 });
      expect((await drills.overviewDrill(tx, { metric: "lead_stage", stage: "discovery_booked", ...window, ownerId: rep, mode })).total).toBe(atBooked);
    }
  }
}));

it("counts opportunities, not the people converted into them, and what the pipeline did in the dates", async () => rolledBack(async (tx) => {
  const rep = newId("usr"), brand = newId("br"), pipeline = newId("pip"), company = newId("cmp");
  const [qualified, scoping, proposal, won, lost] = [newId("stg"), newId("stg"), newId("stg"), newId("stg"), newId("stg")];
  await tx.insert(s.users).values({ id: rep, email: `${rep}@example.test`, name: "Pipeline rep" });
  await tx.insert(s.brands).values({ id: brand, name: "Pipeline", slug: brand });
  await tx.insert(s.pipelines).values({ id: pipeline, brandId: brand, name: "Sales", slug: pipeline });
  await tx.insert(s.pipelineStages).values([
    { id: qualified, pipelineId: pipeline, name: "Qualified", slug: "qualified", position: 0, probability: 5 },
    { id: scoping, pipelineId: pipeline, name: "Scoping", slug: "scoping", position: 1, probability: 10 },
    { id: proposal, pipelineId: pipeline, name: "Proposal", slug: "proposal", position: 2, probability: 20 },
    { id: won, pipelineId: pipeline, name: "Won", slug: "won", position: 3, probability: 100, isWon: true },
    { id: lost, pipelineId: pipeline, name: "Lost", slug: "lost", position: 4, probability: 0, isLost: true },
  ]);
  await tx.insert(s.companies).values({ id: company, name: "Two contacts company" });
  const [first, second, third] = [newId("cnt"), newId("cnt"), newId("cnt")];
  await tx.insert(s.contacts).values([first, second, third].map((id) => ({ id, firstName: "Person", companyId: company })));
  const deal = (id: string, extra: Partial<typeof s.deals.$inferInsert>) => ({ id, title: "Opportunity", pipelineId: pipeline, stageId: qualified, contactId: first, companyId: company, ownerId: rep, valueCentimes: 100000n, ...extra });
  const [shared, plain, dropped, test] = [newId("dl"), newId("dl"), newId("dl"), newId("dl")];
  await tx.insert(s.deals).values([
    deal(shared, { stageId: proposal, createdAt: at("2026-10-06T08:00:00Z") }),
    deal(plain, { contactId: third, createdAt: at("2026-10-08T08:00:00Z") }),
    deal(dropped, { stageId: lost, status: "lost", lostAt: at("2026-10-09T08:00:00Z"), createdAt: at("2026-09-01T08:00:00Z") }),
    deal(test, { isTest: true, createdAt: at("2026-10-08T08:00:00Z") }),
  ]);
  // Two people at one company converted into the same opportunity.
  for (const contact of [first, second]) {
    await tx.insert(s.leads).values({ id: newId("lead"), brandId: brand, contactId: contact, companyId: company, ownerId: rep, status: "converted", qualifiedDealId: shared });
  }
  const move = (dealId: string, from: string, to: string, when: string, after: Record<string, unknown> = {}) => {
    const id = newId("aud");
    return tx.insert(s.auditEvents).values({ id, entityType: "deal", entityId: dealId, action: "deal.stage_changed", before: { stageId: from, status: "open" }, after: { ...after, stageId: to, status: to === lost ? "lost" : "open" }, createdAt: at(when) }).then(() => id);
  };
  await move(shared, qualified, scoping, "2026-10-07T11:09:25Z");
  await move(shared, scoping, proposal, "2026-10-07T11:09:27Z");
  await move(dropped, qualified, lost, "2026-10-09T08:00:00Z");
  // A move later marked a mistake is no move, and nor is its correction.
  const mistake = await move(plain, qualified, scoping, "2026-10-09T09:00:00Z");
  await move(plain, scoping, qualified, "2026-10-09T09:05:00Z", { earlierMoveMistake: true, undoes: [mistake] });

  const window = { from: at("2026-10-04T20:00:00Z"), to: at("2026-10-12T20:00:00Z"), ownerId: rep };
  const drill = (metric: import("@/modules/reporting/overview-drill").OverviewDrill, mode: "cumulative" | "distinct", stage?: string) =>
    drills.overviewDrill(tx, { metric, ...window, pipeline, stage, mode });
  const numbers = async (mode: "cumulative" | "distinct") => {
    const p = (await reporting.salesOverview(tx, { ...window, mode }, window.to)).pipelines.find((x) => x.id === pipeline)!;
    return { added: p.added, moved: p.moved, won: p.won, lost: p.lost, stages: Object.fromEntries(p.stages.map((x) => [x.slug, [x.count, x.inPeriod]])) };
  };

  // Cumulative: each opportunity at every stage it reached in the dates, once
  // however many people converted into it; [open now, reached in the dates].
  expect(await numbers("cumulative")).toEqual({ added: 2, moved: 2, won: 0, lost: 1, stages: { qualified: [1, 2], scoping: [0, 1], proposal: [1, 1] } });
  const atQualified = await drill("deal_stage", "cumulative", "qualified");
  expect(atQualified.rows.map((r) => r.id).sort()).toEqual([shared, plain].sort());
  expect(atQualified.rows.find((r) => r.id === shared)?.detail).toBe("Qualified · now Proposal");
  expect((await drill("moved", "cumulative")).rows.map((r) => r.detail)).toEqual(["Scoping → Proposal", "Qualified → Scoping"]);
  expect((await drill("added", "cumulative")).total).toBe(2);
  expect((await drill("lost", "cumulative")).rows.map((r) => r.id)).toEqual([dropped]);

  // Distinct: each once, at the last stage it reached; opened in the dates is Added, not Moved.
  expect(await numbers("distinct")).toEqual({ added: 2, moved: 0, won: 0, lost: 1, stages: { qualified: [1, 1], scoping: [0, 0], proposal: [1, 1] } });
  expect((await drill("deal_stage", "distinct", "proposal")).rows.map((r) => r.id)).toEqual([shared]);
  expect((await drill("moved", "distinct")).total).toBe(0);
  // Opened before the dates, it moved in them from where it began to where it ended.
  const later = { ...window, from: at("2026-10-06T20:00:00Z") };
  const after = (await reporting.salesOverview(tx, { ...later, mode: "distinct" }, window.to)).pipelines.find((x) => x.id === pipeline)!;
  expect({ added: after.added, moved: after.moved }).toEqual({ added: 1, moved: 1 });
  expect((await drills.overviewDrill(tx, { metric: "moved", ...later, pipeline, mode: "distinct" })).rows.map((r) => [r.id, r.detail])).toEqual([[shared, "Qualified → Proposal"]]);
}));

it("keeps to date apart from the dates, agrees with itself in them, and counts Converted per opportunity", async () => rolledBack(async (tx) => {
  // Bastian: Discovery booked read 8 when about 24 had been booked
  // (the card counted each lead at its status now); Meetings and Lead progress
  // gave two numbers for one thing; and Fairview Promotions' two people converted
  // into one opportunity made Converted 7 against 6 opportunities.
  const rep = newId("usr"), brand = newId("br"), pipeline = newId("pip"), stage = newId("stg"), company = newId("cmp");
  await tx.insert(s.users).values({ id: rep, email: `${rep}@example.test`, name: "To date rep" });
  await tx.insert(s.brands).values({ id: brand, name: "To date", slug: brand });
  await tx.insert(s.pipelines).values({ id: pipeline, brandId: brand, name: "Sales", slug: pipeline });
  await tx.insert(s.pipelineStages).values({ id: stage, pipelineId: pipeline, name: "Scoping", slug: "scoping", position: 0, probability: 10 });
  await tx.insert(s.companies).values({ id: company, name: "Two people, one opportunity" });
  const deal = newId("dl"), primary = newId("cnt");
  await tx.insert(s.contacts).values({ id: primary, firstName: "Primary", companyId: company });
  await tx.insert(s.deals).values({ id: deal, title: "Opportunity", pipelineId: pipeline, stageId: stage, contactId: primary, companyId: company, ownerId: rep, createdAt: at("2026-10-08T08:00:00Z") });
  const lead = async (status: "discovery_booked" | "discovery_completed" | "converted" | "disqualified", moves: Array<[string, string, string]>, extra: Partial<typeof s.leads.$inferInsert> = {}) => {
    const id = newId("lead"), contact = newId("cnt");
    await tx.insert(s.contacts).values({ id: contact, firstName: "Person", companyId: company });
    await tx.insert(s.leads).values({ id, brandId: brand, contactId: contact, companyId: company, ownerId: rep, status, createdAt: at("2026-08-01T08:00:00Z"), ...extra });
    for (const [from, to, when] of moves) {
      await tx.insert(s.auditEvents).values({ id: newId("aud"), entityType: "lead", entityId: id, action: to === "converted" ? "lead.converted" : "lead.stage_changed", before: { status: from }, after: { status: to }, createdAt: at(when) });
    }
    return id;
  };
  // Booked, sat and converted in the dates; a colleague converted into the same opportunity a day later.
  const first = await lead("converted", [["contacted", "discovery_booked", "2026-09-01T08:00:00Z"], ["discovery_booked", "discovery_completed", "2026-10-07T08:00:00Z"], ["discovery_completed", "converted", "2026-10-08T08:00:00Z"]], { qualifiedDealId: deal, qualifiedAt: at("2026-10-08T08:00:00Z") });
  await lead("converted", [["contacted", "discovery_booked", "2026-09-02T08:00:00Z"], ["discovery_booked", "discovery_completed", "2026-09-03T08:00:00Z"], ["discovery_completed", "converted", "2026-10-09T08:00:00Z"]], { qualifiedDealId: deal, qualifiedAt: at("2026-10-09T08:00:00Z") });
  // Booked in the dates by moving the lead, no meeting added.
  const booked = await lead("discovery_booked", [["contacted", "discovery_booked", "2026-10-06T08:00:00Z"]]);
  // Booked and sat in August, still there.
  await lead("discovery_completed", [["contacted", "discovery_booked", "2026-08-20T08:00:00Z"], ["discovery_booked", "discovery_completed", "2026-08-25T08:00:00Z"]]);
  // Converted in the dates into an opportunity since deleted: back at Discovery sat.
  await lead("discovery_completed", [["discovery_booked", "discovery_completed", "2026-09-01T08:00:00Z"], ["discovery_completed", "converted", "2026-10-08T09:00:00Z"]]);

  const window = { from: at("2026-10-04T20:00:00Z"), to: at("2026-10-12T20:00:00Z"), ownerId: rep };
  const sum = (groups: Array<{ reached: string[]; count: number }>) => {
    const out: Record<string, number> = {};
    for (const group of groups) for (const step of group.reached) out[step] = (out[step] ?? 0) + group.count;
    return out;
  };
  for (const mode of ["cumulative", "distinct"] as const) {
    const overview = await reporting.salesOverview(tx, { ...window, mode }, window.to);
    // To date, whatever the dates: every stage reached, beside where leads stand now.
    expect(sum(overview.leadsToDate.groups)).toMatchObject({ discovery_booked: 5, discovery_completed: 4, converted: 1 });
    const now: Record<string, number> = {};
    for (const group of overview.leadInventory.groups) now[group.stage] = (now[group.stage] ?? 0) + group.count;
    expect(now).toEqual({ discovery_booked: 1, discovery_completed: 2, converted: 1 });
    expect(overview.leadsToDate).toMatchObject({ total: 5, since: "2026-08-01T08:00:00.000Z" });
    // In the dates, Lead progress, and the records behind each.
    const progress = sum(overview.leadProgress.groups);
    expect({ mode, ...progress }).toMatchObject(mode === "cumulative" ? { mode, discovery_booked: 1, discovery_completed: 1, converted: 1 } : { mode, discovery_booked: 1, converted: 1 });
    expect((await drills.overviewDrill(tx, { metric: "lead_stage", stage: "discovery_booked", ...window, mode })).rows.map((r) => r.id)).toEqual([booked]);
    // The Meetings section counts meetings by the day they sit (Bastian): moves alone date none.
    expect(overview.meetings.meetingsToSit).toBe(0);
    expect((await drills.overviewDrill(tx, { metric: "lead_stage", stage: "converted", ...window, mode })).rows.map((r) => r.id)).toEqual([first]);
  }
  expect((await drills.overviewDrill(tx, { metric: "leads_to_date", stage: "discovery_booked", ...window })).total).toBe(5);
  expect((await drills.overviewDrill(tx, { metric: "leads_to_date", stage: "converted", ...window })).rows.map((r) => r.id)).toEqual([first]);
  // Bastian: each stage to date splits into where its leads are now, adding up to it, each part its own list.
  // Booked, never sat, then disqualified: dropped out of Discovery booked.
  const dropped = await lead("disqualified", [["contacted", "discovery_booked", "2026-09-05T08:00:00Z"], ["discovery_booked", "disqualified", "2026-09-10T08:00:00Z"]]);
  const parts = (await reporting.salesOverview(tx, window, window.to)).leadsToDate.parts;
  expect(parts.discovery_booked).toEqual({ further: 4, here: 1, dropped: 1 });
  expect(parts.discovery_completed).toEqual({ further: 2, here: 2 });
  const part = async (stage: string, part: StagePart) => (await drills.overviewDrill(tx, { metric: "leads_to_date", stage, part, ...window })).rows.map((r) => r.id);
  expect(await part("discovery_booked", "dropped")).toEqual([dropped]);
  expect(await part("discovery_booked", "here")).toEqual([booked]);
  expect((await part("discovery_booked", "further")).length).toBe(4);
}));

it("does not count a move undone within a minute, and counts a lead at the stage it stands at in distinct", async () => rolledBack(async (tx) => {
  // Audit: deals bounced into Proposal for 3 to 23 seconds, and a lead
  // clicked through stages in 5; a meeting booked "on the 13th" (midnight)
  // sorted before that morning's call, so distinct put the lead at Reached out.
  const rep = newId("usr"), brand = newId("br"), company = newId("cmp");
  await tx.insert(s.users).values({ id: rep, email: `${rep}@example.test`, name: "Slip rep" });
  await tx.insert(s.brands).values({ id: brand, name: "Slips", slug: brand });
  await tx.insert(s.companies).values({ id: company, name: "Slip company" });
  const lead = async (status: "contacted" | "discovery_booked", moves: Array<[string, string, string]>) => {
    const id = newId("lead"), contact = newId("cnt");
    await tx.insert(s.contacts).values({ id: contact, firstName: "Person", companyId: company });
    await tx.insert(s.leads).values({ id, brandId: brand, contactId: contact, companyId: company, ownerId: rep, status, createdAt: at("2026-09-01T08:00:00Z") });
    for (const [from, to, when] of moves) {
      await tx.insert(s.auditEvents).values({ id: newId("aud"), entityType: "lead", entityId: id, action: "lead.stage_changed", before: { status: from }, after: { status: to }, createdAt: at(when) });
    }
    return { id, contact };
  };
  // Booked by a slip and straight back 4 seconds later: contacted, never booked.
  const slipped = await lead("contacted", [["new", "contacted", "2026-10-06T08:00:00Z"], ["contacted", "discovery_booked", "2026-10-06T09:00:00Z"], ["discovery_booked", "contacted", "2026-10-06T09:00:04Z"]]);
  // Booked on the 7th, its meeting agreed "on the 7th" at midnight, and a call logged that morning.
  const booked = await lead("discovery_booked", [["new", "outreach_attempted", "2026-10-07T09:00:00Z"]]);
  await tx.insert(s.discoveryMeetings).values({ id: newId("mtg"), leadId: booked.id, contactId: booked.contact, companyId: company, bookedAt: at("2026-10-06T20:00:00Z"), scheduledAt: at("2026-10-14T09:00:00Z") });

  const window = { from: at("2026-10-04T20:00:00Z"), to: at("2026-10-12T20:00:00Z"), ownerId: rep };
  const cumulative = await reporting.salesOverview(tx, { ...window, mode: "cumulative" }, window.to);
  // Booked from outreach on the 7th, by the day it was agreed; it sits on the 14th, after the dates.
  expect([cumulative.outreach.booked, cumulative.meetings.meetingsToSit]).toEqual([1, 0]);
  const atBooked = await drills.overviewDrill(tx, { metric: "lead_stage", stage: "discovery_booked", ...window, mode: "cumulative" });
  expect(atBooked.rows.map((r) => r.id)).toEqual([booked.id]);
  const distinctAt = async (stage: string) => (await drills.overviewDrill(tx, { metric: "lead_stage", stage, ...window, mode: "distinct" })).rows.map((r) => r.id);
  expect(await distinctAt("contacted")).toEqual([slipped.id]);
  expect(await distinctAt("discovery_booked")).toEqual([booked.id]);
  expect(await distinctAt("outreach_attempted")).toEqual([]);
}));
