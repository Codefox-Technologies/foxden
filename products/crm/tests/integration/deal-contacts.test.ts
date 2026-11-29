import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * More than one person on an opportunity.
 *
 * Bastian: "Kofi and Tomas sat with us, I converted Kofi into an
 * opportunity and want to do the same with Tomas but don't want my stats saying
 * there's two opportunities."
 *
 * The point of the feature is what does NOT happen — no second deal — so the deal
 * count is asserted as hard as the join row.
 */
describe("deal contacts integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let userId: string;
  let brandId: string;
  let pipelineId: string;
  let stageId: string;
  let companyId: string;

  /** A fresh Kofi, Tomas and their opportunity — every test gets its own. */
  const scenario = async () => {
    const kofi = newId("cnt");
    const tomas = newId("cnt");
    const dealId = newId("dl");
    const leadId = newId("lead");
    // Tomas carries a phone so the call-ingest tests below can reach him the way
    // CloudTalk does — by number.
    const tomasPhone = `+2782${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
    await db.insert(schema.contacts).values([
      { id: kofi, firstName: "Kofi", lastName: "Mensah", companyId, source: "outbound" },
      {
        id: tomas,
        firstName: "Tomas",
        lastName: "Brandt",
        companyId,
        source: "outbound",
        phone: tomasPhone,
        normalizedPhone: tomasPhone,
      },
    ]);
    await db.insert(schema.deals).values({
      id: dealId,
      pipelineId,
      stageId,
      contactId: kofi,
      companyId,
      ownerId: userId,
      title: "Fairview Promotions — inquiry",
    });
    await db.insert(schema.leads).values({
      id: leadId,
      contactId: tomas,
      brandId,
      source: "outbound",
      status: "discovery_completed",
    });
    return { kofi, tomas, tomasPhone, dealId, leadId };
  };

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    userId = newId("usr");
    brandId = newId("br");
    pipelineId = newId("pip");
    stageId = newId("stg");
    companyId = newId("cmp");
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@test.local`,
      name: "Deal Contacts Owner",
      role: "admin",
    });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Test Brand" });
    await db.insert(schema.pipelines).values({
      id: pipelineId,
      brandId,
      slug: pipelineId,
      name: "Test Pipeline",
    });
    await db.insert(schema.pipelineStages).values({
      id: stageId,
      pipelineId,
      name: "Qualified",
      slug: "qualified",
      position: 0,
    });
    await db.insert(schema.companies).values({ id: companyId, name: "Fairview Promotions" });
  });

  /** A referral partner, with the contact every partner row needs. */
  const makePartner = async (name: string) => {
    const contactId = newId("cnt");
    const partnerId = newId("prt");
    await db
      .insert(schema.contacts)
      .values({ id: contactId, firstName: name, lastName: "Partner", source: "outbound" });
    await db.insert(schema.partners).values({
      id: partnerId,
      contactId,
      brandId,
      name,
      kind: "referral",
      status: "active",
    });
    return partnerId;
  };

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("adds the second person without minting a second opportunity", async () => {
    const { addDealContact, listDealContacts } = await import("@/modules/deals/contacts");
    const { tomas, dealId, leadId } = await scenario();
    const before = (await db.select({ id: schema.deals.id }).from(schema.deals)).length;

    const result = await db.transaction((tx) =>
      addDealContact(tx, { dealId, leadId, actorUserId: userId }),
    );

    expect(result).toEqual({ added: true, contactId: tomas });
    // The assertion Bastian actually cares about.
    expect((await db.select({ id: schema.deals.id }).from(schema.deals)).length).toBe(before);

    const people = await listDealContacts(db, dealId);
    expect(people.map((p) => p.contactId)).toEqual([tomas]);
    expect(people[0]?.leadId).toBe(leadId);
  });

  it("shows the opportunity on the attached person's own contact page, labelled", async () => {
    const { addDealContact } = await import("@/modules/deals/contacts");
    const { dealsForContact } = await import("@/modules/contacts/repository");
    const { kofi, tomas, dealId, leadId } = await scenario();

    expect(await dealsForContact(db, tomas)).toHaveLength(0);

    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));

    const tomasDeals = await dealsForContact(db, tomas);
    expect(tomasDeals.map((d) => [d.id, d.role])).toEqual([[dealId, "attached"]]);
    // Same deal, other side of the relationship: Kofi is filed under it.
    const kofiDeals = await dealsForContact(db, kofi);
    expect(kofiDeals.map((d) => [d.id, d.role])).toEqual([[dealId, "primary"]]);
    // The shape the page and deals_for_contact already read is untouched.
    expect(tomasDeals[0]).toMatchObject({ title: "Fairview Promotions — inquiry", status: "open" });
  });

  it("takes the lead out of the open queue and points it at this deal", async () => {
    const { addDealContact } = await import("@/modules/deals/contacts");
    const { eq } = await import("drizzle-orm");
    const { dealId, leadId } = await scenario();

    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));

    const [lead] = await db
      .select({ status: schema.leads.status, dealId: schema.leads.qualifiedDealId })
      .from(schema.leads)
      .where(eq(schema.leads.id, leadId));
    expect(lead).toMatchObject({ status: "converted", dealId });
  });

  it("moves that lead's history onto the opportunity", async () => {
    const { addDealContact } = await import("@/modules/deals/contacts");
    const { recordActivity } = await import("@/modules/activities/service");
    const { eq } = await import("drizzle-orm");
    const { tomas, dealId, leadId } = await scenario();

    const activityId = await db.transaction((tx) =>
      recordActivity(tx, {
        kind: "note",
        subjectType: "contact",
        subjectId: tomas,
        contactId: tomas,
        actorUserId: userId,
        title: "Discovery call with Tomas",
        occurredAt: new Date(),
      }),
    );

    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));

    const [moved] = await db
      .select({ dealId: schema.activities.dealId })
      .from(schema.activities)
      .where(eq(schema.activities.id, activityId));
    expect(moved?.dealId).toBe(dealId);
  });

  it("is idempotent — adding twice writes one row", async () => {
    const { addDealContact, listDealContacts } = await import("@/modules/deals/contacts");
    const { dealId, leadId } = await scenario();

    const first = await db.transaction((tx) =>
      addDealContact(tx, { dealId, leadId, actorUserId: userId }),
    );
    const second = await db.transaction((tx) =>
      addDealContact(tx, { dealId, leadId, actorUserId: userId }),
    );

    expect(first.added).toBe(true);
    expect(second.added).toBe(false);
    expect(await listDealContacts(db, dealId)).toHaveLength(1);
  });

  it("refuses the opportunity's own main contact, and refuses naming both or neither", async () => {
    const { DealContactError, addDealContact } = await import("@/modules/deals/contacts");
    const { kofi, tomas, dealId, leadId } = await scenario();

    await expect(
      db.transaction((tx) => addDealContact(tx, { dealId, contactId: kofi, actorUserId: userId })),
    ).rejects.toBeInstanceOf(DealContactError);
    await expect(
      db.transaction((tx) =>
        addDealContact(tx, { dealId, leadId, contactId: tomas, actorUserId: userId }),
      ),
    ).rejects.toBeInstanceOf(DealContactError);
    await expect(
      db.transaction((tx) => addDealContact(tx, { dealId, actorUserId: userId })),
    ).rejects.toBeInstanceOf(DealContactError);
  });

  it("detaching puts the lead back exactly where it was", async () => {
    const { addDealContact, listDealContacts, removeDealContact } = await import(
      "@/modules/deals/contacts"
    );
    const { leadDecisions } = await import("@/modules/reporting/service");
    const { eq } = await import("drizzle-orm");
    const { tomas, dealId, leadId } = await scenario();
    const before = await leadDecisions(db);

    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));
    expect((await leadDecisions(db)).converted - before.converted).toBe(1);
    const removed = await db.transaction((tx) =>
      removeDealContact(tx, { dealId, contactId: tomas, actorUserId: userId }),
    );

    expect(removed).toEqual({ removed: true });
    expect(await listDealContacts(db, dealId)).toHaveLength(0);
    const [lead] = await db
      .select({
        status: schema.leads.status,
        dealId: schema.leads.qualifiedDealId,
        qualifiedAt: schema.leads.qualifiedAt,
      })
      .from(schema.leads)
      .where(eq(schema.leads.id, leadId));
    // Back to discovery_completed — the status it actually had, not a guess at "new".
    expect(lead).toMatchObject({ status: "discovery_completed", dealId: null, qualifiedAt: null });
    // And the conversion is gone from the decision report too, retroactively:
    // it counts decisions that still stand. Keeping undone ones is a change to
    // make on purpose, with a column of its own, not by accident here.
    expect((await leadDecisions(db)).converted).toBe(before.converted);
  });

  // Reports' Leads tab said 7 converted where the Overview said 6: two people
  // at Fairview Promotions converted into one opportunity (audit).
  it("counts one conversion per opportunity, however many people were converted into it", async () => {
    const { addDealContact } = await import("@/modules/deals/contacts");
    const { leadDecisions, leadsFunnel, leadsTrend } = await import("@/modules/reporting/service");
    const { eq } = await import("drizzle-orm");
    const { kofi, dealId, leadId } = await scenario();
    const converted = async () => [
      (await leadDecisions(db)).converted,
      (await leadsFunnel(db)).converted,
      (await leadsTrend(db, 1)).at(-1)!.converted,
    ];
    const before = await converted();

    // Kofi's lead was converted into the opportunity first, then Tomas's onto it.
    await db.insert(schema.leads).values({
      id: newId("lead"),
      contactId: kofi,
      brandId,
      source: "outbound",
      status: "converted",
      qualifiedDealId: dealId,
      qualifiedAt: new Date(Date.now() - 60_000),
    });
    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));
    expect((await converted()).map((n, i) => n - before[i]!)).toEqual([1, 1, 1]);

    // A test opportunity is no conversion at all.
    await db.update(schema.deals).set({ isTest: true }).where(eq(schema.deals.id, dealId));
    expect(await converted()).toEqual(before);
  });

  it("detaching someone who is not on the deal is a no-op, not an error", async () => {
    const { removeDealContact } = await import("@/modules/deals/contacts");
    const { tomas, dealId } = await scenario();

    expect(
      await db.transaction((tx) =>
        removeDealContact(tx, { dealId, contactId: tomas, actorUserId: userId }),
      ),
    ).toEqual({ removed: false });
  });

  it("a contact with no lead attaches, and detaching converts nothing back", async () => {
    const { addDealContact, removeDealContact } = await import("@/modules/deals/contacts");
    const { and, eq } = await import("drizzle-orm");
    const { dealId } = await scenario();
    const bystander = newId("cnt");
    await db
      .insert(schema.contacts)
      .values({ id: bystander, firstName: "Sam", lastName: "Nkosi", companyId, source: "outbound" });

    await db.transaction((tx) =>
      addDealContact(tx, { dealId, contactId: bystander, actorUserId: userId }),
    );
    const [row] = await db
      .select({
        leadId: schema.dealContacts.leadId,
        prev: schema.dealContacts.leadPrevStatus,
      })
      .from(schema.dealContacts)
      .where(
        and(
          eq(schema.dealContacts.dealId, dealId),
          eq(schema.dealContacts.contactId, bystander),
        ),
      );
    expect(row).toMatchObject({ leadId: null, prev: null });

    expect(
      await db.transaction((tx) =>
        removeDealContact(tx, { dealId, contactId: bystander, actorUserId: userId }),
      ),
    ).toEqual({ removed: true });
  });

  it("a person with an open lead is offered ONCE, as a lead", async () => {
    // The bug this closes: they used to appear twice, as `lead:` and `contact:`,
    // indistinguishable to read. Picking the contact entry attached them without
    // touching the lead, which then sat in the open queue for someone to convert
    // into exactly the second opportunity this feature exists to prevent.
    const { dealContactOptions } = await import("@/modules/deals/contacts");
    const { tomas, dealId, leadId } = await scenario();

    const { options } = await dealContactOptions(db, dealId);
    expect(options.filter((o) => o.value === `lead:${leadId}`)).toHaveLength(1);
    expect(options.filter((o) => o.value === `contact:${tomas}`)).toHaveLength(0);
  });

  // A workspace that calls its leads enquiries. The picker's tag and the attach
  // line are written by this module, not the catalogue, so they read the setting
  // themselves. The row is put back exactly as it was found.
  it("names the lead in this instance's word, in the picker and on the timeline", async () => {
    const { addDealContact, dealContactOptions } = await import("@/modules/deals/contacts");
    const { setSetting } = await import("@/modules/settings/registry");
    const { eq } = await import("drizzle-orm");
    const { tomas, dealId, leadId } = await scenario();
    const found = await db.select().from(schema.appSettings).where(eq(schema.appSettings.key, "lead_noun"));
    await db.transaction((tx) => setSetting(tx, "lead_noun", "Enquiry, Enquiries", userId));
    try {
      const { options } = await dealContactOptions(db, dealId);
      expect(options.find((o) => o.value === `lead:${leadId}`)?.label).toBe(
        "Tomas Brandt — Fairview Promotions · enquiry",
      );
      await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));
      const titles = await db
        .select({ title: schema.activities.title })
        .from(schema.activities)
        .where(eq(schema.activities.contactId, tomas));
      expect(titles.map((row) => row.title)).toContain("Enquiry added to this Opportunity");
    } finally {
      await db.delete(schema.appSettings).where(eq(schema.appSettings.key, "lead_noun"));
      if (found.length > 0) await db.insert(schema.appSettings).values(found);
    }
  });

  it("attaching by contact id still converts their open lead", async () => {
    // Belt and braces for the same hole: MCP has no picker, so the service
    // itself resolves a bare contact id to that person's open lead.
    const { addDealContact } = await import("@/modules/deals/contacts");
    const { eq } = await import("drizzle-orm");
    const { tomas, dealId, leadId } = await scenario();

    await db.transaction((tx) =>
      addDealContact(tx, { dealId, contactId: tomas, actorUserId: userId }),
    );

    const [lead] = await db
      .select({ status: schema.leads.status, dealId: schema.leads.qualifiedDealId })
      .from(schema.leads)
      .where(eq(schema.leads.id, leadId));
    expect(lead).toMatchObject({ status: "converted", dealId });
  });

  it("detaching moves the swept history back off the opportunity", async () => {
    const { addDealContact, removeDealContact } = await import("@/modules/deals/contacts");
    const { recordActivity } = await import("@/modules/activities/service");
    const { eq } = await import("drizzle-orm");
    const { tomas, dealId, leadId } = await scenario();

    const before = await db.transaction((tx) =>
      recordActivity(tx, {
        kind: "note",
        subjectType: "contact",
        subjectId: tomas,
        contactId: tomas,
        actorUserId: userId,
        title: "Discovery call with Tomas",
        occurredAt: new Date(),
      }),
    );
    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));

    // Logged against the deal AFTER attaching — this one belongs to the deal and
    // must survive the detach.
    const after = await db.transaction((tx) =>
      recordActivity(tx, {
        kind: "note",
        subjectType: "deal",
        subjectId: dealId,
        contactId: tomas,
        dealId,
        actorUserId: userId,
        title: "Follow-up on the opportunity",
        occurredAt: new Date(),
      }),
    );

    await db.transaction((tx) =>
      removeDealContact(tx, { dealId, contactId: tomas, actorUserId: userId }),
    );

    const [moved] = await db
      .select({ dealId: schema.activities.dealId })
      .from(schema.activities)
      .where(eq(schema.activities.id, before));
    const [kept] = await db
      .select({ dealId: schema.activities.dealId })
      .from(schema.activities)
      .where(eq(schema.activities.id, after));

    // Put back, so a later proper conversion can still claim it...
    expect(moved?.dealId).toBeNull();
    // ...and the deal's own work is not clawed back with it.
    expect(kept?.dealId).toBe(dealId);
  });

  it("refuses a disqualified lead rather than quietly reversing the decision", async () => {
    const { DealContactError, addDealContact } = await import("@/modules/deals/contacts");
    const { eq } = await import("drizzle-orm");
    const { dealId, leadId } = await scenario();
    await db
      .update(schema.leads)
      .set({ status: "disqualified" })
      .where(eq(schema.leads.id, leadId));

    await expect(
      db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId })),
    ).rejects.toBeInstanceOf(DealContactError);
  });

  it("the same lead cannot sit on two opportunities", async () => {
    const { addDealContact } = await import("@/modules/deals/contacts");
    const { dealId, leadId, kofi } = await scenario();
    const other = newId("dl");
    await db.insert(schema.deals).values({
      id: other,
      pipelineId,
      stageId,
      contactId: kofi,
      companyId,
      ownerId: userId,
      title: "Second opportunity",
    });

    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));
    // Detaching from the first would otherwise reopen a lead still on the second.
    await expect(
      db.transaction((tx) => addDealContact(tx, { dealId: other, leadId, actorUserId: userId })),
    ).rejects.toThrow();
  });

  it("deleting an unrelated lead does not erase someone off an opportunity", async () => {
    const { addDealContact, listDealContacts } = await import("@/modules/deals/contacts");
    const { deleteLead } = await import("@/modules/leads/service");
    const { eq } = await import("drizzle-orm");
    const { tomas, dealId, leadId } = await scenario();

    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));
    // A second, unrelated lead for the same person — deleting it used to make the
    // contact look like an orphan and cascade them off the opportunity.
    const spare = newId("lead");
    await db.insert(schema.leads).values({
      id: spare,
      contactId: tomas,
      brandId,
      source: "outbound",
      status: "new",
    });

    await db.transaction((tx) => deleteLead(tx, { leadId: spare, actorUserId: userId }));

    expect(await listDealContacts(db, dealId)).toHaveLength(1);
    const survivor = await db
      .select({ id: schema.contacts.id })
      .from(schema.contacts)
      .where(eq(schema.contacts.id, tomas));
    expect(survivor).toHaveLength(1);
  });

  it("the From-lead card still names the lead that originated the deal", async () => {
    const { addDealContact } = await import("@/modules/deals/contacts");
    const { getLeadByQualifiedDeal } = await import("@/modules/leads/repository");
    const { eq } = await import("drizzle-orm");
    const { kofi, dealId, leadId } = await scenario();

    // Kofi's lead is the one the deal came from.
    const origin = newId("lead");
    await db.insert(schema.leads).values({
      id: origin,
      contactId: kofi,
      brandId,
      source: "website",
      status: "converted",
      qualifiedDealId: dealId,
    });
    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));

    // Tomas's lead now also points at the deal; the card must not pick it.
    expect((await getLeadByQualifiedDeal(db, dealId))?.id).toBe(origin);
    await db.delete(schema.leads).where(eq(schema.leads.id, origin));
  });

  it("the picker puts the same company first and drops whoever is already on", async () => {
    const { addDealContact, dealContactOptions } = await import("@/modules/deals/contacts");
    const { tomas, dealId, leadId } = await scenario();

    const before = await dealContactOptions(db, dealId);
    const leadOptions = before.options.filter((o) => o.value.startsWith("lead:"));
    // This lead is offered, and flagged as the same company.
    expect(leadOptions.find((o) => o.value === `lead:${leadId}`)?.sameCompany).toBe(true);
    // Same-company entries come first — no `false` may appear before a `true`.
    // (Not "mine is first": sibling tests leave their own open leads at Real
    // Promotions, and within a company the order is by creation.)
    const firstElsewhere = leadOptions.findIndex((o) => !o.sameCompany);
    const lastHere = leadOptions.map((o) => o.sameCompany).lastIndexOf(true);
    if (firstElsewhere !== -1) expect(lastHere).toBeLessThan(firstElsewhere);

    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));

    // Once someone is on the deal they leave the picker — as a lead (now
    // converted) and as a contact (already attached).
    const after = await dealContactOptions(db, dealId);
    expect(after.options.some((o) => o.value === `contact:${tomas}`)).toBe(false);
    expect(after.options.some((o) => o.value === `lead:${leadId}`)).toBe(false);
  });

  it("a search reaches someone the cap would otherwise hide", async () => {
    // Ordering the right company to the top does nothing for the person sitting
    // past the cap: unsearched they are simply not in the list, and the picker
    // reads as broken rather than full.
    const { dealContactOptions } = await import("@/modules/deals/contacts");
    const { dealId, leadId } = await scenario();
    // Tagged names, so re-running against a database that was not dropped still
    // searches only this run's two people.
    const ngubane = newId("cnt");
    const tag = ngubane.slice(-8);
    await db.insert(schema.contacts).values([
      { id: ngubane, firstName: `Zwelakhe${tag}`, lastName: `Ngubane${tag}`, source: "outbound" },
      { id: newId("cnt"), firstName: `Zwelakhe${tag}`, lastName: "Dlamini", source: "outbound" },
    ]);

    // limit 1 stands in for the 200 a real database walks past. One of the two
    // falls off the end — and the list says so rather than passing itself off as
    // everyone.
    const capped = await dealContactOptions(db, dealId, { limit: 1, search: `zwelakhe${tag}` });
    expect(capped.options).toHaveLength(1);
    expect(capped.truncated).toBe(true);

    // Whichever one it was, narrowing reaches them.
    const found = await dealContactOptions(db, dealId, { limit: 1, search: `ngubane${tag}` });
    expect(found.options.map((o) => o.value)).toEqual([`contact:${ngubane}`]);
    expect(found.truncated).toBe(false);

    // Leads are a separate query, matched on the contact behind them.
    const byLead = await dealContactOptions(db, dealId, { search: "brandt" });
    expect(byLead.options.some((o) => o.value === `lead:${leadId}`)).toBe(true);

    // Same-company-first survives the filter — no `false` before a `true`.
    const { options } = await dealContactOptions(db, dealId, { search: "a" });
    const flags = options.filter((o) => o.value.startsWith("lead:")).map((o) => o.sameCompany);
    const firstElsewhere = flags.indexOf(false);
    if (firstElsewhere !== -1) expect(flags.lastIndexOf(true)).toBeLessThan(firstElsewhere);
  });

  it("puts a call taken by an attached person on the opportunity", async () => {
    const { addDealContact } = await import("@/modules/deals/contacts");
    const { processCloudtalkCall } = await import("@/modules/capture/service");
    const { eq } = await import("drizzle-orm");
    const { tomas, tomasPhone, dealId, leadId } = await scenario();

    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));

    // Everything Tomas did BEFORE the attach was swept onto the deal. This is
    // the call he takes after — attribution has to reach the same opportunity.
    const callId = newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId,
        direction: "outbound",
        externalNumber: tomasPhone,
        agentEmail: `${userId}@test.local`,
        talkTimeSec: 120,
      }),
    );

    const [call] = await db
      .select({ contactId: schema.calls.contactId, dealId: schema.calls.dealId, activityId: schema.calls.activityId })
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, callId));
    expect(call?.contactId).toBe(tomas);
    expect(call?.dealId).toBe(dealId);

    const [activity] = await db
      .select({ subjectType: schema.activities.subjectType, dealId: schema.activities.dealId })
      .from(schema.activities)
      .where(eq(schema.activities.id, call!.activityId!));
    expect(activity).toMatchObject({ subjectType: "deal", dealId });
  });

  it("keeps that call on the person's own opportunity when they have one", async () => {
    const { addDealContact } = await import("@/modules/deals/contacts");
    const { processCloudtalkCall } = await import("@/modules/capture/service");
    const { eq } = await import("drizzle-orm");
    const { tomas, tomasPhone, dealId, leadId } = await scenario();

    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));

    // Tomas is a second name on Kofi's deal, and the primary contact of his
    // own — which is the NEWER of the two, so oldest-first alone would pick the
    // wrong one. Being filed under a deal outranks being attached to one.
    const ownDealId = newId("dl");
    await db.insert(schema.deals).values({
      id: ownDealId,
      pipelineId,
      stageId,
      contactId: tomas,
      companyId,
      ownerId: userId,
      title: "Tomas — his own inquiry",
    });

    const callId = newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId,
        direction: "outbound",
        externalNumber: tomasPhone,
        agentEmail: `${userId}@test.local`,
        talkTimeSec: 120,
      }),
    );

    const [call] = await db
      .select({ dealId: schema.calls.dealId })
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, callId));
    expect(call?.dealId).toBe(ownDealId);
    expect(call?.dealId).not.toBe(dealId);
  });
  it("credits the partner who referred the attached lead", async () => {
    // Attaching converts the lead, so the referral has to follow it onto the deal
    // exactly as qualifying it would. It used to be dropped: the partner's portal
    // ticked "Qualified" while no deal credited them and no commission was owed.
    const { addDealContact } = await import("@/modules/deals/contacts");
    const { eq } = await import("drizzle-orm");
    const { dealId, leadId } = await scenario();
    const partnerId = await makePartner("Referrer");
    await db.update(schema.leads).set({ partnerId }).where(eq(schema.leads.id, leadId));

    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));

    const [deal] = await db
      .select({
        partnerId: schema.deals.partnerId,
        conflict: schema.deals.partnerAttributionConflict,
      })
      .from(schema.deals)
      .where(eq(schema.deals.id, dealId));
    expect(deal).toMatchObject({ partnerId, conflict: false });
  });

  it("flags rather than re-points a deal that already credits another partner", async () => {
    const { addDealContact } = await import("@/modules/deals/contacts");
    const { and, eq } = await import("drizzle-orm");
    const { dealId, leadId } = await scenario();
    const introducer = await makePartner("Introducer");
    const incumbent = await makePartner("Incumbent");
    await db.update(schema.leads).set({ partnerId: introducer }).where(eq(schema.leads.id, leadId));
    await db.update(schema.deals).set({ partnerId: incumbent }).where(eq(schema.deals.id, dealId));

    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));

    const [deal] = await db
      .select({
        partnerId: schema.deals.partnerId,
        conflict: schema.deals.partnerAttributionConflict,
      })
      .from(schema.deals)
      .where(eq(schema.deals.id, dealId));
    // The incumbent keeps the credit — a confirmed percentage and its payouts hang
    // off them — and the disagreement goes to a human instead.
    expect(deal).toMatchObject({ partnerId: incumbent, conflict: true });

    const [audit] = await db
      .select({ before: schema.auditEvents.before })
      .from(schema.auditEvents)
      .where(
        and(
          eq(schema.auditEvents.entityId, dealId),
          eq(schema.auditEvents.action, "deal.partner_conflict"),
        ),
      );
    expect(audit?.before).toMatchObject({ leadPartnerId: introducer, dealPartnerId: incumbent });
  });

  it("does not credit a partner that is no longer a referral one", async () => {
    // Same gate setPartnerAttribution applies to a direct credit: a partner
    // reclassified to delivery/technology never earns a new referral.
    const { addDealContact } = await import("@/modules/deals/contacts");
    const { eq } = await import("drizzle-orm");
    const { dealId, leadId } = await scenario();
    const partnerId = await makePartner("Delivery Only");
    await db
      .update(schema.partners)
      .set({ kind: "delivery" })
      .where(eq(schema.partners.id, partnerId));
    await db.update(schema.leads).set({ partnerId }).where(eq(schema.leads.id, leadId));

    await db.transaction((tx) => addDealContact(tx, { dealId, leadId, actorUserId: userId }));

    const [deal] = await db
      .select({
        partnerId: schema.deals.partnerId,
        conflict: schema.deals.partnerAttributionConflict,
      })
      .from(schema.deals)
      .where(eq(schema.deals.id, dealId));
    expect(deal).toMatchObject({ partnerId: null, conflict: false });
  });
});
