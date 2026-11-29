import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { newId } from "@/common/ids";

/**
 * Pipeline stages, editable from Settings (Corwin): a stage's own
 * colour and days before stuck, a drag saved as "after that stage", a used
 * stage archived with its deals moved, and pipelines made, copied and archived.
 */
describe("editable pipeline stages", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let svc: typeof import("@/modules/pipelines/service");
  const userId = newId("usr");
  const brandId = newId("br");
  const pipelineId = newId("pip");
  const ids = { call: newId("stg"), visit: newId("stg"), quote: newId("stg"), won: newId("stg"), lost: newId("stg") };
  const contactId = newId("cnt");
  // Pipelines made under another brand than ours, removed at the end.
  const made: string[] = [];

  const order = async () =>
    (
      await db
        .select({ slug: schema.pipelineStages.slug })
        .from(schema.pipelineStages)
        .where(eq(schema.pipelineStages.pipelineId, pipelineId))
        .orderBy(asc(schema.pipelineStages.position))
    ).map((r) => r.slug);

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    svc = await import("@/modules/pipelines/service");
    await db.insert(schema.users).values({ id: userId, email: `${userId}@test.local`, name: "Stage Admin", role: "admin" });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Editable stages" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Editable" });
    await db.insert(schema.pipelineStages).values([
      { id: ids.call, pipelineId, name: "Call", slug: "call", position: 0 },
      { id: ids.visit, pipelineId, name: "Visit", slug: "visit", position: 1 },
      { id: ids.quote, pipelineId, name: "Quote", slug: "quote", position: 2 },
      { id: ids.won, pipelineId, name: "Won", slug: "won", position: 3, isWon: true },
      { id: ids.lost, pipelineId, name: "Lost", slug: "lost", position: 4, isLost: true },
    ]);
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Stage", lastName: "Mover", source: "outbound" });
  });

  afterAll(async () => {
    for (const id of made) await db.delete(schema.pipelines).where(eq(schema.pipelines.id, id));
    await db.delete(schema.pipelines).where(eq(schema.pipelines.brandId, brandId));
    await db.delete(schema.contacts).where(eq(schema.contacts.id, contactId));
    await db.delete(schema.brands).where(eq(schema.brands.id, brandId));
    await db.delete(schema.auditEvents).where(eq(schema.auditEvents.actorUserId, userId));
    await db.delete(schema.users).where(eq(schema.users.id, userId));
    const { sql } = await import("@/db/client");
    await sql.end({ timeout: 5 });
  });

  it("stores a stage's colour and days, audits the change, and puts either back with null", async () => {
    await db.transaction((tx) => svc.updateStage(tx, ids.visit, { color: "orange", rottingDays: 14 }, userId));
    let stage = await svc.getStage(db, ids.visit);
    expect([stage?.color, stage?.rottingDays]).toEqual(["orange", 14]);
    const [audit] = await db
      .select()
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.entityId, ids.visit), eq(schema.auditEvents.action, "stage.updated")));
    expect(audit?.after).toEqual({ color: "orange", rottingDays: 14 });

    // Only what is sent changes.
    await db.transaction((tx) => svc.updateStage(tx, ids.visit, { rottingDays: null }, userId));
    stage = await svc.getStage(db, ids.visit);
    expect([stage?.color, stage?.rottingDays]).toEqual(["orange", null]);
  });

  it("refuses a colour off the palette, days out of range, and days on a closing stage", async () => {
    const refuse = (id: string, patch: { color?: string | null; rottingDays?: number | null }) =>
      db.transaction((tx) => svc.updateStage(tx, id, patch, userId));
    await expect(refuse(ids.call, { color: "#ff0000" })).rejects.toThrow("Pick one of the stage colours.");
    await expect(refuse(ids.call, { rottingDays: 0 })).rejects.toThrow("1 to 365");
    await expect(refuse(ids.won, { rottingDays: 10 })).rejects.toThrow("never stuck");
    // The database holds the same line for anything that skips the service.
    await expect(
      db.update(schema.pipelineStages).set({ color: "magenta" as never }).where(eq(schema.pipelineStages.id, ids.call)),
    ).rejects.toThrow();
  });

  it("moves a stage to just after another, to the top with null, and never past won and lost", async () => {
    const after = (slug: string, to: string | null) =>
      db.transaction((tx) => svc.moveStage(tx, { pipeline: pipelineId, stageSlug: slug, after: to }, userId));
    expect(await after("call", "quote")).toEqual(expect.objectContaining({ slug: "visit" }));
    expect(await order()).toEqual(["visit", "quote", "call", "won", "lost"]);
    // Back to the top: the new first stage is returned, so the screen can say so.
    expect(await after("call", null)).toEqual(expect.objectContaining({ slug: "call" }));
    expect(await order()).toEqual(["call", "visit", "quote", "won", "lost"]);
    // A drop where it already is changes nothing.
    expect(await after("visit", "call")).toBeNull();
    await expect(after("call", "won")).rejects.toThrow("Won and lost stages stay at the end");
    await expect(after("call", "nowhere")).rejects.toThrow('no stage "nowhere"');
    expect(await order()).toEqual(["call", "visit", "quote", "won", "lost"]);
  });

  it("archives a used stage by moving its deals first, recorded as moves that set nothing off", async () => {
    const { createDeal } = await import("@/modules/deals/service");
    const dealIds = await db.transaction(async (tx) => [
      await createDeal(tx, { pipelineId, stageId: ids.visit, contactId, title: "Visit one", currency: "USD" }, { actorUserId: userId }),
      await createDeal(tx, { pipelineId, stageId: ids.visit, contactId, title: "Visit two", currency: "USD" }, { actorUserId: userId }),
    ]);
    const archive = (moveTo?: string) =>
      db.transaction((tx) => svc.archiveStage(tx, { pipeline: pipelineId, stageSlug: "visit", moveTo }, userId));
    await expect(archive()).rejects.toThrow("say which stage they move to");
    await expect(archive("won")).rejects.toThrow("another open stage");
    await expect(db.transaction((tx) => svc.archiveStage(tx, { pipeline: pipelineId, stageSlug: "won" }, userId))).rejects.toThrow(
      "Won and lost stages are fixed",
    );

    const jobsBefore = await db.select({ id: schema.jobOutbox.id }).from(schema.jobOutbox);
    expect(await archive("quote")).toEqual({ moved: 2 });
    for (const id of dealIds) {
      const [deal] = await db.select().from(schema.deals).where(eq(schema.deals.id, id));
      expect(deal?.stageId).toBe(ids.quote);
      // In the deal's history like any move, with the reason.
      const [audit] = await db
        .select()
        .from(schema.auditEvents)
        .where(and(eq(schema.auditEvents.entityId, id), eq(schema.auditEvents.action, "deal.stage_changed")));
      expect(audit?.before).toMatchObject({ stageId: ids.visit });
      expect(audit?.after).toMatchObject({ stageId: ids.quote });
      const [activity] = await db
        .select()
        .from(schema.activities)
        .where(and(eq(schema.activities.dealId, id), eq(schema.activities.kind, "stage_changed")));
      expect(activity?.title).toBe("Visit → Quote");
    }
    // No automation rule hears of it.
    const jobsAfter = await db.select({ id: schema.jobOutbox.id, kind: schema.jobOutbox.kind }).from(schema.jobOutbox);
    const known = new Set(jobsBefore.map((j) => j.id));
    expect(jobsAfter.filter((j) => !known.has(j.id) && j.kind === "automation.evaluate")).toEqual([]);

    // The row stays for history; the choices leave it out, and nothing moves into it.
    const stage = await svc.getStage(db, ids.visit);
    expect(stage?.archivedAt).toBeInstanceOf(Date);
    const listed = (await svc.listPipelinesWithStages(db)).find((p) => p.id === pipelineId)!;
    expect(listed.stages.map((s) => s.slug)).toEqual(["call", "quote", "won", "lost"]);
    expect((await svc.listPipelinesWithStages(db, { archived: true })).find((p) => p.id === pipelineId)!.stages).toHaveLength(5);
    expect(svc.canTransition((await svc.getStage(db, ids.quote))!, stage!)).toEqual({ ok: false, reason: "Visit is archived" });
    await expect(
      db.transaction((tx) => createDeal(tx, { pipelineId, stageId: ids.visit, contactId, title: "Late", currency: "USD" }, { actorUserId: userId })),
    ).rejects.toThrow("Visit is archived");
    // The order closes the gap, and a drag cannot land on it.
    await expect(
      db.transaction((tx) => svc.moveStage(tx, { pipeline: pipelineId, stageSlug: "call", after: "visit" }, userId)),
    ).rejects.toThrow('no stage "visit"');
  });

  it("makes a pipeline under the brand named, else the default pipeline's, and refuses a brand that is not there", async () => {
    const made1 = await db.transaction((tx) => svc.createPipeline(tx, { name: "Renewals", brandId }, userId));
    expect(made1.brandId).toBe(brandId);
    const stages = (await svc.listPipelinesWithStages(db)).find((p) => p.id === made1.id)!.stages;
    // Weighted as a fresh install's pipeline (scripts/bootstrap.mjs); the smoke test found 10/40/70.
    expect(stages.map((s) => [s.slug, s.isWon, s.isLost, s.probability])).toEqual([
      ["qualification", false, false, 30],
      ["proposal", false, false, 60],
      ["negotiation", false, false, 80],
      ["won", true, false, 100],
      ["lost", false, true, 0],
    ]);
    // The same name again gets its own slug: slugs are unique across every pipeline.
    const made2 = await db.transaction((tx) => svc.createPipeline(tx, { name: "Renewals", brandId }, userId));
    expect(made2.slug).not.toBe(made1.slug);
    const fallback = await db.transaction((tx) => svc.createPipeline(tx, { name: "Elsewhere" }, userId));
    made.push(fallback.id);
    expect(fallback.brandId).toBe((await svc.defaultPipeline(db))!.brandId);
    await expect(db.transaction((tx) => svc.createPipeline(tx, { name: "Ghost", brandId: "br_nobody" }, userId))).rejects.toThrow(
      "That brand no longer exists",
    );
    await expect(db.transaction((tx) => svc.createPipeline(tx, { name: "   ", brandId }, userId))).rejects.toThrow("Give the pipeline a name.");
  });

  it("copies a pipeline's active stages, colours and days included, into a pipeline of the same brand", async () => {
    const copy = await db.transaction((tx) => svc.duplicatePipeline(tx, { pipelineId, name: "Editable (copy)" }, userId));
    expect(copy.brandId).toBe(brandId);
    const stages = await db
      .select()
      .from(schema.pipelineStages)
      .where(eq(schema.pipelineStages.pipelineId, copy.id))
      .orderBy(asc(schema.pipelineStages.position));
    // Visit was archived above, so it stays behind.
    expect(stages.map((s) => s.slug)).toEqual(["call", "quote", "won", "lost"]);
    const [deals] = await db.select({ id: schema.deals.id }).from(schema.deals).where(eq(schema.deals.pipelineId, copy.id));
    expect(deals).toBeUndefined();
  });

  it("archives a pipeline with no open deal, and refuses one with open deals or the default", async () => {
    await expect(db.transaction((tx) => svc.archivePipeline(tx, pipelineId, userId))).rejects.toThrow("2 open opportunities");
    const seeded = (await svc.defaultPipeline(db))!;
    await expect(db.transaction((tx) => svc.archivePipeline(tx, seeded.id, userId))).rejects.toThrow("is the default pipeline");

    const spare = await db.transaction((tx) => svc.createPipeline(tx, { name: "Spare", brandId }, userId));
    await db.transaction((tx) => svc.archivePipeline(tx, spare.id, userId));
    expect((await svc.listPipelinesWithStages(db)).some((p) => p.id === spare.id)).toBe(false);
    expect((await svc.listPipelinesWithStages(db, { archived: true })).some((p) => p.id === spare.id)).toBe(true);
    // Nothing new lands in it.
    const { createDeal } = await import("@/modules/deals/service");
    await expect(
      db.transaction((tx) => createDeal(tx, { pipelineId: spare.id, contactId, title: "Late", currency: "USD" }, { actorUserId: userId })),
    ).rejects.toThrow("Spare is archived");
  });
});
