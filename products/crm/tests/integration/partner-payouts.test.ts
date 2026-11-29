import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Partner payout ledger + clawbacks (PRD §9) through the real service/DB. Deals
 * are inserted directly (no createDeal) to avoid the box's GREATEST quirk.
 */
describe("partner payout ledger integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let recordPartnerPayout: typeof import("@/modules/partners/payouts").recordPartnerPayout;
  let confirmPartnerPercentage: typeof import("@/modules/partners/commission").confirmPartnerPercentage;
  let getPartnerNetPaid: typeof import("@/modules/partners/repository").getPartnerNetPaid;
  let listPartnerPayouts: typeof import("@/modules/partners/repository").listPartnerPayouts;
  let getPartnerSummary: typeof import("@/modules/partners/repository").getPartnerSummary;
  let partnerFigures: typeof import("@/modules/partners/repository").partnerFigures;
  let listPartnerIntroductions: typeof import("@/modules/partners/repository").listPartnerIntroductions;
  let repo: typeof import("@/modules/partners/repository");
  let getPortalNetPaid: typeof import("@/modules/portal/money").getPortalNetPaid;
  let createPartner: typeof import("@/modules/partners/service").createPartner;
  let createOrMergeContact: typeof import("@/modules/contacts/service").createOrMergeContact;

  let ownerId: string;
  let memberId: string;
  let brandId: string;
  let pipelineId: string;
  let stageId: string;
  let dealContactId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    ({ recordPartnerPayout } = await import("@/modules/partners/payouts"));
    ({ confirmPartnerPercentage } = await import("@/modules/partners/commission"));
    repo = await import("@/modules/partners/repository");
    ({ getPartnerNetPaid, listPartnerPayouts, getPartnerSummary, partnerFigures, listPartnerIntroductions } = repo);
    ({ getPortalNetPaid } = await import("@/modules/portal/money"));
    ({ createPartner } = await import("@/modules/partners/service"));
    ({ createOrMergeContact } = await import("@/modules/contacts/service"));

    ownerId = newId("usr");
    memberId = newId("usr");
    brandId = newId("br");
    pipelineId = newId("pip");
    stageId = newId("stg");
    await db.insert(schema.users).values([
      { id: ownerId, email: `${ownerId}@t.local`, name: "Owner", role: "admin" },
      { id: memberId, email: `${memberId}@t.local`, name: "Member", role: "member" },
    ]);
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Payout Brand" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Payout" });
    await db.insert(schema.pipelineStages).values({
      id: stageId,
      pipelineId,
      name: "Qualified",
      slug: `q-${pipelineId}`,
      position: 0,
    });
    dealContactId = await db.transaction(async (tx) => {
      const { contactId } = await createOrMergeContact(
        tx,
        { firstName: "Deal", lastName: "Contact", email: `dc-${newId("x")}@ex.com`, preferredLanguage: "en", source: "manual" },
        { actorUserId: ownerId },
      );
      return contactId;
    });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  async function makePartner(tag: string) {
    return db.transaction(async (tx) => {
      const { contactId } = await createOrMergeContact(
        tx,
        { firstName: "Pay", lastName: tag, email: `pp-${tag}-${newId("x")}@ex.com`, preferredLanguage: "en", source: "manual" },
        { actorUserId: ownerId },
      );
      const { partnerId } = await createPartner(tx, { contactId, brandId, name: `Pay ${tag}`, actorUserId: ownerId });
      return partnerId;
    });
  }

  async function makeDeal(opts: { partner: string | null; owner?: string; currency?: string }) {
    const id = newId("dl");
    await db.insert(schema.deals).values({
      id,
      pipelineId,
      stageId,
      contactId: dealContactId,
      ownerId: opts.owner ?? ownerId,
      title: `Deal ${id}`,
      currency: opts.currency ?? "USD",
      status: "open",
      partnerId: opts.partner,
    });
    return id;
  }

  const record = (
    dealId: string,
    amountCentimes: string,
    actor: { userId: string; role: "admin" | "member" } = { userId: ownerId, role: "admin" },
    paidOn = "2026-08-01",
  ) => db.transaction((tx) => recordPartnerPayout(tx, { dealId, amountCentimes, paidOn }, actor));

  const net = async (partnerId: string) => {
    const rows = await getPartnerNetPaid(db, partnerId);
    return new Map(rows.map((r) => [r.currency, r.netCentimes]));
  };

  it("payouts increase, clawbacks decrease net paid (AC #16)", async () => {
    const p = await makePartner("a");
    const d = await makeDeal({ partner: p });
    await record(d, "50000"); // +500.00
    await record(d, "30000"); // +300.00
    expect((await net(p)).get("USD")).toBe(80000n);
    await record(d, "-20000"); // clawback −200.00
    expect((await net(p)).get("USD")).toBe(60000n);
  });

  it("shows a negative balance when clawbacks exceed payments (AC #17)", async () => {
    const p = await makePartner("neg");
    const d = await makeDeal({ partner: p });
    await record(d, "10000");
    await record(d, "-30000");
    expect((await net(p)).get("USD")).toBe(-20000n); // not clamped to zero
  });

  it("groups totals by currency and never sums across them (AC #19, #21)", async () => {
    const p = await makePartner("cur");
    const usd = await makeDeal({ partner: p, currency: "USD" });
    const aed = await makeDeal({ partner: p, currency: "AED" });
    await record(usd, "50000");
    await record(aed, "70000");
    const m = await net(p);
    expect(m.get("USD")).toBe(50000n);
    expect(m.get("AED")).toBe(70000n);
    expect(m.size).toBe(2); // two rows, never a blended single total
  });

  it("is limited to an owner or the deal owner, and needs a partner (PRD §9, §12)", async () => {
    const p = await makePartner("perm");
    const d = await makeDeal({ partner: p, owner: ownerId });
    await expect(record(d, "1000", { userId: memberId, role: "member" })).rejects.toThrow("forbidden");
    const ownDeal = await makeDeal({ partner: p, owner: memberId });
    await record(ownDeal, "1000", { userId: memberId, role: "member" }); // deal owner may
    expect((await net(p)).get("USD")).toBe(1000n);

    const noPartner = await makeDeal({ partner: null });
    await expect(record(noPartner, "1000")).rejects.toThrow("no_partner_attributed");
  });

  it("refuses to delete a partner or deal that still has payouts (AC #20)", async () => {
    const p = await makePartner("del");
    const d = await makeDeal({ partner: p });
    await record(d, "1000");
    await expect(db.delete(schema.deals).where(eq(schema.deals.id, d))).rejects.toThrow();
    await expect(db.delete(schema.partners).where(eq(schema.partners.id, p))).rejects.toThrow();
  });

  it("changing a confirmed % on a deal with payouts needs an extra confirmation (AC #15)", async () => {
    const p = await makePartner("x15");
    const d = await makeDeal({ partner: p });
    await db.transaction((tx) =>
      confirmPartnerPercentage(tx, { dealId: d, partnerPct: "5" }, { userId: ownerId, role: "admin" }),
    );
    await record(d, "1000");
    // Changing the confirmed rate now requires extraConfirm.
    await expect(
      db.transaction((tx) =>
        confirmPartnerPercentage(tx, { dealId: d, partnerPct: "10" }, { userId: ownerId, role: "admin" }),
      ),
    ).rejects.toThrow("payouts_exist_confirm_required");
    await db.transaction((tx) =>
      confirmPartnerPercentage(
        tx,
        { dealId: d, partnerPct: "10", extraConfirm: true },
        { userId: ownerId, role: "admin" },
      ),
    );
    const deal = (await db.select().from(schema.deals).where(eq(schema.deals.id, d)))[0]!;
    expect(Number(deal.partnerPct)).toBe(10);
  });

  it("lists payouts newest-first and summarises a partner", async () => {
    const p = await makePartner("sum");
    const d = await makeDeal({ partner: p });
    await db.transaction((tx) =>
      confirmPartnerPercentage(tx, { dealId: d, partnerPct: "5" }, { userId: ownerId, role: "admin" }),
    );
    await record(d, "10000", { userId: ownerId, role: "admin" }, "2026-07-01");
    await record(d, "20000", { userId: ownerId, role: "admin" }, "2026-08-01");
    const list = await listPartnerPayouts(db, { partnerId: p });
    expect(list.total).toBe(2);
    expect(list.rows[0]!.paidOn >= list.rows[1]!.paidOn).toBe(true); // newest first
    expect(list.rows[0]!.dealTitle).toContain("Deal");

    const summary = await getPartnerSummary(db, p);
    expect(summary.netPaidByCurrency.find((n) => n.currency === "USD")?.netCentimes).toBe(30000n);
    expect(summary.introduced.deals).toBe(1);
    expect(summary.confirmedRates).toHaveLength(1);
    expect(Number(summary.confirmedRates[0]!.partnerPct)).toBe(5);
  });

  it("sums what a partner brought per currency, and counts the shares still to agree", async () => {
    const p = await makePartner("figs");
    const deal = async (status: "open" | "won" | "lost", currency: string, valueCentimes: bigint) => {
      const id = await makeDeal({ partner: p, currency });
      await db.update(schema.deals).set({ status, valueCentimes }).where(eq(schema.deals.id, id));
      return id;
    };
    await deal("open", "USD", 500000n);
    const agreed = await deal("open", "AED", 300000n);
    await deal("won", "USD", 100000n);
    await deal("lost", "USD", 900000n);
    await db.transaction((tx) =>
      confirmPartnerPercentage(tx, { dealId: agreed, partnerPct: "5" }, { userId: ownerId, role: "admin" }),
    );

    const figures = (await partnerFigures(db, [p])).get(p)!;
    // One figure per currency, largest first, never summed across them.
    expect(figures.open).toEqual([
      { currency: "USD", totalCentimes: 500000n, count: 1 },
      { currency: "AED", totalCentimes: 300000n, count: 1 },
    ]);
    expect(figures.won).toEqual([{ currency: "USD", totalCentimes: 100000n, count: 1 }]);
    expect([figures.deals, figures.openCount, figures.wonCount, figures.lostCount]).toEqual([4, 2, 1, 1]);
    // The open and won ones without a confirmed share; a lost one waits for nothing.
    expect(figures.toAgree).toBe(2);
    expect((await getPartnerSummary(db, p)).figures).toEqual(figures);

    const rows = await listPartnerIntroductions(db, {
      partnerId: p,
      kind: "deals",
      ownContactId: "",
      ownCompanyId: null,
      limit: 10,
      offset: 0,
    });
    const row = rows.find((r) => r.id === agreed)!;
    expect(row.stageName).toBe("Qualified");
    expect(row.shareAgreed).toBe(true);
    expect(Number(row.partnerPct)).toBe(5);
    expect(rows.filter((r) => !r.shareAgreed)).toHaveLength(3);
  });

  // Bastian's PRD, section 5 rule 7: a payout on a test record is no
  // payout. The portal left it out; the partner page, the Partners
  // list's column and the MCP tools read these same functions.
  it("leaves a payout on a test record out of a partner's money, and keeps it on that deal's own ledger", async () => {
    const p = await makePartner("test");
    const real = await makeDeal({ partner: p });
    const test = await makeDeal({ partner: p });
    const companyId = newId("cmp");
    await db.insert(schema.companies).values({ id: companyId, name: `Test Co ${companyId}`, isTest: true });
    await db.update(schema.deals).set({ companyId }).where(eq(schema.deals.id, test));
    const today = new Date().toISOString().slice(0, 10);
    await record(real, "50000", undefined, today);
    await record(test, "120000", undefined, today);

    const usd = (rows: { currency: string; netCentimes: bigint }[]) => rows.find((r) => r.currency === "USD")?.netCentimes;
    expect(usd(await getPartnerNetPaid(db, p))).toBe(50000n);
    expect(usd((await getPartnerSummary(db, p)).netPaidByCurrency)).toBe(50000n);
    expect(usd((await repo.netPaidByPartner(db, [p])).get(p) ?? [])).toBe(50000n);
    // The portal's own figure is the same number.
    expect((await getPortalNetPaid(db, p)).find((r) => r.currency === "USD")?.netCentimes).toBe("50000");
    const ledger = await listPartnerPayouts(db, { partnerId: p });
    expect([ledger.total, ledger.rows.map((r) => r.dealId)]).toEqual([1, [real]]);
    expect((await repo.partnerPayoutMonths(db, p, 12)).map((m) => m.paidCentimes)).toEqual([50000n]);
    expect((await repo.partnerPayoutDeals(db, p)).map((d) => d.id)).toEqual([real]);

    // One deal's own ledger still lists it, marked, so the test deal's page shows it.
    const own = await listPartnerPayouts(db, { dealId: test });
    expect(own.rows.map((r) => [r.amountCentimes, r.testRecord])).toEqual([[120000n, true]]);
    expect(usd(await getPartnerNetPaid(db, p, { dealId: test }))).toBe(120000n);

    // Read at read time: clearing the company's flag counts it again.
    await db.update(schema.companies).set({ isTest: false }).where(eq(schema.companies.id, companyId));
    expect(usd(await getPartnerNetPaid(db, p))).toBe(170000n);
    expect((await listPartnerPayouts(db, { partnerId: p })).rows.every((r) => !r.testRecord)).toBe(true);
  });
});
