import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Converting a lead when its company already has an open opportunity.
 *
 * Bastian: three people sat one discovery meeting; he moved each from
 * Discovery sat to Opportunity and got three Qualified opportunities where he
 * wanted one carrying all three. Converting now offers to join the open one
 * (through `addDealContact`, the "Add person" path), brings the others of the
 * meeting along in the same step, and over MCP refuses to mint a second one
 * unless told to.
 */
describe("converting into an open opportunity", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let leadsService: typeof import("@/modules/leads/service");
  let dealContacts: typeof import("@/modules/deals/contacts");
  const userId = newId("usr");
  const brandId = newId("br");
  const pipelineId = newId("pip");
  const stageId = newId("stg");

  /** A made-up company and `names.length` leads at Discovery sat, all on one calendar event. */
  async function meeting(names: string[], opts: { eventId?: string | null; at?: Date } = {}) {
    const companyId = newId("cmp");
    await db.insert(schema.companies).values({ id: companyId, name: `Kestrel Freight ${companyId}` });
    const eventId = opts.eventId === undefined ? newId("evt") : opts.eventId;
    const at = opts.at ?? new Date("2026-10-13T11:30:00Z");
    const people = [];
    for (const name of names) {
      const contactId = newId("cnt");
      const leadId = newId("lead");
      await db.insert(schema.contacts).values({ id: contactId, firstName: name, lastName: "Testperson", companyId, source: "outbound" });
      await db.insert(schema.leads).values({ id: leadId, contactId, companyId, brandId, source: "outbound", status: "discovery_completed", ownerId: userId });
      await db.insert(schema.discoveryMeetings).values({
        id: newId("mtg"),
        leadId,
        contactId,
        companyId,
        scheduledAt: at,
        bookedAt: new Date("2026-10-01T09:00:00Z"),
        googleEventId: eventId,
        outcome: "sat",
      });
      people.push({ leadId, contactId, name: `${name} Testperson` });
    }
    return { companyId, people };
  }

  const deal = { title: "Kestrel — inquiry", pipelineId, contactId: "" };
  const convert = (input: Omit<Parameters<typeof leadsService.qualifyLead>[1], "actorUserId">) =>
    db.transaction((tx) => leadsService.qualifyLead(tx, { ...input, actorUserId: userId }));
  const dealsAt = async (companyId: string) =>
    db.select({ id: schema.deals.id }).from(schema.deals).where(eq(schema.deals.companyId, companyId));
  const leadRows = async (ids: string[]) =>
    db.select({ id: schema.leads.id, status: schema.leads.status, dealId: schema.leads.qualifiedDealId }).from(schema.leads).where(inArray(schema.leads.id, ids));

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    leadsService = await import("@/modules/leads/service");
    dealContacts = await import("@/modules/deals/contacts");
    await db.insert(schema.users).values({ id: userId, email: `${userId}@test.local`, name: "Convert Owner", role: "admin" });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Test Brand" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Test Pipeline" });
    await db.insert(schema.pipelineStages).values({ id: stageId, pipelineId, name: "Qualified", slug: "qualified", position: 0 });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("lists the others of the meeting, not a colleague who missed it or sat another", async () => {
    const { companyId, people } = await meeting(["Anele", "Bram", "Cleo"]);
    const [anele, bram, cleo] = people;
    // At the same company: one who no-showed this meeting, one on another day.
    const noShow = (await meeting(["Dumi"])).people[0]!;
    await db.update(schema.leads).set({ companyId }).where(eq(schema.leads.id, noShow.leadId));
    await db.update(schema.contacts).set({ companyId }).where(eq(schema.contacts.id, noShow.contactId));
    await db
      .update(schema.discoveryMeetings)
      .set({ companyId, outcome: "no_show", googleEventId: (await db.select({ e: schema.discoveryMeetings.googleEventId }).from(schema.discoveryMeetings).where(eq(schema.discoveryMeetings.leadId, anele!.leadId)))[0]!.e })
      .where(eq(schema.discoveryMeetings.leadId, noShow.leadId));
    const other = (await meeting(["Esi"], { at: new Date("2026-10-09T08:00:00Z") })).people[0]!;
    await db.update(schema.leads).set({ companyId }).where(eq(schema.leads.id, other.leadId));

    const choices = await dealContacts.convertChoices(db, anele!.leadId);
    expect(choices).toEqual({
      opportunities: [],
      suggestedDealId: null,
      meetingMates: [
        { leadId: bram!.leadId, name: bram!.name },
        { leadId: cleo!.leadId, name: cleo!.name },
      ],
    });
  });

  it("makes one opportunity carrying everybody from the meeting in one step, counted once", async () => {
    const { leadsInPeriod } = await import("@/modules/reporting/overview-progress");
    const { companyId, people } = await meeting(["Femi", "Gugu", "Hana"]);
    const ids = people.map((p) => p.leadId);
    const day = { from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000) };
    const counted = async () =>
      (await leadsInPeriod(db, { ...day, mode: "cumulative" }))
        .filter((l) => ids.includes(l.id))
        .map((l) => ({ inDates: l.steps.has("converted"), toDate: l.toDate.has("converted") }));

    const dealId = await convert({ leadId: ids[0]!, deal, newOpportunity: true, bringLeadIds: ids.slice(1) });

    expect(await dealsAt(companyId)).toEqual([{ id: dealId }]);
    expect((await leadRows(ids)).map((l) => [l.status, l.dealId])).toEqual(ids.map(() => ["converted", dealId]));
    expect((await dealContacts.listDealContacts(db, dealId)).map((p) => p.leadId).sort()).toEqual(ids.slice(1).sort());
    // Converted counts opportunities: three people, one opportunity, one Converted.
    const flags = await counted();
    expect(flags.filter((f) => f.inDates)).toHaveLength(1);
    expect(flags.filter((f) => f.toDate)).toHaveLength(1);
  });

  it("joins the open opportunity with dealId, as Add person does, and suggests it", async () => {
    const { companyId, people } = await meeting(["Ines", "Jabu", "Kofi"]);
    const [ines, jabu, kofi] = people;
    const dealId = await convert({ leadId: ines!.leadId, deal, newOpportunity: true });

    // The only open one is pre-selected; the two still open are the meeting's.
    const choices = await dealContacts.convertChoices(db, jabu!.leadId);
    expect(choices.opportunities).toEqual([
      { id: dealId, title: "Kestrel — inquiry", stage: "Qualified", people: [ines!.name] },
    ]);
    expect(choices.suggestedDealId).toBe(dealId);
    expect(choices.meetingMates).toEqual([{ leadId: kofi!.leadId, name: kofi!.name }]);

    expect(await convert({ leadId: jabu!.leadId, dealId, bringLeadIds: [kofi!.leadId] })).toBe(dealId);
    expect(await dealsAt(companyId)).toHaveLength(1);
    expect((await leadRows([jabu!.leadId, kofi!.leadId])).map((l) => l.dealId)).toEqual([dealId, dealId]);
    const audit = await db
      .select({ after: schema.auditEvents.after })
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.entityId, dealId), eq(schema.auditEvents.action, "deal.contact_added")));
    expect(audit.map((a) => (a.after as { leadId: string }).leadId).sort()).toEqual([jabu!.leadId, kofi!.leadId].sort());
  });

  it("refuses a silent second opportunity, naming the open one, and makes one when told to", async () => {
    const { companyId, people } = await meeting(["Lulu", "Mpho"]);
    const dealId = await convert({ leadId: people[0]!.leadId, deal, newOpportunity: true });

    await expect(convert({ leadId: people[1]!.leadId, deal })).rejects.toThrow(
      `An opportunity is already open for this company or person: ${dealId} "Kestrel — inquiry". Put this person on it with dealId, or send newOpportunity: true for a separate one.`,
    );
    expect(await dealsAt(companyId)).toHaveLength(1);
    await expect(convert({ leadId: people[1]!.leadId, deal, dealId, newOpportunity: true })).rejects.toThrow("not both");

    const second = await convert({ leadId: people[1]!.leadId, deal: { ...deal, title: "Kestrel — second depot" }, newOpportunity: true });
    expect(second).not.toBe(dealId);
    expect(await dealsAt(companyId)).toHaveLength(2);
  });

  it("refuses to join a closed opportunity or one at another company, and a stranger brought along", async () => {
    const here = await meeting(["Nia", "Oba", "Pria"]);
    const elsewhere = await meeting(["Quin"]);
    const theirs = await convert({ leadId: elsewhere.people[0]!.leadId, deal, newOpportunity: true });
    const ours = await convert({ leadId: here.people[0]!.leadId, deal, newOpportunity: true });

    await expect(convert({ leadId: here.people[1]!.leadId, dealId: theirs })).rejects.toThrow(
      "That opportunity is not at this lead's company or person.",
    );
    await expect(convert({ leadId: here.people[1]!.leadId, dealId: "dl_nope" })).rejects.toThrow("No opportunity dl_nope");
    const stranger = (await meeting(["Ravi"])).people[0]!;
    await expect(convert({ leadId: here.people[1]!.leadId, dealId: ours, bringLeadIds: [stranger.leadId] })).rejects.toThrow(
      `Not an open lead at this opportunity's company: ${stranger.leadId}.`,
    );
    // Refused whole: nobody moved.
    expect((await leadRows([here.people[1]!.leadId, stranger.leadId])).map((l) => l.status)).toEqual([
      "discovery_completed",
      "discovery_completed",
    ]);

    await db.update(schema.deals).set({ status: "lost", lostAt: new Date() }).where(eq(schema.deals.id, ours));
    await expect(convert({ leadId: here.people[2]!.leadId, dealId: ours })).rejects.toThrow(
      "That opportunity is lost; only an open one can be joined.",
    );
    // A lost one is no reason to refuse a new one.
    expect(await convert({ leadId: here.people[2]!.leadId, deal })).toMatch(/^dl_/);
  });

  it("pre-selects among several only the one a meeting mate is on", async () => {
    const { companyId, people } = await meeting(["Sade", "Tumi"]);
    // A separate deal at the same company, made by hand before the meeting.
    const unrelated = newId("dl");
    await db.insert(schema.deals).values({ id: unrelated, pipelineId, stageId, contactId: people[1]!.contactId, companyId, title: "Kestrel — old site", createdAt: new Date("2026-09-01T00:00:00Z") });
    await db.delete(schema.dealContacts).where(eq(schema.dealContacts.dealId, unrelated));
    const lone = await meeting(["Uma"]);
    await db.update(schema.leads).set({ companyId }).where(eq(schema.leads.id, lone.people[0]!.leadId));
    await db.update(schema.contacts).set({ companyId }).where(eq(schema.contacts.id, lone.people[0]!.contactId));

    // Before anybody from the meeting is converted, two... one open: the only one.
    expect((await dealContacts.convertChoices(db, people[0]!.leadId)).suggestedDealId).toBe(unrelated);
    const meetingDeal = await convert({ leadId: people[0]!.leadId, deal, newOpportunity: true });
    // Tumi sat with Sade: Sade's opportunity, though Tumi is the old one's contact.
    const tumi = await dealContacts.convertChoices(db, people[1]!.leadId);
    expect(tumi.opportunities.map((o) => o.id)).toEqual([unrelated, meetingDeal]);
    expect(tumi.suggestedDealId).toBe(meetingDeal);
    // Uma sat no meeting with anybody: two open, nothing picked for her.
    const uma = await dealContacts.convertChoices(db, lone.people[0]!.leadId);
    expect(uma.opportunities).toHaveLength(2);
    expect(uma.suggestedDealId).toBeNull();
  });

  it("over MCP: joins with dealId and withLeadIds, refuses without either, and get_lead says what it can join", async () => {
    const { buildWriteLayer, crm } = await import("@/mcp/runtime");
    const { companyId, people } = await meeting(["Vusi", "Wren", "Xoli"]);
    const write = buildWriteLayer({ userId, role: "admin" });
    const first = await write.qualifyLead({ leadId: people[0]!.leadId, title: "Kestrel — inquiry", pipelineId });
    expect(first.joined).toBe(false);

    const lead = (await crm.getLead(people[1]!.leadId)) as unknown as { convertChoices: import("@/modules/deals/contacts").ConvertChoices };
    expect(lead.convertChoices.suggestedDealId).toBe(first.dealId);
    expect(lead.convertChoices.meetingMates.map((m) => m.leadId)).toEqual([people[2]!.leadId]);

    await expect(write.qualifyLead({ leadId: people[1]!.leadId, title: "Kestrel — again", pipelineId })).rejects.toThrow(
      `${first.dealId} "Kestrel — inquiry"`,
    );
    expect(await write.qualifyLead({ leadId: people[1]!.leadId, dealId: first.dealId, withLeadIds: [people[2]!.leadId] })).toEqual({
      dealId: first.dealId,
      joined: true,
    });
    expect(await dealsAt(companyId)).toHaveLength(1);
    expect(((await crm.getLead(people[1]!.leadId)) as unknown as { convertChoices: unknown }).convertChoices).toBeNull();
    // Loading the MCP runtime alone takes seconds under the full suite's load.
  }, 30_000);
});
