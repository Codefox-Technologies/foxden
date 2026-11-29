import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * The authorisation matrix (PRD P-2).
 *
 * The rule under test: for every portal read, partner B against partner A's
 * record id returns nothing — and "nothing" means indistinguishable from a
 * record that does not exist, never a 403 that confirms it does.
 *
 * Deliberately written before any portal screen exists. The isolation guarantee
 * should be provable before there is a page tempting anyone to reach past it.
 *
 * The fixture is two partners with a referral each, plus the pieces that have
 * historically leaked across such a boundary: a partner's own contact and
 * company row (which carry their own partner_id), a deal re-attributed away
 * after conversion, and an unattributed lead belonging to no partner at all.
 */
describe("portal scoping integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let repo: typeof import("@/modules/portal/repository");
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;

  const ids = {
    brand: newId("br"),
    owner: newId("usr"),
    pipeline: newId("pl"),
    stageQualified: newId("pst"),
    stageWon: newId("pst"),
    // Partner A — their own contact/company, plus one introduced lead + one deal
    contactA: newId("ct"),
    companyA: newId("cmp"),
    partnerA: newId("prt"),
    leadA: newId("lead"),
    leadContactA: newId("ct"),
    leadCompanyA: newId("cmp"),
    dealA: newId("dl"),
    // Partner B — one introduced lead
    contactB: newId("ct"),
    partnerB: newId("prt"),
    leadB: newId("lead"),
    leadContactB: newId("ct"),
    // A lead nobody introduced
    orphanLead: newId("lead"),
    orphanContact: newId("ct"),
  };

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    repo = await import("@/modules/portal/repository");
    ({ eq, inArray } = await import("drizzle-orm"));

    await db.insert(schema.brands).values({ id: ids.brand, name: "Scope", slug: ids.brand });
    await db.insert(schema.users).values({
      id: ids.owner,
      email: `${ids.owner}@test.local`,
      name: "Rita Owner",
      role: "member",
    });
    await db.insert(schema.pipelines).values({
      id: ids.pipeline,
      brandId: ids.brand,
      name: "Scope pipeline",
      slug: ids.pipeline,
    });
    await db.insert(schema.pipelineStages).values([
      { id: ids.stageQualified, pipelineId: ids.pipeline, name: "Qualified", slug: "qualified-opportunity", position: 0 },
      { id: ids.stageWon, pipelineId: ids.pipeline, name: "Closed Won", slug: "closed-won", position: 1, isWon: true },
    ]);

    await db.insert(schema.contacts).values([
      { id: ids.contactA, firstName: "Alice", lastName: "PartnerA" },
      { id: ids.contactB, firstName: "Bob", lastName: "PartnerB" },
      { id: ids.leadContactA, firstName: "Lead", lastName: "OfA" },
      { id: ids.leadContactB, firstName: "Lead", lastName: "OfB" },
      { id: ids.orphanContact, firstName: "Lead", lastName: "OfNobody" },
    ]);
    await db.insert(schema.companies).values([
      { id: ids.companyA, name: "Alice's own employer" },
      { id: ids.leadCompanyA, name: "Introduced by A" },
    ]);
    await db.insert(schema.partners).values([
      { id: ids.partnerA, contactId: ids.contactA, companyId: ids.companyA, brandId: ids.brand, name: "Partner A", status: "active", kind: "referral", partnershipNature: "Introduces logistics firms" },
      { id: ids.partnerB, contactId: ids.contactB, brandId: ids.brand, name: "Partner B", status: "active", kind: "referral" },
    ]);

    // A partner's OWN contact and company carry their partner_id — the classic
    // way a "your introductions" list ends up including the partner themselves.
    await db
      .update(schema.contacts)
      .set({ partnerId: ids.partnerA })
      .where(eq(schema.contacts.id, ids.contactA));
    await db
      .update(schema.companies)
      .set({ partnerId: ids.partnerA })
      .where(eq(schema.companies.id, ids.companyA));
    await db
      .update(schema.contacts)
      .set({ partnerId: ids.partnerA })
      .where(eq(schema.contacts.id, ids.leadContactA));
    await db
      .update(schema.companies)
      .set({ partnerId: ids.partnerA })
      .where(eq(schema.companies.id, ids.leadCompanyA));

    await db.insert(schema.deals).values({
      id: ids.dealA,
      pipelineId: ids.pipeline,
      stageId: ids.stageQualified,
      contactId: ids.leadContactA,
      companyId: ids.leadCompanyA,
      ownerId: ids.owner,
      partnerId: ids.partnerA,
      title: "A's converted referral",
      expectedClose: "2026-12-01",
      lostReason: "INTERNAL — must never reach a partner",
      objections: "INTERNAL — must never reach a partner",
      competitor: "INTERNAL — must never reach a partner",
    });
    await db.insert(schema.leads).values([
      { id: ids.leadA, contactId: ids.leadContactA, companyId: ids.leadCompanyA, brandId: ids.brand, partnerId: ids.partnerA, ownerId: ids.owner, status: "converted", qualifiedDealId: ids.dealA },
      { id: ids.leadB, contactId: ids.leadContactB, brandId: ids.brand, partnerId: ids.partnerB, ownerId: ids.owner, status: "contacted" },
      { id: ids.orphanLead, contactId: ids.orphanContact, brandId: ids.brand, status: "new" },
    ]);
  });

  afterAll(async () => {
    await db.delete(schema.leads).where(inArray(schema.leads.id, [ids.leadA, ids.leadB, ids.orphanLead]));
    await db.delete(schema.deals).where(eq(schema.deals.id, ids.dealA));
    // contacts.partner_id and companies.partner_id are ON DELETE RESTRICT —
    // attribution is a commercial record — so the references go before the
    // partner does. Leaving them would strand rows and break the next run.
    await db
      .update(schema.contacts)
      .set({ partnerId: null })
      .where(inArray(schema.contacts.id, [ids.contactA, ids.leadContactA, ids.contactB, ids.leadContactB]));
    await db
      .update(schema.companies)
      .set({ partnerId: null })
      .where(inArray(schema.companies.id, [ids.companyA, ids.leadCompanyA]));
    await db.delete(schema.partners).where(inArray(schema.partners.id, [ids.partnerA, ids.partnerB]));
    await db.delete(schema.pipelineStages).where(eq(schema.pipelineStages.pipelineId, ids.pipeline));
    await db.delete(schema.pipelines).where(eq(schema.pipelines.id, ids.pipeline));
    await db.delete(schema.companies).where(inArray(schema.companies.id, [ids.companyA, ids.leadCompanyA]));
    await db.delete(schema.contacts).where(
      inArray(schema.contacts.id, [ids.contactA, ids.contactB, ids.leadContactA, ids.leadContactB, ids.orphanContact]),
    );
    await db.delete(schema.users).where(eq(schema.users.id, ids.owner));
    await db.delete(schema.brands).where(eq(schema.brands.id, ids.brand));
    await sql.end({ timeout: 5 });
  });

  it("shows each partner only their own referrals", async () => {
    const a = await repo.listReferrals(db, ids.partnerA);
    const b = await repo.listReferrals(db, ids.partnerB);
    expect(a.map((r) => r.id)).toEqual([ids.leadA]);
    expect(b.map((r) => r.id)).toEqual([ids.leadB]);
  });

  it("resolves a converted referral by its deal id as well as its lead id", async () => {
    // The closing-windows card on the overview only holds the deal id, while a
    // converted referral is keyed by the lead it began as. Both must land on
    // the same record, and the lead id stays the canonical one.
    const byLead = await repo.getReferral(db, ids.partnerA, ids.leadA);
    const byDeal = await repo.getReferral(db, ids.partnerA, ids.dealA);
    expect(byDeal?.id).toBe(ids.leadA);
    expect(byDeal).toEqual(byLead);
  });

  it("returns nothing for every portal read when B asks for A's records", async () => {
    // getReferral is the only id-addressed read; the rest are list reads that
    // must simply never contain the other partner's rows.
    expect(await repo.getReferral(db, ids.partnerB, ids.leadA)).toBeNull();
    expect(await repo.getReferral(db, ids.partnerB, ids.dealA)).toBeNull();
    // ...while A's own lookup of the same id works, proving the null is the
    // scoping biting rather than a broken query.
    expect(await repo.getReferral(db, ids.partnerA, ids.leadA)).not.toBeNull();

    const bCompanies = await repo.listIntroducedCompanies(db, ids.partnerB);
    const bPeople = await repo.listIntroducedPeople(db, ids.partnerB);
    expect(bCompanies).toEqual([]);
    expect(bPeople).toEqual([]);

    const bTerms = await repo.getPortalPartnerTerms(db, ids.partnerB);
    expect(bTerms?.partnerId).toBe(ids.partnerB);
    expect(bTerms?.name).not.toContain("Partner A");
  });

  it("cannot be widened by passing a blank or bogus partner id", async () => {
    for (const bogus of ["", "prt_does_not_exist", "%", "' OR 1=1 --"]) {
      expect(await repo.listReferrals(db, bogus)).toEqual([]);
      expect(await repo.getReferral(db, bogus, ids.leadA)).toBeNull();
      expect(await repo.listIntroducedCompanies(db, bogus)).toEqual([]);
      expect(await repo.listIntroducedPeople(db, bogus)).toEqual([]);
      expect(await repo.getPortalPartnerTerms(db, bogus)).toBeNull();
    }
  });

  it("never shows a lead that no partner introduced", async () => {
    for (const partnerId of [ids.partnerA, ids.partnerB]) {
      const referrals = await repo.listReferrals(db, partnerId);
      expect(referrals.map((r) => r.id)).not.toContain(ids.orphanLead);
    }
  });

  it("excludes the partner's own contact and company from their introductions", async () => {
    const companies = await repo.listIntroducedCompanies(db, ids.partnerA);
    const people = await repo.listIntroducedPeople(db, ids.partnerA);
    expect(companies.map((c) => c.id)).toEqual([ids.leadCompanyA]);
    expect(people.map((p) => p.id)).toEqual([ids.leadContactA]);
    // The partner is not one of their own introductions.
    expect(companies.map((c) => c.id)).not.toContain(ids.companyA);
    expect(people.map((p) => p.id)).not.toContain(ids.contactA);
  });

  it("emits only the named fields — internal loss context is not in the object", async () => {
    const [referral] = await repo.listReferrals(db, ids.partnerA);
    expect(referral).toBeDefined();
    if (!referral) return;

    // Not "we remembered to strip it" but "it was never in the object".
    expect(Object.keys(referral).sort()).toEqual(
      [
        "companyName",
        "daysInStage",
        "dealId",
        "endedOn",
        "expectedDecisionOn",
        "id",
        "introducedOn",
        "open",
        "ownerName",
        "personName",
        "reachedOn",
        "stage",
        "stageName",
      ].sort(),
    );
    const serialised = JSON.stringify(referral);
    expect(serialised).not.toContain("INTERNAL");
    for (const forbidden of ["lostReason", "objections", "competitor", "warmth", "idle", "valueCentimes", "partnerPct", "notes"]) {
      expect(serialised).not.toContain(forbidden);
    }
  });

  it("carries the partner's own deal id, and dates only the rungs Fennec records", async () => {
    const [referral] = await repo.listReferrals(db, ids.partnerA);
    expect(referral?.dealId).toBe(ids.dealA);
    // Received is always datable — it is when the introduction was recorded.
    expect(referral?.reachedOn.received).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // The rungs Fennec keeps no timestamp for are absent, not approximated.
    expect(referral?.reachedOn.in_contact).toBeUndefined();
    expect(referral?.reachedOn.proposal).toBeUndefined();
    expect(referral?.reachedOn.decision).toBeUndefined();
  });

  it("hides the deal id of a referral re-attributed to someone else", async () => {
    // The deal is joined only when it also carries this partner's id, so a
    // re-attributed deal stops exposing itself — including its id, which the
    // detail screen would otherwise use to ask for terms and payouts.
    await db
      .update(schema.deals)
      .set({ partnerId: ids.partnerB })
      .where(eq(schema.deals.id, ids.dealA));
    const [referral] = await repo.listReferrals(db, ids.partnerA);
    expect(referral?.dealId).toBeNull();
    expect(referral?.stage).toBe("qualified");
    await db
      .update(schema.deals)
      .set({ partnerId: ids.partnerA })
      .where(eq(schema.deals.id, ids.dealA));
  });

  it("names the Codefox owner but never their email address", async () => {
    const [referral] = await repo.listReferrals(db, ids.partnerA);
    expect(referral?.ownerName).toBe("Rita Owner");
    expect(JSON.stringify(referral)).not.toContain("@test.local");
  });

  it("shows the forecast decision date while the referral is live", async () => {
    // The negative half of this rule (no forecast on a finished referral) is
    // asserted below; without this the gate is only half-pinned and dropping
    // the date entirely would pass the suite.
    const [referral] = await repo.listReferrals(db, ids.partnerA);
    expect(referral?.open).toBe(true);
    expect(referral?.expectedDecisionOn).toBe("2026-12-01");
  });

  it("keeps a referral's identity when it converts", async () => {
    // The lead id is the referral id before and after conversion, so the row
    // does not vanish and reappear in the partner's list.
    const before = await repo.getReferral(db, ids.partnerA, ids.leadA);
    expect(before?.stage).toBe("qualified");
    await db.update(schema.deals).set({ stageId: ids.stageWon }).where(eq(schema.deals.id, ids.dealA));
    const after = await repo.getReferral(db, ids.partnerA, ids.leadA);
    expect(after?.id).toBe(before?.id);
    expect(after?.stage).toBe("won");
    await db
      .update(schema.deals)
      .set({ stageId: ids.stageQualified })
      .where(eq(schema.deals.id, ids.dealA));
  });

  it("stops reading a deal's stage once it is re-attributed to another partner", async () => {
    // The lead is still A's history, but the deal's live stage is no longer
    // A's to see — so it falls back to the last rung statable truthfully.
    await db.update(schema.deals).set({ stageId: ids.stageWon, partnerId: ids.partnerB }).where(eq(schema.deals.id, ids.dealA));
    const stillA = await repo.getReferral(db, ids.partnerA, ids.leadA);
    expect(stillA).not.toBeNull();
    expect(stillA?.stage).toBe("qualified");
    expect(stillA?.stage).not.toBe("won");

    // ...and B now sees the deal as a referral in its own right.
    const bReferrals = await repo.listReferrals(db, ids.partnerB);
    expect(bReferrals.map((r) => r.id)).toContain(ids.dealA);

    await db
      .update(schema.deals)
      .set({ stageId: ids.stageQualified, partnerId: ids.partnerA })
      .where(eq(schema.deals.id, ids.dealA));
  });

  it("does not list a converted lead twice", async () => {
    const referrals = await repo.listReferrals(db, ids.partnerA);
    expect(referrals.length).toBe(new Set(referrals.map((r) => r.id)).size);
    expect(referrals.map((r) => r.id)).not.toContain(ids.dealA); // represented by its lead
  });

  it("filters open from finished", async () => {
    const open = await repo.listReferrals(db, ids.partnerA, { view: "open" });
    expect(open.map((r) => r.id)).toEqual([ids.leadA]);

    await db.update(schema.leads).set({ status: "disqualified", disqualifiedAt: new Date(), qualifiedDealId: null }).where(eq(schema.leads.id, ids.leadA));
    const stillOpen = await repo.listReferrals(db, ids.partnerA, { view: "open" });
    const finished = await repo.listReferrals(db, ids.partnerA, { view: "not_proceeding" });
    expect(stillOpen.map((r) => r.id)).not.toContain(ids.leadA);
    expect(finished.map((r) => r.id)).toContain(ids.leadA);
    // "Won" and "not proceeding" are separate views, not one "closed" bucket —
    // a partner's wins must never be filed next to their dead ends.
    const won = await repo.listReferrals(db, ids.partnerA, { view: "won" });
    expect(won.map((r) => r.id)).not.toContain(ids.leadA);
    // A terminal referral shows the date and no reason.
    const ended = finished.find((r) => r.id === ids.leadA);
    expect(ended?.stage).toBe("not_proceeding");
    expect(ended?.endedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(ended?.expectedDecisionOn).toBeNull();

    await db
      .update(schema.leads)
      .set({ status: "converted", disqualifiedAt: null, qualifiedDealId: ids.dealA })
      .where(eq(schema.leads.id, ids.leadA));
  });

  it("counts the overview from the same scoped read", async () => {
    const a = await repo.getPortalOverview(db, ids.partnerA);
    const b = await repo.getPortalOverview(db, ids.partnerB);
    expect(a.open).toBe(1);
    expect(a.byStage.qualified).toBe(1);
    expect(b.open).toBe(1);
    // B's overview knows nothing of A's referral.
    expect(b.open + b.won + b.notProceeding).toBe(1);
  });

  it("gives a partner with no referrals an empty state, not an error", async () => {
    const empty = newId("prt");
    await expect(repo.listReferrals(db, empty)).resolves.toEqual([]);
    await expect(repo.getPortalOverview(db, empty)).resolves.toMatchObject({ open: 0, won: 0 });
  });

  it("shows the partnership terms as recorded, without the staff-facing fields", async () => {
    const terms = await repo.getPortalPartnerTerms(db, ids.partnerA);
    expect(terms).toMatchObject({
      partnerId: ids.partnerA,
      name: "Partner A",
      status: "active",
      partnershipNature: "Introduces logistics firms",
    });
    expect(Object.keys(terms ?? {}).sort()).toEqual(
      // The agreement's state and the NAME of the signed copy, for Account;
      // where it is stored stays on our side.
      ["agreementFileName", "agreementSigned", "agreementSignedAt", "name", "partnerId", "partnershipNature", "since", "status"].sort(),
    );
    // No start date was recorded: "Partner since" is the day they were added, as Fennec's partner page says.
    expect(terms?.since).toBeInstanceOf(Date);
    const serialised = JSON.stringify(terms);
    for (const forbidden of ["commissionPct", "ownerId", "paymentReference", "paymentNotes", "notes", "agreementUrl", "agreementStoredName"]) {
      expect(serialised).not.toContain(forbidden);
    }
  });
});
