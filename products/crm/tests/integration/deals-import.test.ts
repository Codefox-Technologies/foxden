import { afterAll, afterEach, expect, it, vi } from "vitest";
import { and, eq, sql as dsql } from "drizzle-orm";
import { db, sql, type DbOrTx } from "@/db/client";
import * as s from "@/db/schema";
import { businessDateString } from "@/common/business-days";
import { newId } from "@/common/ids";
import { features } from "@/config/env";
import { createCustomField } from "@/modules/custom-fields/service";
import { importDealsCsv } from "@/modules/deals/csv";
import { defaultPipeline, listPipelinesWithStages } from "@/modules/pipelines/service";

afterAll(() => sql.end({ timeout: 5 }));
afterEach(() => vi.restoreAllMocks());

const rollback = new Error("rollback fixture");
async function rolledBack(run: (tx: DbOrTx) => Promise<void>) {
  try {
    await db.transaction(async (tx) => {
      await run(tx);
      throw rollback;
    });
  } catch (err) {
    if (err !== rollback) throw err;
  }
}

async function setUp(tx: DbOrTx) {
  const rep = newId("usr");
  await tx.insert(s.users).values({ id: rep, email: `${rep}@example.test`, name: `Rep ${rep}`, role: "member" });
  const fallback = await defaultPipeline(tx);
  const pipeline = (await listPipelinesWithStages(tx)).find((p) => p.id === fallback!.id)!;
  return { rep, pipeline };
}

/**
 * FNC-527: opportunities from a CSV, open and closed. Rolled back, since the
 * pipelines and people are the seed's.
 */
it("imports open, won and lost opportunities, refuses what it cannot place, and skips a second run", async () => {
  // An instance without Pulse: a win needs only its owner (wonRefusal).
  vi.spyOn(features, "pulseHandoff").mockReturnValue(false);
  await rolledBack(async (tx) => {
    const { rep, pipeline } = await setUp(tx);
    const open = pipeline.stages.find((st) => !st.isWon && !st.isLost)!;
    const won = pipeline.stages.find((st) => st.isWon)!;
    const lost = pipeline.stages.find((st) => st.isLost)!;
    const tier = await createCustomField(tx, rep, { entity: "deal", label: `Tier ${rep}`, type: "select", options: [{ label: "Gold" }, { label: "Silver" }] });
    const mail = (who: string) => `${who}-${rep}@example.test`;
    const csv = [
      `Title,Stage,Owner,Value,Currency,Close date,Closed on,Opened on,Lost reason,Contact,Contact email,Company,Tier ${rep}`,
      `Rebuild ${rep},,${rep}@example.test,12500.50,,2027-01-31,,,,Ada Lovelace,${mail("ada")},Analytical ${rep},Gold`,
      `Retainer ${rep},${won.name.toUpperCase()},Rep ${rep},4800,,,2026-03-28,2026-01-19,,Grace Hopper,${mail("grace")},Hopper ${rep},`,
      `Pilot ${rep},${lost.slug},,900,,2026-02-01,,,Budget,Alan Turing,${mail("alan")},,Silver`,
      `Unknown stage ${rep},Signed,,,,,,,,Ada Lovelace,${mail("ada")},,`,
      `Unknown owner ${rep},,Nobody Here,,,,,,,Ada Lovelace,${mail("ada")},,`,
      `Off list ${rep},,,,,,,,,Ada Lovelace,${mail("ada")},,Bronze`,
      `No owner win ${rep},${won.name},,,,,2026-01-10,,,Ada Lovelace,${mail("ada")},,`,
    ].join("\n");

    const first = await importDealsCsv(tx, csv, rep);
    expect(first.created).toBe(3);
    expect(first.duplicates).toEqual([]);
    expect(first.refused.map((r) => r.row)).toEqual([4, 5, 6, 7]);
    expect(first.refused[0]!.reason).toContain(`has no stage called “Signed”`);
    expect(first.refused[1]!.reason).toContain("Nobody on the team is called “Nobody Here”");
    expect(first.refused[2]!.reason).toContain("Bronze");
    expect(first.refused[3]!.reason).toMatch(/^Assign an owner before marking the opportunity won/);

    const made = await tx.select().from(s.deals).where(dsql`${s.deals.title} like ${`%${rep}`}`);
    const byTitle = new Map(made.map((d) => [d.title, d]));
    const rebuild = byTitle.get(`Rebuild ${rep}`)!;
    expect([rebuild.stageId, rebuild.status, rebuild.valueCentimes, rebuild.ownerId, rebuild.expectedClose]).toEqual([open.id, "open", 1250050n, rep, "2027-01-31"]);
    expect(rebuild.customFields).toMatchObject({ [tier.key]: tier.options[0]!.value });
    const [company] = await tx.select().from(s.companies).where(eq(s.companies.id, rebuild.companyId!));
    expect(company?.name).toBe(`Analytical ${rep}`);

    // History keeps its dates, and nothing reacts to a deal that closed months ago.
    const retainer = byTitle.get(`Retainer ${rep}`)!;
    expect([retainer.stageId, retainer.status, retainer.ownerId]).toEqual([won.id, "won", rep]);
    expect(retainer.wonAt?.toISOString().slice(0, 10)).toBe("2026-03-28");
    const pilot = byTitle.get(`Pilot ${rep}`)!;
    expect([pilot.status, pilot.lostAt?.toISOString().slice(0, 10), pilot.lostReason]).toEqual(["lost", "2026-02-01", expect.any(String)]);
    // It opened when the file says, else the day it closed, so it never counts as opened or won today.
    expect(businessDateString(retainer.createdAt)).toBe("2026-01-19");
    expect(pilot.createdAt.getTime()).toBe(pilot.lostAt!.getTime());
    // No rule, prediction or handoff: nothing in the queue names either history deal.
    const reacted = await tx
      .select({ kind: s.jobOutbox.kind })
      .from(s.jobOutbox)
      .where(dsql`${s.jobOutbox.payload}->>'dealId' in (${retainer.id}, ${pilot.id})`);
    expect(reacted).toEqual([]);
    const [move] = await tx.select().from(s.activities).where(and(eq(s.activities.dealId, retainer.id), eq(s.activities.kind, "stage_changed")));
    expect(move?.occurredAt.toISOString().slice(0, 10)).toBe("2026-03-28");

    // The person is found, not made twice, however many rows name her.
    expect(await tx.select().from(s.contacts).where(eq(s.contacts.normalizedEmail, mail("ada")))).toHaveLength(1);

    // The same file again: the three it made are already here.
    const again = await importDealsCsv(tx, csv, rep);
    expect([again.created, again.duplicates.map((d) => d.row)]).toEqual([0, [1, 2, 3]]);
  });
});

