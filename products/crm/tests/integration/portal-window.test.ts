import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * The commission window, end to end (PRD P-5).
 *
 * `portalWindow`'s arithmetic is covered by unit tests. What needs a database
 * is the read around it: which of a partner's deals get a window at all, and
 * that the answer is scoped to the partner asking — the same law as every other
 * portal read.
 *
 * The fixture is deliberately awkward: a won deal that has started paying, a won
 * deal that has not, one whose twelve months are long gone, a *lost* deal that
 * nonetheless carries a revenue-start date (bookkeeping happens), an open deal
 * that has started paying early, and another partner's won deal.
 */
describe("portal commission window integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let win: typeof import("@/modules/portal/window");
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;

  const ids = {
    brand: newId("br"),
    owner: newId("usr"),
    pipeline: newId("pl"),
    stageOpen: newId("pst"),
    stageWon: newId("pst"),
    stageLost: newId("pst"),
    contactA: newId("ct"),
    partnerA: newId("prt"),
    contactB: newId("ct"),
    partnerB: newId("prt"),
    client: newId("ct"),
    company: newId("cmp"),
    dealRunning: newId("dl"),
    dealNotStarted: newId("dl"),
    dealEnded: newId("dl"),
    dealLost: newId("dl"),
    dealOpenPaying: newId("dl"),
    dealOfB: newId("dl"),
  };

  /** A start date exactly `months` ago, so the assertions do not rot. */
  function monthsAgo(months: number): string {
    const d = new Date();
    d.setUTCMonth(d.getUTCMonth() - months);
    return d.toISOString().slice(0, 10);
  }

  const allDeals = [
    ids.dealRunning,
    ids.dealNotStarted,
    ids.dealEnded,
    ids.dealLost,
    ids.dealOpenPaying,
    ids.dealOfB,
  ];

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    win = await import("@/modules/portal/window");
    ({ eq, inArray } = await import("drizzle-orm"));

    await db.insert(schema.brands).values({ id: ids.brand, name: "Window", slug: ids.brand });
    await db.insert(schema.users).values({
      id: ids.owner,
      email: `${ids.owner}@test.local`,
      name: "Rita Owner",
      role: "member",
    });
    await db.insert(schema.pipelines).values({
      id: ids.pipeline,
      brandId: ids.brand,
      name: "Window pipeline",
      slug: ids.pipeline,
    });
    await db.insert(schema.pipelineStages).values([
      { id: ids.stageOpen, pipelineId: ids.pipeline, name: "Qualified", slug: "qualified-opportunity", position: 0 },
      { id: ids.stageWon, pipelineId: ids.pipeline, name: "Closed Won", slug: "closed-won", position: 1, isWon: true },
      { id: ids.stageLost, pipelineId: ids.pipeline, name: "Closed Lost", slug: "closed-lost", position: 2, isLost: true },
    ]);
    await db.insert(schema.contacts).values([
      { id: ids.contactA, firstName: "Alice", lastName: "PartnerA" },
      { id: ids.contactB, firstName: "Bob", lastName: "PartnerB" },
      { id: ids.client, firstName: "Cleo", lastName: "Client" },
    ]);
    await db.insert(schema.companies).values({ id: ids.company, name: "Nordic Retail" });
    await db.insert(schema.partners).values([
      { id: ids.partnerA, contactId: ids.contactA, brandId: ids.brand, name: "Partner A", status: "active", kind: "referral" },
      { id: ids.partnerB, contactId: ids.contactB, brandId: ids.brand, name: "Partner B", status: "active", kind: "referral" },
    ]);

    const base = {
      pipelineId: ids.pipeline,
      contactId: ids.client,
      companyId: ids.company,
      ownerId: ids.owner,
      partnerId: ids.partnerA,
    };
    await db.insert(schema.deals).values([
      { ...base, id: ids.dealRunning, stageId: ids.stageWon, title: "Running", referralRevenueStartedOn: monthsAgo(3) },
      { ...base, id: ids.dealNotStarted, stageId: ids.stageWon, title: "Won, not paying yet" },
      { ...base, id: ids.dealEnded, stageId: ids.stageWon, title: "Ended", referralRevenueStartedOn: monthsAgo(18) },
      { ...base, id: ids.dealLost, stageId: ids.stageLost, title: "Lost", referralRevenueStartedOn: monthsAgo(2) },
      { ...base, id: ids.dealOpenPaying, stageId: ids.stageOpen, title: "Open but paying", referralRevenueStartedOn: monthsAgo(1) },
      { ...base, id: ids.dealOfB, stageId: ids.stageWon, title: "B's deal", partnerId: ids.partnerB, referralRevenueStartedOn: monthsAgo(3) },
    ]);
  });

  afterAll(async () => {
    await db.delete(schema.deals).where(inArray(schema.deals.id, allDeals));
    await db.delete(schema.partners).where(inArray(schema.partners.id, [ids.partnerA, ids.partnerB]));
    await db.delete(schema.pipelineStages).where(eq(schema.pipelineStages.pipelineId, ids.pipeline));
    await db.delete(schema.pipelines).where(eq(schema.pipelines.id, ids.pipeline));
    await db.delete(schema.companies).where(eq(schema.companies.id, ids.company));
    await db
      .delete(schema.contacts)
      .where(inArray(schema.contacts.id, [ids.contactA, ids.contactB, ids.client]));
    await db.delete(schema.users).where(eq(schema.users.id, ids.owner));
    await db.delete(schema.brands).where(eq(schema.brands.id, ids.brand));
    await sql.end({ timeout: 5 });
  });

  it("gives a window to every won deal, and to an open one already paying", async () => {
    const rows = await win.listPortalWindows(db, ids.partnerA);
    const byId = new Map(rows.map((r) => [r.dealId, r]));
    expect(byId.get(ids.dealRunning)?.window.state).toBe("running");
    expect(byId.get(ids.dealNotStarted)?.window.state).toBe("not_started");
    expect(byId.get(ids.dealEnded)?.window.state).toBe("ended");
    // The date is what starts the clock, not the stage.
    expect(byId.get(ids.dealOpenPaying)?.window.state).toBe("running");
  });

  it("never shows a window on a lost referral", async () => {
    const rows = await win.listPortalWindows(db, ids.partnerA);
    expect(rows.map((r) => r.dealId)).not.toContain(ids.dealLost);
  });

  it("is scoped to the partner asking", async () => {
    const a = await win.listPortalWindows(db, ids.partnerA);
    const b = await win.listPortalWindows(db, ids.partnerB);
    expect(a.map((r) => r.dealId)).not.toContain(ids.dealOfB);
    expect(b.map((r) => r.dealId)).toEqual([ids.dealOfB]);
  });

  it("cannot be widened by a blank or bogus partner id", async () => {
    for (const bogus of ["", "prt_does_not_exist", "' OR 1=1 --"]) {
      expect(await win.listPortalWindows(db, bogus)).toEqual([]);
    }
  });

  it("carries the deal and company names, and nothing else from the row", async () => {
    const running = (await win.listPortalWindows(db, ids.partnerA)).find(
      (r) => r.dealId === ids.dealRunning,
    );
    expect(running).toBeDefined();
    expect(Object.keys(running!).sort()).toEqual(["companyName", "dealId", "dealTitle", "window"]);
    expect(running!.companyName).toBe("Nordic Retail");
  });

  it("surfaces only the windows closing inside sixty days", async () => {
    const rows = await win.listPortalWindows(db, ids.partnerA);
    // Started 11 months ago → one month left. Nudged in place rather than
    // seeded, so the "closing soon" set is provably driven by the date.
    await db
      .update(schema.deals)
      .set({ referralRevenueStartedOn: monthsAgo(11) })
      .where(eq(schema.deals.id, ids.dealRunning));
    const after = await win.listPortalWindows(db, ids.partnerA);
    expect(win.closingSoon(rows).map((r) => r.dealId)).toEqual([]);
    expect(win.closingSoon(after).map((r) => r.dealId)).toEqual([ids.dealRunning]);
    await db
      .update(schema.deals)
      .set({ referralRevenueStartedOn: monthsAgo(3) })
      .where(eq(schema.deals.id, ids.dealRunning));
  });

  // referral_period_months, read once per list. On a four-month instance the
  // deal that started paying three months ago has one month left, so it is
  // closing soon — on twelve months it is nowhere near.
  it("runs every window for the instance's referral period", async () => {
    const { referralPeriodEnd } = await import("@/modules/partners/referral-period");
    const KEY = "referral_period_months";
    const found = await db.select().from(schema.appSettings).where(eq(schema.appSettings.key, KEY));
    try {
      await db
        .insert(schema.appSettings)
        .values({ key: KEY, value: "4" })
        .onConflictDoUpdate({ target: schema.appSettings.key, set: { value: "4" } });
      const rows = await win.listPortalWindows(db, ids.partnerA);
      const running = rows.find((r) => r.dealId === ids.dealRunning)?.window;
      expect(running?.endsOn).toBe(referralPeriodEnd(monthsAgo(3), 4));
      expect(win.closingSoon(rows).map((r) => r.dealId)).toEqual([ids.dealRunning]);
    } finally {
      await db.delete(schema.appSettings).where(eq(schema.appSettings.key, KEY));
      if (found.length > 0) await db.insert(schema.appSettings).values(found);
    }
  });
});
