import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

// Self-contained: own pipeline (unique slug) + own deals in a far-past close
// window (2025-01), so pipelineByStage/revenueKpis assertions don't collide with
// seed data. Verifies the weighted-pipeline SQL and the win-rate / avg math.
describe("pipeline & revenue reporting", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  const pipelineSlug = `report-test-${Date.now()}`;
  const pipelineId = newId("pip");

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    const brandId = newId("br");
    const userId = newId("usr");
    const contactId = newId("cnt");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Report Brand" });
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@test.local`,
      name: "Report Owner",
      role: "admin",
    });
    await db.insert(schema.pipelines).values({
      id: pipelineId,
      brandId,
      slug: pipelineSlug,
      name: "Report Pipeline",
    });
    const qualified = newId("stg");
    const proposal = newId("stg");
    const won = newId("stg");
    const lost = newId("stg");
    await db.insert(schema.pipelineStages).values([
      { id: qualified, pipelineId, name: "Qualified", slug: "q", position: 0, probability: 30 },
      { id: proposal, pipelineId, name: "Proposal", slug: "p", position: 1, probability: 60 },
      { id: won, pipelineId, name: "Won", slug: "w", position: 2, isWon: true, probability: 100 },
      { id: lost, pipelineId, name: "Lost", slug: "l", position: 3, isLost: true, probability: 0 },
    ]);
    await db.insert(schema.contacts).values({
      id: contactId,
      firstName: "Report",
      lastName: "Contact",
      source: "manual",
    });
    const deal = (
      stageId: string,
      status: "open" | "won" | "lost",
      valueCentimes: bigint,
      dates: { wonAt?: Date; lostAt?: Date; currency?: string } = {},
    ) => ({ id: newId("deal"), pipelineId, contactId, stageId, title: "Report deal", status, valueCentimes, ...dates });
    // One AED deal on each side of the ledger: USD and AED are ~3.67x apart, so
    // any query that adds them lands on a number neither currency ever had.
    await db.insert(schema.deals).values([
      deal(qualified, "open", 1_000_000n),
      deal(proposal, "open", 2_000_000n),
      deal(proposal, "open", 4_000_000n, { currency: "AED" }),
      deal(won, "won", 5_000_000n, { wonAt: new Date("2025-01-15T00:00:00Z") }),
      deal(won, "won", 3_000_000n, { wonAt: new Date("2025-01-20T00:00:00Z") }),
      deal(won, "won", 7_000_000n, { wonAt: new Date("2025-01-25T00:00:00Z"), currency: "AED" }),
      deal(lost, "lost", 1_000_000n, { lostAt: new Date("2025-01-10T00:00:00Z") }),
    ]);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  // Meridian: pipeline_by_stage given a pipelineId it had no word for
  // answered with the default pipeline. Over MCP a pipeline is named by slug or
  // id, and one that names nothing is refused.
  it("pipeline_by_stage reads a pipeline by slug or id and refuses one that is neither", async () => {
    const { crm } = await import("@/mcp/runtime");
    const bySlug = (await crm.pipelineByStage(pipelineSlug)) as { stages: Array<{ stageName: string }> };
    expect(await crm.pipelineByStage(pipelineId)).toEqual(bySlug);
    await expect(crm.pipelineByStage("pip_nothing")).rejects.toThrow(/No pipeline is "pip_nothing"/);
  });

  it("pipelineByStage: open-only counts, values, and weighted totals", async () => {
    const { pipelineByStage } = await import("@/modules/reporting/service");
    const r = await pipelineByStage(db, pipelineSlug);
    // terminal (won/lost) stages excluded
    expect(r.stages.map((s) => s.stageName)).toEqual(["Qualified", "Proposal"]);
    const q = r.stages[0]!;
    const p = r.stages[1]!;
    expect(q).toMatchObject({ openCount: 1 });
    expect(q.values).toEqual([{ currency: "USD", valueCentimes: "1000000" }]);
    expect(q.weightedValues).toEqual([{ currency: "USD", valueCentimes: "300000" }]);
    // Proposal holds one USD and one AED deal — two entries, largest first.
    expect(p).toMatchObject({ openCount: 2 });
    expect(p.values).toEqual([
      { currency: "AED", valueCentimes: "4000000" },
      { currency: "USD", valueCentimes: "2000000" },
    ]);
    expect(p.weightedValues).toEqual([
      { currency: "AED", valueCentimes: "2400000" },
      { currency: "USD", valueCentimes: "1200000" },
    ]);
    // §4 Total Open Pipeline / §5 Standard Weighted Pipeline — per currency, and
    // never 7000000 / 3900000, which is what adding the two would give.
    expect(r.totalOpen).toEqual([
      { currency: "AED", valueCentimes: "4000000" },
      { currency: "USD", valueCentimes: "3000000" },
    ]);
    expect(r.totalWeighted).toEqual([
      { currency: "AED", valueCentimes: "2400000" },
      { currency: "USD", valueCentimes: "1500000" },
    ]);
  });

  it("revenueKpis: closed revenue, win rate, avg deal size over a window", async () => {
    const { revenueKpis } = await import("@/modules/reporting/service");
    const r = await revenueKpis(db, {
      from: new Date("2025-01-01T00:00:00Z"),
      to: new Date("2025-02-01T00:00:00Z"),
    });
    // 5M + 3M in USD, 7M in AED — never 15M.
    expect(r.closedRevenue).toEqual([
      { currency: "USD", valueCentimes: "8000000" },
      { currency: "AED", valueCentimes: "7000000" },
    ]);
    expect(r.wonCount).toBe(3);
    expect(r.lostCount).toBe(1);
    expect(r.winRatePct).toBe(75); // 3 / 4 — a count ratio, so it spans currencies
    // Each currency divided by its OWN won count: 8M/2 and 7M/1.
    expect(r.avgDealSize).toEqual([
      { currency: "USD", valueCentimes: "4000000" },
      { currency: "AED", valueCentimes: "7000000" },
    ]);
  });

  // REP-03: a dashboard's pipeline filter narrows the revenue tiles, the forecast and the riskiest deals.
  it("counts one pipeline's deals when a pipeline is named, and none of another's", async () => {
    const { forecastByMonth, revenueKpis, riskiestDeals } = await import("@/modules/reporting/service");
    const window = { from: new Date("2025-01-01T00:00:00Z"), to: new Date("2025-02-01T00:00:00Z") };
    const mine = await revenueKpis(db, window, { pipeline: pipelineSlug });
    expect(mine.wonCount).toBe(3);
    expect(mine.closedRevenue).toEqual([
      { currency: "USD", valueCentimes: "8000000" },
      { currency: "AED", valueCentimes: "7000000" },
    ]);
    const other = await revenueKpis(db, window, { pipeline: `${pipelineSlug}-not-it` });
    expect([other.wonCount, other.lostCount, other.closedRevenue]).toEqual([0, 0, []]);
    const months = await forecastByMonth(db, window, { pipeline: `${pipelineSlug}-not-it` });
    expect(months.every((m) => m.closedWonCentimes === "0" && m.openPipelineCentimes === "0")).toBe(true);
    expect(await riskiestDeals(db, { pipeline: `${pipelineSlug}-not-it` })).toEqual([]);
  });
});