it("records a past win on an instance with Pulse, telling delivery nothing, and still refuses one with no owner", async () => {
  vi.spyOn(features, "pulseHandoff").mockReturnValue(true);
  await rolledBack(async (tx) => {
    const { rep, pipeline } = await setUp(tx);
    const won = pipeline.stages.find((st) => st.isWon)!;
    const email = (who: string) => `${who}-${rep}@example.test`;
    const csv = [
      "Title,Stage,Owner,Closed on,Contact,Contact email,Company",
      `Win ${rep},${won.name},${rep}@example.test,2026-03-28,Ada,${email("ada")},Acme ${rep}`,
      `Ownerless ${rep},${won.name},,2026-03-28,Grace,${email("grace")},Hopper ${rep}`,
    ].join("\n");
    const tally = await importDealsCsv(tx, csv, rep);
    expect(tally.created).toBe(1);
    expect(tally.refused.map((r) => [r.row, r.reason])).toEqual([[2, expect.stringMatching(/^Assign an owner before marking the opportunity won/)]]);

    const [deal] = await tx.select().from(s.deals).where(eq(s.deals.title, `Win ${rep}`));
    expect([deal?.status, deal?.wonAt?.toISOString().slice(0, 10), deal?.pulseDiscoveryChannelId]).toEqual(["won", "2026-03-28", null]);
    // Neither the qualified handoff (made in the handoff stage) nor the won one: Pulse hears nothing.
    expect(await tx.select({ kind: s.jobOutbox.kind }).from(s.jobOutbox).where(dsql`${s.jobOutbox.payload}->>'dealId' = ${deal!.id}`)).toEqual([]);
    // The refused row's savepoint took its contact with it.
    expect(await tx.select().from(s.contacts).where(eq(s.contacts.normalizedEmail, email("grace")))).toEqual([]);
  });
});

it("takes a mapping by heading, and refuses one that names nothing", async () => {
  vi.spyOn(features, "pulseHandoff").mockReturnValue(false);
  await rolledBack(async (tx) => {
    const { rep } = await setUp(tx);
    const csv = `Deal,Who,Mail\nMapped ${rep},Ada Lovelace,map-${rep}@example.test\n`;
    const tally = await importDealsCsv(tx, csv, rep, { mapping: { deal: "title", Who: "fullName", MAIL: "email" } });
    expect(tally.created).toBe(1);
    await expect(importDealsCsv(tx, csv, rep, { mapping: { Nope: "title" } })).rejects.toThrow(/is not a heading in this file/);
    await expect(importDealsCsv(tx, csv, rep, { mapping: { Deal: "headline" } })).rejects.toThrow(/is not something this import fills/);
  });
});
