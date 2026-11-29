import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";
import { INSTANCE_SETTINGS } from "../../scripts/seed-instance-values";

/** The pool `db:seed` writes (`partner_commission_pool_pct`), whatever value this build seeds. */
const SEEDED_POOL = Number(INSTANCE_SETTINGS.partnerCommissionPoolPct);

/**
 * Confirming a deal's partner percentage (PRD §8) through the real service/DB.
 * Deals are inserted directly (not via createDeal) so the suite doesn't depend
 * on the box's postgres-js GREATEST quirk that blocks the convert path locally.
 */
describe("partner percentage confirmation integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let confirmPartnerPercentage: typeof import("@/modules/partners/commission").confirmPartnerPercentage;
  let createPartner: typeof import("@/modules/partners/service").createPartner;
  let createOrMergeContact: typeof import("@/modules/contacts/service").createOrMergeContact;

  let ownerId: string;
  let memberId: string;
  let brandId: string;
  let pipelineId: string;
  let stageId: string;
  let partnerId: string;
  let dealContactId: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    ({ confirmPartnerPercentage } = await import("@/modules/partners/commission"));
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
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Split Brand" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Split" });
    await db.insert(schema.pipelineStages).values({
      id: stageId,
      pipelineId,
      name: "Qualified",
      slug: `q-${pipelineId}`,
      position: 0,
    });

    // A partner (its own contact), plus a separate contact for the deals.
    const p = await db.transaction(async (tx) => {
      const { contactId } = await createOrMergeContact(
        tx,
        { firstName: "Split", lastName: "Partner", email: `sp-${newId("x")}@ex.com`, preferredLanguage: "en", source: "manual" },
        { actorUserId: ownerId },
      );
      return createPartner(tx, { contactId, brandId, name: "Split Partner", commissionPct: "5", actorUserId: ownerId });
    });
    partnerId = p.partnerId;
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

  // Insert a deal directly (no createDeal → no GREATEST). No Date params passed,
  // so stage_entered_at / timestamps take their DB defaults.
  async function makeDeal(opts: { partner?: boolean; owner?: string } = {}) {
    const id = newId("dl");
    await db.insert(schema.deals).values({
      id,
      pipelineId,
      stageId,
      contactId: dealContactId,
      ownerId: opts.owner ?? ownerId,
      title: `Deal ${id}`,
      currency: "USD",
      status: "open",
      partnerId: opts.partner === false ? null : partnerId,
    });
    return id;
  }

  const dealRow = async (id: string) =>
    (await db.select().from(schema.deals).where(eq(schema.deals.id, id)))[0]!;

  it("confirms a percentage: value, timestamp and user recorded (AC #14)", async () => {
    const id = await makeDeal();
    await db.transaction((tx) =>
      confirmPartnerPercentage(tx, { dealId: id, partnerPct: "5" }, { userId: ownerId, role: "admin" }),
    );
    const deal = await dealRow(id);
    expect(Number(deal.partnerPct)).toBe(5);
    expect(deal.partnerPctConfirmedAt).not.toBeNull();
    expect(deal.partnerPctConfirmedBy).toBe(ownerId);
  });

  it("accepts the seeded pool and a share below it, rejects one above it (AC #11)", async () => {
    expect(SEEDED_POOL).toBeGreaterThan(0);
    const half = SEEDED_POOL / 2;
    const id = await makeDeal();
    await db.transaction((tx) =>
      confirmPartnerPercentage(tx, { dealId: id, partnerPct: String(SEEDED_POOL) }, { userId: ownerId, role: "admin" }),
    );
    expect(Number((await dealRow(id)).partnerPct)).toBe(SEEDED_POOL);
    await db.transaction((tx) =>
      confirmPartnerPercentage(tx, { dealId: id, partnerPct: String(half) }, { userId: ownerId, role: "admin" }),
    );
    expect(Number((await dealRow(id)).partnerPct)).toBe(half);
    await expect(
      db.transaction((tx) =>
        confirmPartnerPercentage(tx, { dealId: id, partnerPct: String(SEEDED_POOL + 0.01) }, { userId: ownerId, role: "admin" }),
      ),
    ).rejects.toThrow("partner_pct_out_of_range");
    await expect(
      db.transaction((tx) =>
        confirmPartnerPercentage(tx, { dealId: id, partnerPct: String(SEEDED_POOL + 3) }, { userId: ownerId, role: "admin" }),
      ),
    ).rejects.toThrow("partner_pct_out_of_range");
    expect(Number((await dealRow(id)).partnerPct)).toBe(half); // unchanged
  });

  // partner_commission_pool_pct, read in the confirming transaction. An
  // organisation paying partners out of a 20% pool records 18, which the seeded
  // pool refuses, up to its pool and not past it; one with no pool records any
  // share up to 100.
  it("confirms up to the instance's own pool", async () => {
    const { setSetting } = await import("@/modules/settings/registry");
    const KEY = "partner_commission_pool_pct";
    const found = await db.select().from(schema.appSettings).where(eq(schema.appSettings.key, KEY));
    const confirm = (dealId: string, partnerPct: string) =>
      db.transaction((tx) =>
        confirmPartnerPercentage(tx, { dealId, partnerPct }, { userId: ownerId, role: "admin" }),
      );
    expect(SEEDED_POOL).toBeLessThan(18);
    try {
      await db.transaction((tx) => setSetting(tx, KEY, "20", ownerId));
      const id = await makeDeal();
      await confirm(id, "18");
      expect(Number((await dealRow(id)).partnerPct)).toBe(18);
      await confirm(id, "20");
      expect(Number((await dealRow(id)).partnerPct)).toBe(20);
      await expect(confirm(id, "20.01")).rejects.toThrow("partner_pct_out_of_range");
      expect(Number((await dealRow(id)).partnerPct)).toBe(20); // unchanged

      await db.transaction((tx) => setSetting(tx, KEY, "0", ownerId));
      await confirm(id, "40");
      expect(Number((await dealRow(id)).partnerPct)).toBe(40);
      await expect(confirm(id, "100.01")).rejects.toThrow("partner_pct_out_of_range");
    } finally {
      // Put back the seeded row, or "no row" where there was none.
      await db.delete(schema.appSettings).where(eq(schema.appSettings.key, KEY));
      if (found.length > 0) await db.insert(schema.appSettings).values(found);
    }
  });

  it("rejects confirmation when no partner is attributed (AC #10)", async () => {
    const id = await makeDeal({ partner: false });
    await expect(
      db.transaction((tx) =>
        confirmPartnerPercentage(tx, { dealId: id, partnerPct: "5" }, { userId: ownerId, role: "admin" }),
      ),
    ).rejects.toThrow("no_partner_attributed");
  });

  it("is limited to an owner or the deal owner (PRD §12)", async () => {
    const id = await makeDeal({ owner: ownerId });
    // A member who does not own the deal is refused.
    await expect(
      db.transaction((tx) =>
        confirmPartnerPercentage(tx, { dealId: id, partnerPct: "5" }, { userId: memberId, role: "member" }),
      ),
    ).rejects.toThrow("forbidden");

    // A member who *is* the deal owner may confirm.
    const own = await makeDeal({ owner: memberId });
    await db.transaction((tx) =>
      confirmPartnerPercentage(tx, { dealId: own, partnerPct: "3" }, { userId: memberId, role: "member" }),
    );
    expect(Number((await dealRow(own)).partnerPct)).toBe(3);
  });

  it("clears the attribution conflict flag on confirm", async () => {
    const id = await makeDeal();
    await db.update(schema.deals).set({ partnerAttributionConflict: true }).where(eq(schema.deals.id, id));
    await db.transaction((tx) =>
      confirmPartnerPercentage(tx, { dealId: id, partnerPct: "5" }, { userId: ownerId, role: "admin" }),
    );
    expect((await dealRow(id)).partnerAttributionConflict).toBe(false);
  });

  it("resets a confirmed percentage when the deal's credited partner changes (AC #9)", async () => {
    const { setPartnerAttribution } = await import("@/modules/partners/attribution");
    // A different partner (its own separate contact).
    const otherPartner = await db.transaction(async (tx) => {
      const { contactId } = await createOrMergeContact(
        tx,
        { firstName: "Other", lastName: "Partner", email: `op-${newId("x")}@ex.com`, preferredLanguage: "en", source: "manual" },
        { actorUserId: ownerId },
      );
      const r = await createPartner(tx, { contactId, brandId, name: "Other Partner", actorUserId: ownerId });
      return r.partnerId;
    });
    const id = await makeDeal(); // credited to the module `partnerId`
    await db.transaction((tx) =>
      confirmPartnerPercentage(tx, { dealId: id, partnerPct: "5" }, { userId: ownerId, role: "admin" }),
    );
    expect(Number((await dealRow(id)).partnerPct)).toBe(5);

    // Re-crediting to a different partner must NOT carry the old agreed rate.
    await db.transaction((tx) =>
      setPartnerAttribution(tx, { entity: "deal", entityId: id, partnerId: otherPartner }, { userId: ownerId, role: "admin" }),
    );
    const deal = await dealRow(id);
    expect(deal.partnerId).toBe(otherPartner);
    expect(Number(deal.partnerPct)).toBe(0);
    expect(deal.partnerPctConfirmedAt).toBeNull();
  });

  it("refuses a currency change once payouts exist, and reports net paid per currency", async () => {
    const { recordPartnerPayout } = await import("@/modules/partners/payouts");
    const { getDealNetPaid } = await import("@/modules/partners/repository");
    const { updateDeal } = await import("@/modules/deals/service");
    const id = await makeDeal({ owner: ownerId });

    await db.transaction((tx) =>
      recordPartnerPayout(
        tx,
        { dealId: id, amountCentimes: "50000", paidOn: "2026-01-15" },
        { userId: ownerId, role: "admin" },
      ),
    );
    expect(await getDealNetPaid(db, id)).toEqual([{ currency: "USD", netCentimes: 50000n }]);

    // The payout row copied the deal's currency. Moving the deal now would give
    // it a second one, which no total can render honestly.
    await expect(
      db.transaction((tx) => updateDeal(tx, id, { currency: "AED" }, ownerId)),
    ).rejects.toThrow(/currency cannot change/i);
    expect((await dealRow(id)).currency).toBe("USD");

    // A deal with no payouts is still free to change currency.
    const clean = await makeDeal({ owner: ownerId });
    await db.transaction((tx) => updateDeal(tx, clean, { currency: "AED" }, ownerId));
    expect((await dealRow(clean)).currency).toBe("AED");
  });

  it("never sums payouts across currencies on one deal", async () => {
    // Reachable only for a deal that was mixed before the guard above existed,
    // so the rows are written directly. The old getDealNetPaid returned one
    // bigint for this and the deal page labelled it with the deal's CURRENT
    // currency: 500.00 USD + 1 000.00 AED rendered as "1 500 AED".
    const { getDealNetPaid } = await import("@/modules/partners/repository");
    const id = await makeDeal({ owner: ownerId });
    const partner = (await dealRow(id)).partnerId!;
    await db.insert(schema.partnerPayouts).values([
      { id: newId("ppo"), partnerId: partner, dealId: id, amountCentimes: 50000n, currency: "USD", paidOn: "2026-01-15", createdBy: ownerId },
      { id: newId("ppo"), partnerId: partner, dealId: id, amountCentimes: 100000n, currency: "AED", paidOn: "2026-02-15", createdBy: ownerId },
    ]);
    expect(await getDealNetPaid(db, id)).toEqual([
      { currency: "AED", netCentimes: 100000n },
      { currency: "USD", netCentimes: 50000n },
    ]);
  });

  it("a member who is not the deal owner cannot wipe a CONFIRMED split by re-attributing", async () => {
    const { setPartnerAttribution } = await import("@/modules/partners/attribution");
    const id = await makeDeal({ owner: ownerId });
    await db.transaction((tx) =>
      confirmPartnerPercentage(tx, { dealId: id, partnerPct: "5" }, { userId: ownerId, role: "admin" }),
    );

    // Clearing the partner resets partner_pct and the confirmation. That is the
    // same destructive edit `confirmPartnerPercentage` refuses to a member who
    // is neither an admin nor the deal's owner, reached through the picker
    // instead of the split form — and it used to have no guard at all.
    await expect(
      db.transaction((tx) =>
        setPartnerAttribution(tx, { entity: "deal", entityId: id, partnerId: null }, { userId: memberId, role: "member" }),
      ),
    ).rejects.toThrow("forbidden");

    const deal = await dealRow(id);
    expect(Number(deal.partnerPct)).toBe(5);
    expect(deal.partnerPctConfirmedAt).not.toBeNull();
  });

  it("an UNconfirmed deal stays open to anybody — PRD §12 is not narrowed", async () => {
    const { setPartnerAttribution } = await import("@/modules/partners/attribution");
    const id = await makeDeal({ owner: ownerId });
    // Never confirmed, so nothing is destroyed and any authenticated user may
    // record who introduced the deal.
    await db.transaction((tx) =>
      setPartnerAttribution(tx, { entity: "deal", entityId: id, partnerId: null }, { userId: memberId, role: "member" }),
    );
    expect((await dealRow(id)).partnerId).toBeNull();
  });

  it("refuses re-attribution once a payout has been recorded, even for a manager", async () => {
    const { setPartnerAttribution } = await import("@/modules/partners/attribution");
    const { recordPartnerPayout } = await import("@/modules/partners/payouts");
    const id = await makeDeal({ owner: ownerId });
    await db.transaction((tx) =>
      confirmPartnerPercentage(tx, { dealId: id, partnerPct: "5" }, { userId: ownerId, role: "admin" }),
    );
    await db.transaction((tx) =>
      recordPartnerPayout(
        tx,
        { dealId: id, amountCentimes: "80000", paidOn: "2026-08-05" },
        { userId: ownerId, role: "admin" },
      ),
    );

    // Payout rows keep naming the partner who was PAID; re-pointing the deal
    // does not move them. Allowing it would leave the ledger crediting one
    // partner and the deal crediting another, so it is refused outright rather
    // than gated behind a second confirmation.
    await expect(
      db.transaction((tx) =>
        setPartnerAttribution(tx, { entity: "deal", entityId: id, partnerId: null }, { userId: ownerId, role: "admin" }),
      ),
    ).rejects.toThrow("payouts_exist");

    const deal = await dealRow(id);
    expect(deal.partnerId).not.toBeNull();
    expect(Number(deal.partnerPct)).toBe(5);

    // …and the remedy the refusal names actually works. A clawback is a
    // negative ROW, never a deletion, so a `count(*) > 0` guard could never be
    // satisfied and this deal would have been stuck crediting the wrong partner
    // for good — there is no delete path for `partner_payouts` anywhere in the
    // app, and hand-written SQL is not one (AGENTS.md).
    await db.transaction((tx) =>
      recordPartnerPayout(
        tx,
        { dealId: id, amountCentimes: "-80000", paidOn: "2026-08-12", reference: "clawback" },
        { userId: ownerId, role: "admin" },
      ),
    );
    await db.transaction((tx) =>
      setPartnerAttribution(tx, { entity: "deal", entityId: id, partnerId: null }, { userId: ownerId, role: "admin" }),
    );
    expect((await dealRow(id)).partnerId).toBeNull();
  });

  it("refuses re-attribution on a deal with payouts but NO confirmed rate", async () => {
    const { setPartnerAttribution } = await import("@/modules/partners/attribution");
    const { recordPartnerPayout } = await import("@/modules/partners/payouts");
    const id = await makeDeal({ owner: ownerId });

    // `recordPartnerPayout` needs an attributed partner and an admin-or-owner
    // caller — it does NOT need a confirmed percentage. So this state is real,
    // and while the payouts check sat nested under `confirmedAt` this deal was
    // exactly as re-pointable as one with no money against it at all.
    await db.transaction((tx) =>
      recordPartnerPayout(
        tx,
        { dealId: id, amountCentimes: "40000", paidOn: "2026-08-05" },
        { userId: ownerId, role: "admin" },
      ),
    );
    expect((await dealRow(id)).partnerPctConfirmedAt).toBeNull();

    await expect(
      db.transaction((tx) =>
        setPartnerAttribution(tx, { entity: "deal", entityId: id, partnerId: null }, { userId: ownerId, role: "admin" }),
      ),
    ).rejects.toThrow("payouts_exist");
    expect((await dealRow(id)).partnerId).not.toBeNull();
  });

  it("refuses attributing a partner to a deal on the partner's own contact (AC #3, write path)", async () => {
    const { setPartnerAttribution } = await import("@/modules/partners/attribution");
    const { partnerId: selfPid, ownContact } = await db.transaction(async (tx) => {
      const { contactId } = await createOrMergeContact(
        tx,
        { firstName: "Self", lastName: "Deal", email: `sd-${newId("x")}@ex.com`, preferredLanguage: "en", source: "manual" },
        { actorUserId: ownerId },
      );
      const r = await createPartner(tx, { contactId, brandId, name: "Self Deal", actorUserId: ownerId });
      return { partnerId: r.partnerId, ownContact: contactId };
    });
    const id = newId("dl");
    await db.insert(schema.deals).values({
      id,
      pipelineId,
      stageId,
      contactId: ownContact, // the partner's OWN contact
      ownerId,
      title: "Self deal",
      currency: "USD",
      status: "open",
    });
    await expect(
      db.transaction((tx) => setPartnerAttribution(tx, { entity: "deal", entityId: id, partnerId: selfPid }, { userId: ownerId, role: "admin" })),
    ).rejects.toThrow("partner_own_contact");
  });

  it("sets/clears the referral-revenue start date; gated + audited (Bastian #1/#7)", async () => {
    const { setReferralRevenueStart } = await import("@/modules/partners/referral-period");
    const id = await makeDeal({ owner: ownerId });

    // A member who isn't the deal owner cannot set it.
    await expect(
      db.transaction((tx) =>
        setReferralRevenueStart(tx, { dealId: id, date: "2026-07-01" }, { userId: memberId, role: "member" }),
      ),
    ).rejects.toThrow("forbidden");

    // The owner sets it; the value round-trips and an audit event is written.
    await db.transaction((tx) =>
      setReferralRevenueStart(tx, { dealId: id, date: "2026-07-01" }, { userId: ownerId, role: "admin" }),
    );
    expect((await dealRow(id)).referralRevenueStartedOn).toBe("2026-07-01");
    const audits = await db
      .select()
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.entityId, id));
    expect(audits.some((a) => a.action === "deal.referral_revenue_start_set")).toBe(true);

    // A blank clears it; a malformed date is rejected.
    await db.transaction((tx) =>
      setReferralRevenueStart(tx, { dealId: id, date: "" }, { userId: ownerId, role: "admin" }),
    );
    expect((await dealRow(id)).referralRevenueStartedOn).toBeNull();
    await expect(
      db.transaction((tx) =>
        setReferralRevenueStart(tx, { dealId: id, date: "2026/07/01" }, { userId: ownerId, role: "admin" }),
      ),
    ).rejects.toThrow("referral_date_invalid");

    // Requires a partner — a partnerless deal is refused.
    const noP = await makeDeal({ partner: false });
    await expect(
      db.transaction((tx) =>
        setReferralRevenueStart(tx, { dealId: noP, date: "2026-07-01" }, { userId: ownerId, role: "admin" }),
      ),
    ).rejects.toThrow("no_partner_attributed");
  });
});
