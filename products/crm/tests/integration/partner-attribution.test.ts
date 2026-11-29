import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Partner attribution + convert-time inheritance through the real service/DB
 * stack (PRD §7). Covers the acceptance criteria that are the "most likely bug":
 * precedence lead→contact→company, conflict flagging, the own-contact/own-company
 * trap, ended-partner rules, delete-restrict, and that a post-convert lead edit
 * never rewrites the deal. Each test owns unique fixtures so the suite re-runs.
 */
describe("partner attribution + inheritance integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let and: typeof import("drizzle-orm").and;
  let userId: string;
  let brandId: string;
  let pipelineId: string;

  // module fns
  let setPartnerAttribution: typeof import("@/modules/partners/attribution").setPartnerAttribution;
  let listAttributablePartners: typeof import("@/modules/partners/repository").listAttributablePartners;
  let getPartnerIntroductions: typeof import("@/modules/partners/repository").getPartnerIntroductions;
  let createPartner: typeof import("@/modules/partners/service").createPartner;
  let createOrMergeContact: typeof import("@/modules/contacts/service").createOrMergeContact;
  let findOrCreateCompany: typeof import("@/modules/contacts/service").findOrCreateCompany;
  let createInboundLead: typeof import("@/modules/leads/service").createInboundLead;
  let qualifyLead: typeof import("@/modules/leads/service").qualifyLead;
  let advanceLeadStatus: typeof import("@/modules/leads/service").advanceLeadStatus;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq, and } = await import("drizzle-orm"));
    ({ setPartnerAttribution } = await import("@/modules/partners/attribution"));
    ({ listAttributablePartners, getPartnerIntroductions } = await import(
      "@/modules/partners/repository"
    ));
    ({ createPartner } = await import("@/modules/partners/service"));
    ({ createOrMergeContact, findOrCreateCompany } = await import("@/modules/contacts/service"));
    ({ createInboundLead, qualifyLead, advanceLeadStatus } = await import(
      "@/modules/leads/service"
    ));

    userId = newId("usr");
    brandId = newId("br");
    pipelineId = newId("pip");
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@test.local`,
      name: "Attribution Owner",
      role: "admin",
    });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Attr Brand" });
    await db.insert(schema.pipelines).values({
      id: pipelineId,
      brandId,
      slug: pipelineId,
      name: "Attr Pipeline",
    });
    await db.insert(schema.pipelineStages).values([
      { id: newId("stg"), pipelineId, name: "New", slug: `new-${pipelineId}`, position: 0 },
      {
        id: newId("stg"),
        pipelineId,
        name: "Won",
        slug: `won-${pipelineId}`,
        position: 1,
        isWon: true,
      },
    ]);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  async function makePartner(tag: string) {
    return db.transaction(async (tx) => {
      const companyId = await findOrCreateCompany(tx, `PCo ${tag} ${newId("x")}`);
      const { contactId } = await createOrMergeContact(
        tx,
        {
          firstName: "P",
          lastName: tag,
          email: `p-${tag}-${newId("x")}@ex.com`,
          preferredLanguage: "en",
          source: "manual",
        },
        { actorUserId: userId },
      );
      const { partnerId } = await createPartner(tx, {
        contactId,
        companyId,
        brandId,
        name: `Partner ${tag}`,
        actorUserId: userId,
      });
      return { partnerId, contactId, companyId };
    });
  }

  async function makeLead(tag: string, companyName?: string) {
    const cap = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "L",
        lastName: tag,
        email: `l-${tag}-${newId("x")}@ex.com`,
        companyName,
        brandId,
        source: "website",
      }),
    );
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId: cap.leadId, to: "contacted", actorUserId: userId }),
    );
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId: cap.leadId, to: "discovery_completed", actorUserId: userId }),
    );
    const lead = (await db.select().from(schema.leads).where(eq(schema.leads.id, cap.leadId)))[0]!;
    return { leadId: cap.leadId, contactId: cap.contactId, companyId: lead.companyId };
  }

  // Admin, so the deal-attribution guards below are exercised on their payout
  // arm rather than short-circuiting on authorization. `userId` is assigned in
  // beforeAll, so the actor has to be built per call, not captured at module
  // scope.
  const attr = (entity: "lead" | "contact" | "company" | "deal", entityId: string, partnerId: string | null) =>
    db.transaction((tx) =>
      setPartnerAttribution(tx, { entity, entityId, partnerId }, { userId, role: "admin" }),
    );

  const qualify = (leadId: string, contactId: string) =>
    db.transaction((tx) =>
      qualifyLead(tx, {
        leadId,
        deal: { title: `Deal ${leadId}`, pipelineId, contactId, currency: "USD", ownerId: userId },
        actorUserId: userId,
      }),
    );

  const dealRow = async (id: string) =>
    (await db.select().from(schema.deals).where(eq(schema.deals.id, id)))[0]!;

  it("attributes and clears a partner on a lead (AC #2)", async () => {
    const p = await makePartner("a");
    const l = await makeLead("a");
    await attr("lead", l.leadId, p.partnerId);
    let lead = (await db.select().from(schema.leads).where(eq(schema.leads.id, l.leadId)))[0]!;
    expect(lead.partnerId).toBe(p.partnerId);
    await attr("lead", l.leadId, null);
    lead = (await db.select().from(schema.leads).where(eq(schema.leads.id, l.leadId)))[0]!;
    expect(lead.partnerId).toBeNull();
  });

  it("refuses a partner as the introducer of their own contact or company (AC #3)", async () => {
    const p = await makePartner("own");
    await expect(attr("contact", p.contactId, p.partnerId)).rejects.toThrow("partner_own_contact");
    await expect(attr("company", p.companyId, p.partnerId)).rejects.toThrow("partner_own_company");
  });

  it("refuses the self-referral trap at the write boundary for a lead on the partner's own contact (AC #3)", async () => {
    // The picker excludes this, but the write path (MCP / server action) must too.
    const p = await makePartner("selfref");
    const leadId = newId("lead");
    await db.insert(schema.leads).values({
      id: leadId,
      contactId: p.contactId, // the partner's OWN contact
      brandId,
      source: "manual",
      status: "new",
    });
    await expect(attr("lead", leadId, p.partnerId)).rejects.toThrow("partner_own_contact");
  });

  it("refuses a lead at the partner's OWN COMPANY — the gap the deal branch never had", async () => {
    // The lead branch used to compare only the contact. That made it a way
    // around the company check: attribute the partner to a lead at their own
    // company (a different colleague there, so the contact check passes),
    // qualify it, and `resolveDealPartner` copies the partner onto the deal —
    // where attributing it directly is refused with `partner_own_company`. The
    // deal would then confirm a percentage and pay out on a self-referral.
    const p = await makePartner("ownco");
    const leadId = newId("lead");
    const otherContactId = await db.transaction(async (tx) => {
      const { contactId } = await createOrMergeContact(
        tx,
        {
          firstName: "Colleague",
          lastName: "AtPartnerCo",
          email: `colleague-${newId("x")}@ex.com`,
          preferredLanguage: "en",
          source: "manual",
        },
        { actorUserId: userId },
      );
      return contactId;
    });
    await db.insert(schema.leads).values({
      id: leadId,
      contactId: otherContactId, // NOT the partner's own contact
      companyId: p.companyId, // but the partner's own company
      brandId,
      source: "manual",
      status: "new",
    });
    await expect(attr("lead", leadId, p.partnerId)).rejects.toThrow("partner_own_company");
  });

  it("only active/pending partners can be newly attributed; ended keeps existing (AC #4)", async () => {
    const active = await makePartner("act");
    const ended = await makePartner("end");
    await db
      .update(schema.partners)
      .set({ status: "ended" })
      .where(eq(schema.partners.id, ended.partnerId));

    const l = await makeLead("act");
    // An ended partner cannot be newly attributed.
    await expect(attr("lead", l.leadId, ended.partnerId)).rejects.toThrow("partner_not_attributable");

    // An active partner can; and it survives the partner later going ended.
    await attr("lead", l.leadId, active.partnerId);
    await db
      .update(schema.partners)
      .set({ status: "ended" })
      .where(eq(schema.partners.id, active.partnerId));
    const lead = (await db.select().from(schema.leads).where(eq(schema.leads.id, l.leadId)))[0]!;
    expect(lead.partnerId).toBe(active.partnerId); // ended partner keeps existing attribution

    // The picker offers active/pending only, and never the partner of its own contact.
    const pick = await makePartner("pick");
    const offered = await listAttributablePartners(db);
    const ids = offered.map((r) => r.id);
    expect(ids).toContain(pick.partnerId);
    expect(ids).not.toContain(ended.partnerId);
    const offeredForOwn = await listAttributablePartners(db, { forContactId: pick.contactId });
    expect(offeredForOwn.map((r) => r.id)).not.toContain(pick.partnerId);
  });

  it("only referral partners can be attributed or offered (Bastian #4)", async () => {
    const delivery = await db.transaction(async (tx) => {
      const companyId = await findOrCreateCompany(tx, `DelCo ${newId("x")}`);
      const { contactId } = await createOrMergeContact(
        tx,
        { firstName: "D", lastName: "Kind", email: `d-${newId("x")}@ex.com`, preferredLanguage: "en", source: "manual" },
        { actorUserId: userId },
      );
      const { partnerId } = await createPartner(tx, {
        contactId,
        companyId,
        brandId,
        name: `Delivery ${newId("x")}`,
        kind: "delivery",
        actorUserId: userId,
      });
      // active so status is never the reason it's excluded — kind must be.
      await tx
        .update(schema.partners)
        .set({ status: "active" })
        .where(eq(schema.partners.id, partnerId));
      return { partnerId };
    });

    const l = await makeLead("kind");
    // Rejected at the write boundary (defence in depth beyond the picker).
    await expect(attr("lead", l.leadId, delivery.partnerId)).rejects.toThrow("partner_not_referral");
    // And never offered by the picker.
    const offered = await listAttributablePartners(db);
    expect(offered.map((r) => r.id)).not.toContain(delivery.partnerId);
  });

  it("does not inherit a partner reclassified to non-referral before convert (Bastian #4)", async () => {
    // Attribute a referral partner, then reclassify it to delivery, then convert:
    // the deal must NOT be credited — convert is an introduction and respects the
    // same kind gate as setPartnerAttribution.
    const p = await makePartner("reclass");
    const l = await makeLead("reclass");
    await attr("lead", l.leadId, p.partnerId); // allowed while referral
    await db
      .update(schema.partners)
      .set({ kind: "delivery" })
      .where(eq(schema.partners.id, p.partnerId));
    const dealId = await qualify(l.leadId, l.contactId);
    const deal = await dealRow(dealId);
    expect(deal.partnerId).toBeNull();
    expect(deal.partnerAttributionConflict).toBe(false);
  });

  it("inherits the lead's partner onto the deal on convert (AC #5)", async () => {
    const p = await makePartner("i5");
    const l = await makeLead("i5");
    await attr("lead", l.leadId, p.partnerId);
    const dealId = await qualify(l.leadId, l.contactId);
    const deal = await dealRow(dealId);
    expect(deal.partnerId).toBe(p.partnerId);
    expect(deal.partnerAttributionConflict).toBe(false);
  });

  it("inherits the contact's partner when the lead has none (AC #6)", async () => {
    const p = await makePartner("i6");
    const l = await makeLead("i6");
    await attr("contact", l.contactId, p.partnerId);
    const dealId = await qualify(l.leadId, l.contactId);
    expect((await dealRow(dealId)).partnerId).toBe(p.partnerId);
  });

  it("takes the lead's partner but flags + audits a conflict when the company disagrees (AC #7)", async () => {
    const pA = await makePartner("i7a");
    const pB = await makePartner("i7b");
    const l = await makeLead("i7", `Conflict Co ${newId("x")}`);
    expect(l.companyId).toBeTruthy();
    await attr("lead", l.leadId, pA.partnerId);
    await attr("company", l.companyId!, pB.partnerId);

    const dealId = await qualify(l.leadId, l.contactId);
    const deal = await dealRow(dealId);
    expect(deal.partnerId).toBe(pA.partnerId); // lead wins
    expect(deal.partnerAttributionConflict).toBe(true);

    const conflictAudit = await db
      .select()
      .from(schema.auditEvents)
      .where(
        and(eq(schema.auditEvents.entityId, dealId), eq(schema.auditEvents.action, "deal.partner_conflict")),
      );
    expect(conflictAudit).toHaveLength(1);
  });

  it("editing the lead's partner after conversion leaves the deal unchanged (AC #8)", async () => {
    const p1 = await makePartner("i8a");
    const p2 = await makePartner("i8b");
    const l = await makeLead("i8");
    await attr("lead", l.leadId, p1.partnerId);
    const dealId = await qualify(l.leadId, l.contactId);
    expect((await dealRow(dealId)).partnerId).toBe(p1.partnerId);

    // The lead is converted; setting a different partner on it must not touch the deal.
    // (setPartnerAttribution allows editing the lead row; inheritance ran once, on convert.)
    await db
      .update(schema.leads)
      .set({ partnerId: p2.partnerId })
      .where(eq(schema.leads.id, l.leadId));
    expect((await dealRow(dealId)).partnerId).toBe(p1.partnerId);
  });

  it("groups introduced records, excluding the partner's own contact and company (AC #3)", async () => {
    const p = await makePartner("i9");
    // Introduce a different contact and a different company.
    const otherContactId = await db.transaction(async (tx) => {
      const { contactId } = await createOrMergeContact(
        tx,
        { firstName: "Intro", lastName: "Person", email: `intro-${newId("x")}@ex.com`, preferredLanguage: "en", source: "manual" },
        { actorUserId: userId },
      );
      return contactId;
    });
    const otherCompanyId = await db.transaction((tx) => findOrCreateCompany(tx, `Intro Co ${newId("x")}`));
    await attr("contact", otherContactId, p.partnerId);
    await attr("company", otherCompanyId, p.partnerId);

    const intro = await getPartnerIntroductions(db, p.partnerId);
    const contactIds = intro.contacts.map((c) => c.id);
    const companyIds = intro.companies.map((c) => c.id);
    expect(contactIds).toContain(otherContactId);
    expect(contactIds).not.toContain(p.contactId); // own contact excluded
    expect(companyIds).toContain(otherCompanyId);
    expect(companyIds).not.toContain(p.companyId); // own company excluded
  });

  it("refuses to delete a partner that still has attribution (AC #20)", async () => {
    const p = await makePartner("del");
    const l = await makeLead("del");
    await attr("lead", l.leadId, p.partnerId);
    await expect(
      db.delete(schema.partners).where(eq(schema.partners.id, p.partnerId)),
    ).rejects.toThrow(); // ON DELETE RESTRICT
  });
});
