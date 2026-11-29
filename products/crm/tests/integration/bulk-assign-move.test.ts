import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

/**
 * The bulk bar (Phase 2 smoke test): a manager selects rows and
 * assigns or moves them in one action. Each record goes through the single
 * action's own service in its own savepoint, so a mixed set moves the ones it
 * can, leaves the rest exactly as they were, and says why.
 */
describe("bulk assign and move on a mixed selection", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let bulk: typeof import("@/modules/bulk/service");
  let leadService: typeof import("@/modules/leads/service");

  const managerId = newId("usr");
  const repId = newId("usr");
  const brandId = newId("br");
  const pipelineId = newId("pip");
  const otherPipelineId = newId("pip");
  const stage: Record<string, string> = {};

  async function lead(): Promise<string> {
    const tag = newId("t");
    const { leadId } = await db.transaction((tx) =>
      leadService.createInboundLead(tx, {
        firstName: "Lee",
        lastName: tag,
        email: `lee-${tag}@example.test`,
        companyName: `Meridian Events ${tag}`,
        brandId,
        source: "manual",
        createSlaTask: false,
      }),
    );
    return leadId;
  }

  async function deal(stageKey: string, ownerId: string | null, pipeline = pipelineId): Promise<string> {
    const companyId = newId("cmp");
    await db.insert(schema.companies).values({ id: companyId, name: `Meridian Events ${companyId}` });
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Jane", source: "outbound" });
    const id = newId("dl");
    const won = stageKey === "won";
    await db.insert(schema.deals).values({
      id,
      pipelineId: pipeline,
      stageId: stage[stageKey]!,
      contactId,
      companyId,
      ownerId,
      title: "Meridian Events",
      status: won ? "won" : "open",
      wonAt: won ? new Date() : null,
    });
    return id;
  }

  const stageChanges = async (dealIds: string[]) =>
    db
      .select({ id: schema.auditEvents.entityId })
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.action, "deal.stage_changed"), inArray(schema.auditEvents.entityId, dealIds)));

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    bulk = await import("@/modules/bulk/service");
    leadService = await import("@/modules/leads/service");

    await db.insert(schema.users).values([
      { id: managerId, email: `${managerId}@example.test`, name: "Sales Manager", role: "member" },
      { id: repId, email: `${repId}@example.test`, name: "Sales Rep", role: "member" },
    ]);
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Bulk Bar" });
    await db.insert(schema.pipelines).values([
      { id: pipelineId, brandId, slug: pipelineId, name: "Sales" },
      { id: otherPipelineId, brandId, slug: otherPipelineId, name: "Renewals" },
    ]);
    for (const [key, name, position, flags] of [
      ["qualified", "Qualified", 0, {}],
      ["proposal", "Proposal", 1, {}],
      ["won", "Closed Won", 2, { isWon: true }],
    ] as const) {
      stage[key] = newId("stg");
      await db.insert(schema.pipelineStages).values({ id: stage[key]!, pipelineId, name, slug: key, position, ...flags });
    }
    stage.renewal = newId("stg");
    await db.insert(schema.pipelineStages).values({ id: stage.renewal, pipelineId: otherPipelineId, name: "Up for renewal", slug: "renewal", position: 0 });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("moves the working leads, leaves a disqualified one where it was, and assigns all three", async () => {
    const [a, b, dropped] = [await lead(), await lead(), await lead()];
    await db.transaction((tx) => leadService.disqualifyLead(tx, { leadId: dropped, actorUserId: managerId }));

    const moved = await db.transaction((tx) =>
      bulk.bulkMoveLeads(tx, { leadIds: [a, b, dropped], to: STAGE_KEY.reached, actorUserId: managerId }),
    );
    expect(moved).toMatchObject({ done: 2, refused: 1 });
    expect(moved.reasons).toEqual([expect.stringMatching(/can't change stage/)]);
    const statuses = await db.select({ id: schema.leads.id, status: schema.leads.status }).from(schema.leads).where(inArray(schema.leads.id, [a, b, dropped]));
    expect(Object.fromEntries(statuses.map((r) => [r.id, r.status]))).toEqual({
      [a]: STAGE_KEY.reached,
      [b]: STAGE_KEY.reached,
      [dropped]: STAGE_KEY.disqualified,
    });

    const assigned = await db.transaction((tx) => bulk.bulkAssignLeads(tx, { leadIds: [a, b, dropped], ownerId: repId, actorUserId: managerId }));
    expect(assigned).toEqual({ done: 3, refused: 0, reasons: [] });
    const audits = await db
      .select({ id: schema.auditEvents.entityId })
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.action, "lead.assigned"), inArray(schema.auditEvents.entityId, [a, b, dropped])));
    expect(audits).toHaveLength(3);
  });

  it("moves the opportunities it can through the state machine and records each move", async () => {
    const open = await deal("qualified", repId);
    const already = await deal("proposal", repId);
    const moved = await db.transaction((tx) => bulk.bulkMoveDeals(tx, { dealIds: [open, already], toStageId: stage.proposal!, actorUserId: managerId }));
    expect(moved).toEqual({ done: 1, refused: 1, reasons: ["Deal is already in this stage"] });
    expect((await stageChanges([open, already])).map((r) => r.id)).toEqual([open]);
  });

  it("refuses a selection with an opportunity of another pipeline whole", async () => {
    const here = await deal("qualified", repId);
    const elsewhere = await deal("renewal", repId, otherPipelineId);
    await expect(
      db.transaction((tx) => bulk.bulkMoveDeals(tx, { dealIds: [here, elsewhere], toStageId: stage.proposal!, actorUserId: managerId })),
    ).rejects.toThrow(/in another pipeline than “Proposal”, so nothing moved/);
    expect(await stageChanges([here, elsewhere])).toEqual([]);
  });

  it("assigns the open opportunity and keeps the won one's owner, which a win needs", async () => {
    const open = await deal("qualified", repId);
    const won = await deal("won", repId);
    const result = await db.transaction((tx) => bulk.bulkAssignDeals(tx, { dealIds: [open, won], ownerId: null, actorUserId: managerId }));
    expect(result).toMatchObject({ done: 1, refused: 1 });
    expect(result.reasons).toEqual([expect.stringMatching(/owner is required/)]);
    const owners = await db.select({ id: schema.deals.id, ownerId: schema.deals.ownerId }).from(schema.deals).where(inArray(schema.deals.id, [open, won]));
    expect(Object.fromEntries(owners.map((r) => [r.id, r.ownerId]))).toEqual({ [open]: null, [won]: repId });
  });
});
