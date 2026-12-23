import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * The money a partner is shown (PRD P-4).
 *
 * Two acceptance criteria drive this file: net paid per currency must equal
 * `getPartnerNetPaid` for that partner **exactly, including clawbacks**, and a
 * deal with no confirmed percentage must never display a number.
 */
describe("portal money integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let money: typeof import("@/modules/portal/money");
  let partnersRepo: typeof import("@/modules/partners/repository");
  let setSetting: typeof import("@/modules/settings/registry").setSetting;
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;

  const ids = {
    brand: newId("br"),
    owner: newId("usr"),
    pipeline: newId("pl"),
    stageQualified: newId("pst"),
    stageWon: newId("pst"),
    contactA: newId("ct"),
    partnerA: newId("prt"),
    contactB: newId("ct"),
    partnerB: newId("prt"),
    clientContact: newId("ct"),
    dealConfirmed: newId("dl"),
    dealUnconfirmed: newId("dl"),
    dealOther: newId("dl"),
  };

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    money = await import("@/modules/portal/money");
    partnersRepo = await import("@/modules/partners/repository");
    ({ setSetting } = await import("@/modules/settings/registry"));
    ({ eq, inArray } = await import("drizzle-orm"));

    await db.insert(schema.brands).values({ id: ids.brand, name: "Money", slug: ids.brand });
    await db.insert(schema.users).values({
      id: ids.owner,
      email: `${ids.owner}@test.local`,
      name: "Owner",
      role: "member",
    });
    await db.insert(schema.pipelines).values({
      id: ids.pipeline,
      brandId: ids.brand,
      name: "Money pipeline",
      slug: ids.pipeline,
    });
    await db.insert(schema.pipelineStages).values([
      { id: ids.stageQualified, pipelineId: ids.pipeline, name: "Qualified", slug: "qualified-opportunity", position: 0 },
      { id: ids.stageWon, pipelineId: ids.pipeline, name: "Closed Won", slug: "closed-won", position: 1, isWon: true },
    ]);
    await db.insert(schema.contacts).values([
      { id: ids.contactA, firstName: "Ann", lastName: "PartnerA" },
      { id: ids.contactB, firstName: "Ben", lastName: "PartnerB" },
      { id: ids.clientContact, firstName: "Client", lastName: "Co" },
    ]);
    await db.insert(schema.partners).values([
      { id: ids.partnerA, contactId: ids.contactA, brandId: ids.brand, name: "Partner A", status: "active", kind: "referral" },
      { id: ids.partnerB, contactId: ids.contactB, brandId: ids.brand, name: "Partner B", status: "active", kind: "referral" },
    ]);
    await db.insert(schema.deals).values([
      {
        id: ids.dealConfirmed,
        pipelineId: ids.pipeline,
        stageId: ids.stageWon,
        contactId: ids.clientContact,
        ownerId: ids.owner,
        partnerId: ids.partnerA,
        title: "Confirmed deal",
        valueCentimes: 5_000_00n,
        currency: "USD",
        partnerPct: "5.00",
        partnerPctConfirmedAt: new Date("2026-08-01T00:00:00Z"),
      },
      {
        id: ids.dealUnconfirmed,
        pipelineId: ids.pipeline,
        stageId: ids.stageQualified,
        contactId: ids.clientContact,
        ownerId: ids.owner,
        partnerId: ids.partnerA,
        title: "Unconfirmed deal",
        valueCentimes: 2_000_00n,
        currency: "USD",
        // Left at the NOT NULL DEFAULT '0' with no confirmation — the trap.
      },
      {
        id: ids.dealOther,
        pipelineId: ids.pipeline,
        stageId: ids.stageWon,
        contactId: ids.clientContact,
        ownerId: ids.owner,
        partnerId: ids.partnerB,
        title: "Partner B's deal",
        valueCentimes: 9_000_00n,
        currency: "USD",
        partnerPct: "6.50",
        partnerPctConfirmedAt: new Date("2026-08-01T00:00:00Z"),
      },
    ]);
    await db.insert(schema.partnerPayouts).values([
      { id: newId("pay"), partnerId: ids.partnerA, dealId: ids.dealConfirmed, amountCentimes: 800_00n, currency: "USD", paidOn: "2026-07-01", reference: "INV-1", notes: "INTERNAL staff note", createdBy: ids.owner },
      { id: newId("pay"), partnerId: ids.partnerA, dealId: ids.dealConfirmed, amountCentimes: -150_00n, currency: "USD", paidOn: "2026-07-15", reference: "CLAWBACK-1", notes: "INTERNAL staff note", createdBy: ids.owner },
      { id: newId("pay"), partnerId: ids.partnerA, dealId: ids.dealConfirmed, amountCentimes: 400_00n, currency: "EUR", paidOn: "2026-07-20", reference: "INV-2", createdBy: ids.owner },
      { id: newId("pay"), partnerId: ids.partnerB, dealId: ids.dealOther, amountCentimes: 999_00n, currency: "USD", paidOn: "2026-07-02", reference: "B-ONLY", createdBy: ids.owner },
    ]);
  });

  afterAll(async () => {
    await db.delete(schema.partnerPayouts).where(inArray(schema.partnerPayouts.partnerId, [ids.partnerA, ids.partnerB]));
    await db.delete(schema.deals).where(inArray(schema.deals.id, [ids.dealConfirmed, ids.dealUnconfirmed, ids.dealOther]));
    await db.delete(schema.partners).where(inArray(schema.partners.id, [ids.partnerA, ids.partnerB]));
    await db.delete(schema.pipelineStages).where(eq(schema.pipelineStages.pipelineId, ids.pipeline));
    await db.delete(schema.pipelines).where(eq(schema.pipelines.id, ids.pipeline));
    await db.delete(schema.contacts).where(inArray(schema.contacts.id, [ids.contactA, ids.contactB, ids.clientContact]));
    await db.delete(schema.users).where(eq(schema.users.id, ids.owner));
    await db.delete(schema.brands).where(eq(schema.brands.id, ids.brand));
    await sql.end({ timeout: 5 });
  });

  it("matches getPartnerNetPaid exactly, including the clawback", async () => {
    const portal = await money.getPortalNetPaid(db, ids.partnerA);
    const staff = await partnersRepo.getPartnerNetPaid(db, ids.partnerA);
    expect(portal).toEqual(staff.map((s) => ({ currency: s.currency, netCentimes: s.netCentimes.toString() })));
    // 800.00 − 150.00 = 650.00 USD, and 400.00 EUR, side by side.
    expect(portal).toEqual([
      { currency: "EUR", netCentimes: "40000" },
      { currency: "USD", netCentimes: "65000" },
    ]);
  });

  it("states payment terms only to a partner with a share: standing, confirmed on a deal, fixed, or already paid", async () => {
    const id = newId("prt");
    const deal = newId("dl");
    const set = (terms: Partial<typeof schema.partners.$inferInsert>) => db.update(schema.partners).set(terms).where(eq(schema.partners.id, id));
    await db.insert(schema.partners).values({ id, contactId: ids.clientContact, brandId: ids.brand, name: "New partner", status: "active", kind: "referral" });
    try {
      expect(await money.hasAgreedShare(db, id)).toBe(false);
      await db.insert(schema.deals).values({ id: deal, pipelineId: ids.pipeline, stageId: ids.stageQualified, contactId: ids.clientContact, ownerId: ids.owner, partnerId: id, title: "Not agreed", valueCentimes: 1_00n, currency: "USD" });
      expect(await money.hasAgreedShare(db, id)).toBe(false);
      await set({ commissionPct: "10.00" });
      expect(await money.hasAgreedShare(db, id)).toBe(true);
      await set({ commissionPct: null, commissionKind: "fixed", commissionFixedCentimes: 500_00n, commissionFixedCurrency: "USD" });
      expect(await money.hasAgreedShare(db, id)).toBe(true);
      await set({ commissionKind: "share", commissionFixedCentimes: null, commissionFixedCurrency: null });
      await db.insert(schema.partnerPayouts).values({ id: newId("pay"), partnerId: id, dealId: deal, amountCentimes: 5_00n, currency: "USD", paidOn: "2026-07-01", createdBy: ids.owner });
      expect(await money.hasAgreedShare(db, id)).toBe(true);
      expect(await money.hasAgreedShare(db, ids.partnerA)).toBe(true); // confirmed on a deal
    } finally {
      await db.delete(schema.partnerPayouts).where(eq(schema.partnerPayouts.partnerId, id));
      await db.delete(schema.deals).where(eq(schema.deals.id, deal));
      await db.delete(schema.partners).where(eq(schema.partners.id, id));
    }
  });

  it("never sums across currencies", async () => {
    const portal = await money.getPortalNetPaid(db, ids.partnerA);
    expect(portal.length).toBe(2);
    // A single combined figure would require an exchange rate we do not hold —
    // and a rate we picked is a number the partner could hold us to.
    const combined = portal.reduce((sum, r) => sum + BigInt(r.netCentimes), 0n);
    expect(portal.some((r) => r.netCentimes === combined.toString())).toBe(false);
  });

  it("shows a clawback as its own dated negative line", async () => {
    const lines = await money.listPortalPayouts(db, ids.partnerA);
    const clawback = lines.find((l) => l.clawback);
    expect(clawback).toMatchObject({
      amountCentimes: "-15000",
      currency: "USD",
      paidOn: "2026-07-15",
      reference: "CLAWBACK-1",
    });
    // Present as a line in its own right, not folded silently into a total.
    expect(lines.length).toBe(3);
    expect(lines.filter((l) => !l.clawback).length).toBe(2);
  });

  it("emits date, deal, amount and reference — and keeps notes internal", async () => {
    const lines = await money.listPortalPayouts(db, ids.partnerA);
    expect(Object.keys(lines[0]!).sort()).toEqual(
      // `dealId` is the partner's own deal, so a line on Earnings opens its referral.
      ["amountCentimes", "clawback", "currency", "dealId", "dealTitle", "id", "paidOn", "reference"].sort(),
    );
    expect(JSON.stringify(lines)).not.toContain("INTERNAL");
    expect(JSON.stringify(lines)).not.toContain("notes");
  });

  it("shows one partner none of another's payouts", async () => {
    const a = await money.listPortalPayouts(db, ids.partnerA);
    const b = await money.listPortalPayouts(db, ids.partnerB);
    expect(JSON.stringify(a)).not.toContain("B-ONLY");
    expect(b.map((l) => l.reference)).toEqual(["B-ONLY"]);
    expect(await money.listPortalPayouts(db, "")).toEqual([]);
    expect(await money.listPortalPayouts(db, "prt_nope")).toEqual([]);
  });

  it("narrows the ledger to one deal for the referral detail screen", async () => {
    const lines = await money.listPortalPayouts(db, ids.partnerA, { dealId: ids.dealConfirmed });
    expect(lines.length).toBe(3);
    // ...but never another partner's deal, even asked for by id.
    expect(await money.listPortalPayouts(db, ids.partnerA, { dealId: ids.dealOther })).toEqual([]);
  });

  it("never displays a number for a deal with no confirmed percentage", async () => {
    const terms = await money.getPortalDealTerms(db, ids.partnerA, ids.dealUnconfirmed);
    expect(terms?.percentage).toEqual({ agreed: false });
    expect(JSON.stringify(terms?.percentage)).not.toContain("0");
  });

  it("shows a confirmed percentage, and the deal value at Qualified and beyond", async () => {
    const terms = await money.getPortalDealTerms(db, ids.partnerA, ids.dealConfirmed);
    expect(terms).toEqual({
      dealId: ids.dealConfirmed,
      percentage: { agreed: true, pct: "5.00" },
      value: { amountCentimes: "500000", currency: "USD" },
      // Carried so the detail screen can derive THIS deal's commission window
      // rather than matching it out of a list that excludes lost deals.
      revenueStartedOn: null,
    });
  });

  // The one switch deciding what a third party sees, and the only thing that
  // connects it to the portal is this read: hard-code it and the case above
  // still passes. Off withholds the value and nothing else; back on, the same
  // call shows it again, so nothing kept the "off".
  it("withholds the deal value, and only the value, while portal_show_deal_value is off", async () => {
    const key = "portal_show_deal_value";
    const found = await db.select().from(schema.appSettings).where(eq(schema.appSettings.key, key));
    try {
      await db.transaction((tx) => setSetting(tx, key, false, ids.owner));
      const terms = await money.getPortalDealTerms(db, ids.partnerA, ids.dealConfirmed);
      expect(terms?.value).toBeNull();
      expect(terms?.percentage).toEqual({ agreed: true, pct: "5.00" });
    } finally {
      // Files share one database, and the case above needs the switch on.
      await db.delete(schema.appSettings).where(eq(schema.appSettings.key, key));
      if (found.length > 0) await db.insert(schema.appSettings).values(found);
    }
    expect((await money.getPortalDealTerms(db, ids.partnerA, ids.dealConfirmed))?.value).toEqual({
      amountCentimes: "500000",
      currency: "USD",
    });
  });

  it("refuses another partner's deal terms by id", async () => {
    expect(await money.getPortalDealTerms(db, ids.partnerA, ids.dealOther)).toBeNull();
    expect(await money.getPortalDealTerms(db, "", ids.dealConfirmed)).toBeNull();
    // ...while its real owner can read it, proving the null is scoping.
    expect(await money.getPortalDealTerms(db, ids.partnerB, ids.dealOther)).not.toBeNull();
  });

  it("gives a partner with no payouts an empty ledger, not an error", async () => {
    const fresh = newId("prt");
    await expect(money.listPortalPayouts(db, fresh)).resolves.toEqual([]);
    await expect(money.getPortalNetPaid(db, fresh)).resolves.toEqual([]);
  });

  it("shows no accrual, forecast or owed figure anywhere", async () => {
    const everything = JSON.stringify({
      net: await money.getPortalNetPaid(db, ids.partnerA),
      ledger: await money.listPortalPayouts(db, ids.partnerA),
      terms: await money.getPortalDealTerms(db, ids.partnerA, ids.dealConfirmed),
    });
    for (const forbidden of ["owed", "accrued", "forecast", "projected", "estimate", "expected"]) {
      expect(everything.toLowerCase()).not.toContain(forbidden);
    }
  });
});
