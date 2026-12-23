import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/** Only a figure a person read is taken, and a refused win changes nothing. */
describe("what a win asks", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let s: typeof import("@/db/schema");
  let proposals: typeof import("@/modules/deals/proposals");
  let bulk: typeof import("@/modules/bulk/service");
  let quotes: typeof import("@/modules/proposals/quotes");
  const ids = { ruth: newId("usr"), brand: newId("brd"), pipeline: newId("pip"), open: newId("stg"), won: newId("stg"), company: newId("cmp"), contact: newId("cnt") };

  const quoted = async (set: Partial<typeof s.deals.$inferInsert> = {}) => {
    const id = newId("dl");
    await db.insert(s.deals).values({ id, title: `Racking ${id.slice(-4)}`, pipelineId: ids.pipeline, stageId: ids.open, contactId: ids.contact, companyId: ids.company, ownerId: ids.ruth, valueCentimes: 1_000_000n, currency: "USD", status: "open", agreedStartAt: new Date("2031-05-01T09:00:00Z"), pulseDiscoveryChannelId: "C1", pulseFennecCompanyId: ids.company, ...set });
    const { quoteId } = await db.transaction((tx) => quotes.createQuote(tx, { dealId: id, taxPct: "0" }, ids.ruth));
    await db.transaction((tx) => quotes.addQuoteLine(tx, { quoteId, description: "Racking", quantity: "1", unitPrice: "12000" }, ids.ruth));
    await db.update(s.proposals).set({ status: "sent" }).where(eq(s.proposals.id, quoteId));
    return id;
  };
  const signed = async (dealId: string) => {
    const id = await db.transaction((tx) => proposals.proposeStage(tx, { dealId, toStageSlug: "won", ruleId: null, evidence: {} as never }));
    return id!;
  };
  const now = async (id: string) => {
    const [d] = await db.select({ status: s.deals.status, value: s.deals.valueCentimes, renewsOn: s.deals.renewsOn }).from(s.deals).where(eq(s.deals.id, id));
    return d;
  };
  const confirm = (proposalId: string, answers: { quoteValue?: string; renewsOn?: string }) =>
    db.transaction((tx) => proposals.resolveProposal(tx, { proposalId, decision: "confirm", actorUserId: ids.ruth, ...answers }));

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    s = await import("@/db/schema");
    proposals = await import("@/modules/deals/proposals");
    bulk = await import("@/modules/bulk/service");
    quotes = await import("@/modules/proposals/quotes");
    const slug = ids.pipeline.toLowerCase();
    await db.insert(s.users).values({ id: ids.ruth, email: `ruth-${slug}@larkmoor.test`, name: "Ruth" });
    await db.insert(s.brands).values({ id: ids.brand, name: "Larkmoor", slug: `b-${slug}` });
    await db.insert(s.pipelines).values({ id: ids.pipeline, brandId: ids.brand, name: "Sales", slug: `p-${slug}` });
    await db.insert(s.pipelineStages).values([
      { id: ids.open, pipelineId: ids.pipeline, name: "Open", slug: "open", position: 0 },
      { id: ids.won, pipelineId: ids.pipeline, name: "Won", slug: "won", position: 1, isWon: true },
    ]);
    await db.insert(s.companies).values({ id: ids.company, name: "Santini Tiles" });
    await db.insert(s.contacts).values({ id: ids.contact, companyId: ids.company, firstName: "Ivo", lastName: "Santini" });
  });
  afterAll(() => sql.end());

  it("takes the answers with a signed agreement, and refuses one nobody gave", async () => {
    const deal = await quoted();
    const proposal = await signed(deal);
    for (const quoteValue of ["", "1 USD"]) expect(await confirm(proposal, { quoteValue, renewsOn: "2032-01-31" })).toMatchObject({ ok: false, error: expect.stringContaining("choose which value") });
    expect(await now(deal)).toEqual({ status: "open", value: 1_000_000n, renewsOn: null });
    expect(await confirm(proposal, { quoteValue: "1200000 USD", renewsOn: "2032-01-31" })).toMatchObject({ ok: true, won: true });
    expect(await now(deal)).toEqual({ status: "won", value: 1_200_000n, renewsOn: "2032-01-31" });
  });

  it("keeps the opportunity's value when that is the answer, and when an agent is not asked", async () => {
    const [kept, agent] = [await quoted(), await quoted()];
    expect(await confirm(await signed(kept), { quoteValue: "keep" })).toMatchObject({ ok: true });
    expect(await confirm(await signed(agent), {})).toMatchObject({ ok: true });
    expect([await now(kept), await now(agent)]).toEqual(Array(2).fill({ status: "won", value: 1_000_000n, renewsOn: null }));
  });

  it("changes nothing when the win is refused", async () => {
    const deal = await quoted({ ownerId: null });
    const result = await confirm(await signed(deal), { quoteValue: "1200000 USD", renewsOn: "2032-01-31" });
    expect(result.ok).toBe(false);
    expect(await now(deal)).toEqual({ status: "open", value: 1_000_000n, renewsOn: null });
  });

  it("asks once for many, and takes the quotes' figures only when told to", async () => {
    const [a, b, same, unowned] = [await quoted(), await quoted(), await quoted({ valueCentimes: 1_200_000n }), await quoted({ ownerId: null })];
    const asked = await bulk.bulkWinQuestion(db, { dealIds: [a, b, same], toStageId: ids.won });
    expect(asked).toHaveLength(2);
    expect(await bulk.bulkWinQuestion(db, { dealIds: [a, b], toStageId: ids.open })).toEqual([]);
    // Nothing is asked about one that cannot be won: it is closed already.
    expect(await bulk.bulkWinQuestion(db, { dealIds: [await quoted({ status: "lost" })], toStageId: ids.won })).toEqual([]);
    const move = (dealIds: string[], quoteValues?: Record<string, string>) => db.transaction((tx) => bulk.bulkMoveDeals(tx, { dealIds, toStageId: ids.won, quoteValues, actorUserId: ids.ruth }));
    const read = Object.fromEntries([a, unowned].map((id) => [id, "1200000 USD"]));
    // A figure they did not read is not taken, whether the quote changed or is new since.
    for (const quoteValues of [{}, { [a]: "1100000 USD" }]) expect(await move([a], quoteValues)).toMatchObject({ done: 0, refused: 1, reasons: [expect.stringContaining("changed while you chose")] });
    expect(await move([a, same, unowned], read)).toMatchObject({ done: 2, refused: 1 });
    expect(await move([b])).toMatchObject({ done: 1 });
    expect([await now(a), await now(b), await now(unowned)].map((d) => d!.value)).toEqual([1_200_000n, 1_000_000n, 1_000_000n]);
  });
});
