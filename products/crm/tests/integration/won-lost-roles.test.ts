import { afterAll, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { db, sql } from "@/db/client";
import type { DbOrTx } from "@/db/client";
import * as s from "@/db/schema";
import { newId } from "@/common/ids";
import { addStage, closingStageName, createPipeline, updateStage } from "@/modules/pipelines/service";
import { moveDealStage } from "@/modules/deals/service";
import { forecastByMonth, revenueKpis } from "@/modules/reporting/service";
import { setSetting } from "@/modules/settings/registry";
import { listMilestones } from "@/modules/milestones/service";

afterAll(() => sql.end({ timeout: 5 }));

/**
 * More than one won or lost stage (DEAL-15): any stage can count as won
 * or lost, and every number reads the role, never one stage id. Each case runs
 * in a transaction that is rolled back.
 */
const rollback = new Error("rollback fixture");
async function inTx(body: (tx: DbOrTx) => Promise<void>) {
  try {
    await db.transaction(async (tx) => {
      await body(tx);
      throw rollback;
    });
  } catch (err) {
    if (err !== rollback) throw err;
  }
}

async function fixture(tx: DbOrTx) {
  const admin = newId("usr");
  const brand = newId("br");
  await tx.insert(s.users).values({ id: admin, email: `${admin}@won-lost.test`, name: "Won lost admin", role: "admin" });
  await tx.insert(s.brands).values({ id: brand, name: "Won lost", slug: brand });
  const pipeline = await createPipeline(tx, { name: `Won lost ${brand}`, brandId: brand }, admin);
  const stages = async () =>
    tx.select().from(s.pipelineStages).where(eq(s.pipelineStages.pipelineId, pipeline.id)).orderBy(asc(s.pipelineStages.position));
  const order = async () => (await stages()).map((st) => `${st.slug}${st.isWon ? ":won" : st.isLost ? ":lost" : ""}`);
  return { admin, brand, pipeline, stages, order };
}

it("adds a second won stage after the won ones and a second lost one last, each with its weight", async () => {
  await inTx(async (tx) => {
    const { pipeline, stages, order } = await fixture(tx);
    await addStage(tx, pipeline.id, { name: "Order placed", slug: "order-placed", isWon: true, isLost: false });
    await addStage(tx, pipeline.id, { name: "No budget", slug: "no-budget", isWon: false, isLost: true });
    await addStage(tx, pipeline.id, { name: "Visit", slug: "visit", isWon: false, isLost: false });
    expect(await order()).toEqual(["qualification", "proposal", "negotiation", "visit", "won:won", "order-placed:won", "lost:lost", "no-budget:lost"]);
    const by = new Map((await stages()).map((st) => [st.slug, st]));
    expect([by.get("order-placed")!.probability, by.get("no-budget")!.probability, by.get("visit")!.probability]).toEqual([100, 0, null]);
  });
});

it("makes an unused stage count as won and back, in place, and keeps one of each", async () => {
  await inTx(async (tx) => {
    const { admin, pipeline, stages, order } = await fixture(tx);
    const visit = await addStage(tx, pipeline.id, { name: "Visit", slug: "visit", isWon: false, isLost: false });
    await updateStage(tx, visit, { color: "orange", rottingDays: 14, role: "proposal" }, admin);
    await updateStage(tx, visit, { role: "won" }, admin);
    expect(await order()).toEqual(["qualification", "proposal", "negotiation", "won:won", "visit:won", "lost:lost"]);
    const won = (await stages()).find((st) => st.slug === "visit")!;
    // A closing stage takes its weight by definition, no role and no days; its colour stays.
    expect([won.probability, won.role, won.rottingDays, won.color]).toEqual([100, null, null, "orange"]);
    await updateStage(tx, visit, { role: "qualified" }, admin);
    expect(await order()).toEqual(["qualification", "proposal", "negotiation", "visit", "won:won", "lost:lost"]);
    expect((await stages()).find((st) => st.slug === "visit")!.role).toBe("qualified");
    // The only lost stage stays lost, and the only won one stays won.
    const lost = (await stages()).find((st) => st.isLost)!;
    await expect(updateStage(tx, lost.id, { role: null }, admin)).rejects.toThrow("only lost stage");
    const wonStage = (await stages()).find((st) => st.isWon)!;
    await expect(updateStage(tx, wonStage.id, { role: "lost" }, admin)).rejects.toThrow("only won stage");
  });
});

it("never changes what a used stage counts as", async () => {
  await inTx(async (tx) => {
    const { admin, pipeline, stages } = await fixture(tx);
    const contact = newId("cnt");
    await tx.insert(s.contacts).values({ id: contact, firstName: "Used", source: "outbound" });
    const first = (await stages())[0]!;
    await tx.insert(s.deals).values({ id: newId("dl"), title: "Used", pipelineId: pipeline.id, stageId: first.id, contactId: contact, ownerId: admin });
    await expect(updateStage(tx, first.id, { role: "won" }, admin)).rejects.toThrow("has been used");
  });
});

it("counts every won stage in revenue, the win rate and the forecast, and every lost one in the win rate", async () => {
  await inTx(async (tx) => {
    const { admin, pipeline, stages } = await fixture(tx);
    const orderPlaced = await addStage(tx, pipeline.id, { name: "Order placed", slug: "order-placed", isWon: true, isLost: false });
    const all = await stages();
    const open = all[0]!;
    const won = all.find((st) => st.slug === "won")!;
    const lost = all.find((st) => st.isLost)!;
    const contact = newId("cnt");
    const company = newId("co");
    await tx.insert(s.companies).values({ id: company, name: "Closer Ltd" });
    await tx.insert(s.contacts).values({ id: contact, firstName: "Closer", companyId: company, source: "outbound" });
    // The suite runs with Pulse on, so a win needs its qualification and start date.
    const deal = async (value: string, to: string) => {
      const id = newId("dl");
      await tx.insert(s.deals).values({
        id, title: `Deal ${value}`, pipelineId: pipeline.id, stageId: open.id, contactId: contact,
        ownerId: admin, valueCentimes: BigInt(value), currency: "USD", companyId: company,
        pulseFennecCompanyId: company, pulseDiscoveryChannelId: `chn_${newId("x")}`, agreedStartAt: new Date(),
      });
      const moved = await moveDealStage(tx, { dealId: id, toStageId: to, actorUserId: admin });
      expect(moved).toEqual({ ok: true });
      return (await listMilestones(tx, { dealId: id })).map((r) => r.step);
    };
    // Either won stage logs the won milestone, as the lost one logs the loss.
    expect(await deal("100000", won.id)).toContain("won");
    expect(await deal("250000", orderPlaced)).toContain("won");
    expect(await deal("40000", lost.id)).toContain("lost");
    const now = new Date();
    const window = { from: new Date(now.getTime() - 86_400_000), to: new Date(now.getTime() + 86_400_000) };
    const kpis = await revenueKpis(tx, window, { pipeline: pipeline.slug });
    expect(kpis.wonCount).toBe(2);
    expect(kpis.lostCount).toBe(1);
    expect(kpis.closedRevenue).toEqual([{ currency: "USD", valueCentimes: "350000" }]);
    expect(kpis.winRatePct).toBe(66.7);
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const forecast = await forecastByMonth(tx, { from: new Date(month.getTime() - 31 * 86_400_000), to: new Date(month.getTime() + 62 * 86_400_000) }, { pipeline: pipeline.slug });
    const closed = forecast.filter((m) => m.currency === "USD").reduce((sum, m) => sum + BigInt(m.closedWonCentimes), 0n);
    expect(closed).toBe(350000n);
    // Two won stages: neither name labels the funnel step that counts both; the one lost stage still names its own.
    await setSetting(tx, "default_pipeline", pipeline.slug, admin);
    expect([await closingStageName(tx, "won"), await closingStageName(tx, "lost")]).toEqual([null, "Lost"]);
  });
});
