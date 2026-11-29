import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * A partner paid a fixed amount per won deal (PART-12) through the real
 * services: the amount needs a currency of the workspace's, its deals have no
 * share to agree, payouts are recorded in its currency, and the summary and the
 * portal say it. A share partner beside it reads as before.
 */
describe("a partner paid a fixed amount per won deal", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let commission: typeof import("@/modules/partners/commission");
  let service: typeof import("@/modules/partners/service");
  let repo: typeof import("@/modules/partners/repository");
  let payouts: typeof import("@/modules/partners/payouts");
  let portal: typeof import("@/modules/portal/money");
  let deals: typeof import("@/modules/deals/repository");

  const admin = { userId: newId("usr"), role: "admin" as const };
  const brandId = newId("br");
  const pipelineId = newId("pip");
  const stageId = newId("stg");
  let fixedId: string;
  let shareId: string;
  let contactId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    commission = await import("@/modules/partners/commission");
    service = await import("@/modules/partners/service");
    repo = await import("@/modules/partners/repository");
    payouts = await import("@/modules/partners/payouts");
    portal = await import("@/modules/portal/money");
    deals = await import("@/modules/deals/repository");
    await db.insert(schema.users).values({ id: admin.userId, email: `${admin.userId}@t.local`, name: "Admin", role: "admin" });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Fixed Brand" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Fixed" });
    await db.insert(schema.pipelineStages).values({ id: stageId, pipelineId, name: "Qualified", slug: `q-${pipelineId}`, position: 0, role: "qualified" });
    contactId = newId("cnt");
    const [pc1, pc2] = [newId("cnt"), newId("cnt")];
    await db.insert(schema.contacts).values([{ id: contactId, firstName: "Deal" }, { id: pc1, firstName: "Fixed" }, { id: pc2, firstName: "Share" }]);
    ({ partnerId: fixedId } = await db.transaction((tx) => service.createPartner(tx, { contactId: pc1, brandId, name: "Fixed partner", commissionPct: "5", actorUserId: admin.userId })));
    ({ partnerId: shareId } = await db.transaction((tx) => service.createPartner(tx, { contactId: pc2, brandId, name: "Share partner", commissionPct: "5", actorUserId: admin.userId })));
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  const makeDeal = async (partnerId: string, status: "open" | "won" = "open") => {
    const id = newId("dl");
    await db.insert(schema.deals).values({ id, pipelineId, stageId, contactId, ownerId: admin.userId, title: `Deal ${id}`, currency: "AED", status, valueCentimes: 2_000_000n, partnerId });
    return id;
  };

  it("needs an amount and one of the workspace's currencies", async () => {
    await expect(db.transaction((tx) => service.updatePartner(tx, fixedId, { commissionKind: "fixed" }, admin.userId))).rejects.toThrow("commission_fixed_amount_invalid");
    await expect(
      db.transaction((tx) => service.updatePartner(tx, fixedId, { commissionKind: "fixed", commissionFixedCentimes: 150_000n, commissionFixedCurrency: "XXX" }, admin.userId)),
    ).rejects.toThrow("commission_fixed_currency_invalid");
    // The 0211 check holds even past the service.
    await expect(db.update(schema.partners).set({ commissionKind: "fixed" }).where(eq(schema.partners.id, fixedId))).rejects.toThrow();
    await db.transaction((tx) => service.updatePartner(tx, fixedId, { commissionKind: "fixed", commissionFixedCentimes: 150_000n, commissionFixedCurrency: "USD" }, admin.userId));
    const row = (await db.select().from(schema.partners).where(eq(schema.partners.id, fixedId)))[0]!;
    expect(commission.commissionTerms(row)).toEqual({ kind: "fixed", amountCentimes: 150_000n, currency: "USD" });
    // The standing share stays, for a switch back.
    expect(row.commissionPct).toBe("5.00");
  });

  it("has no share to agree: not in the queue, not counted, and confirming one is refused", async () => {
    const fixedDeal = await makeDeal(fixedId);
    const shareDeal = await makeDeal(shareId);
    const queue = (await deals.listBoardDeals(db, { unconfirmedReferral: true, pipelineSlug: pipelineId, limit: 500 })).map((d) => d.id);
    expect(queue).toContain(shareDeal);
    expect(queue).not.toContain(fixedDeal);
    const figures = await repo.partnerFigures(db, [fixedId, shareId]);
    expect(figures.get(fixedId)!.toAgree).toBe(0);
    expect(figures.get(shareId)!.toAgree).toBe(1);
    await expect(
      db.transaction((tx) => commission.confirmPartnerPercentage(tx, { dealId: fixedDeal, partnerPct: "5" }, admin)),
    ).rejects.toThrow("partner_paid_fixed_amount");
  });

  it("records a payout in the fixed amount's currency; a share partner's stays in the deal's", async () => {
    const fixedDeal = await makeDeal(fixedId, "won");
    const shareDeal = await makeDeal(shareId, "won");
    const a = await db.transaction((tx) => payouts.recordPartnerPayout(tx, { dealId: fixedDeal, amountCentimes: "150000", paidOn: "2026-10-26" }, admin));
    const b = await db.transaction((tx) => payouts.recordPartnerPayout(tx, { dealId: shareDeal, amountCentimes: "100000", paidOn: "2026-10-26" }, admin));
    const currencyOf = async (id: string) => (await db.select().from(schema.partnerPayouts).where(eq(schema.partnerPayouts.id, id)))[0]!.currency;
    expect(await currencyOf(a.payoutId)).toBe("USD");
    expect(await currencyOf(b.payoutId)).toBe("AED");
    expect(await repo.getDealNetPaid(db, fixedDeal)).toEqual([{ currency: "USD", netCentimes: 150_000n }]);
  });

  it("says it in the summary and on the portal; a share partner's deal stays unagreed until confirmed", async () => {
    expect((await repo.getPartnerSummary(db, fixedId)).commission).toEqual({ kind: "fixed", amountCentimes: 150_000n, currency: "USD" });
    expect((await repo.getPartnerSummary(db, shareId)).commission).toEqual({ kind: "share", pct: "5.00" });
    const fixedDeal = await makeDeal(fixedId);
    const shareDeal = await makeDeal(shareId);
    expect((await portal.getPortalDealTerms(db, fixedId, fixedDeal))!.percentage).toEqual({ agreed: true, fixed: { amountCentimes: "150000", currency: "USD" } });
    expect((await portal.getPortalDealTerms(db, shareId, shareDeal))!.percentage).toEqual({ agreed: false });
    // Another partner's deal is still nobody's terms.
    expect(await portal.getPortalDealTerms(db, shareId, fixedDeal)).toBeNull();
  });

  // K3: a partner can start on a fixed amount, created or converted, and the CSV says how each is paid.
  it("starts a partner on a fixed amount, created or converted, and the CSV says how each is paid", async () => {
    const leads = await import("@/modules/partner-leads/service");
    const { partnersToCsv } = await import("@/modules/partners/export");
    const [c1, c2] = [newId("cnt"), newId("cnt")];
    await db.insert(schema.contacts).values([{ id: c1, firstName: "Born fixed" }, { id: c2, firstName: "Converted fixed" }]);
    const fixed = { commissionKind: "fixed" as const, commissionFixedCentimes: 90_000n, commissionFixedCurrency: "USD" };
    await expect(db.transaction((tx) => service.createPartner(tx, { contactId: c1, brandId, name: "No currency", commissionKind: "fixed", commissionFixedCentimes: 90_000n }))).rejects.toThrow("commission_fixed_currency_invalid");
    const { partnerId: born } = await db.transaction((tx) => service.createPartner(tx, { contactId: c1, brandId, name: "Born fixed", ...fixed, actorUserId: admin.userId }));
    const lead = newId("plead");
    await db.insert(schema.partnerLeads).values({ id: lead, contactId: c2, brandId });
    await expect(db.transaction((tx) => leads.convertPartnerLead(tx, { partnerLeadId: lead, terms: { name: "No amount", commissionKind: "fixed", commissionFixedCurrency: "USD" }, actorUserId: admin.userId }))).rejects.toThrow("commission_fixed_amount_invalid");
    const converted = await db.transaction((tx) => leads.convertPartnerLead(tx, { partnerLeadId: lead, terms: { name: "Converted fixed", ...fixed }, actorUserId: admin.userId }));
    for (const id of [born, converted]) {
      expect((await repo.getPartnerSummary(db, id)).commission).toEqual({ kind: "fixed", amountCentimes: 90_000n, currency: "USD" });
    }
    const { rows } = await repo.listPartners(db, { limit: 500 });
    const csv = partnersToCsv(rows.filter((r) => [born, shareId].includes(r.partner.id)).sort((a, b) => a.partner.name.localeCompare(b.partner.name))).split("\r\n");
    expect(csv[0]!.split(",").slice(-3)).toEqual(["Since", "Paid by", "Fixed amount per won deal"]);
    expect(csv[1]!.split(",").slice(-2)).toEqual(["fixed", "900 USD"]);
    expect(csv[2]!.split(",").slice(-2)).toEqual(["share", ""]);
  });
});
