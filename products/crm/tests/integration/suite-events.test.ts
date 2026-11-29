import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";
import { validateSuiteEvent, type SuiteEvent } from "@codefox/shared/contracts/suite-events";

/**
 * The producer half of the suite event feed. An event is written in the same
 * transaction as the change it describes: a rolled-back change leaves none, a
 * move that changes nothing emits nothing, and a box with no Admin connection
 * writes nothing at all. Events carry ids and enum-like facts, never free text.
 */
describe("suite event outbox", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let events: typeof import("@/modules/suite-events/service");
  let leadService: typeof import("@/modules/leads/service");
  let dealService: typeof import("@/modules/deals/service");
  let envModule: typeof import("@/config/env");

  const brandId = newId("br");
  const pipelineId = newId("pip");
  const stage: Record<string, string> = {};

  async function mine(type: string, subjectKey: string, subjectId: string): Promise<{ id: string; event: SuiteEvent }[]> {
    const rows = await events.readPendingSuiteEvents(db, 1000);
    return rows.filter((r) => r.event.type === type && r.event.subject[subjectKey] === subjectId);
  }

  async function newLead(source: "website" | "manual" = "manual"): Promise<string> {
    const tag = newId("t");
    const { leadId } = await db.transaction((tx) =>
      leadService.createInboundLead(tx, {
        firstName: "Ada",
        lastName: tag,
        email: `ada-${tag}@example.test`,
        brandId,
        source,
        createSlaTask: false,
      }),
    );
    return leadId;
  }

  async function newDeal(stageKey: string): Promise<string> {
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Jane", source: "outbound" });
    const id = newId("dl");
    await db.insert(schema.deals).values({
      id,
      pipelineId,
      stageId: stage[stageKey]!,
      contactId,
      title: "Event deal",
      status: "open",
    });
    return id;
  }

  beforeAll(async () => {
    // The rail's two variables, read once by `env()`: set before anything imports it.
    process.env.ADMIN_ORIGIN = "https://admin.test.invalid";
    process.env.CODEFOX_AUTH_FEED_SECRET = "integration-suite-feed-secret-0000000";
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    events = await import("@/modules/suite-events/service");
    leadService = await import("@/modules/leads/service");
    dealService = await import("@/modules/deals/service");
    envModule = await import("@/config/env");

    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Events" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Sales" });
    for (const [key, position] of [["a", 0], ["b", 1]] as const) {
      stage[key] = newId("stg");
      await db.insert(schema.pipelineStages).values({ id: stage[key]!, pipelineId, name: key, slug: key, position });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("writes one valid row with the change, and none when the transaction rolls back", async () => {
    const kept = await newLead("website");
    const rows = await mine("fennec.lead.created", "leadId", kept);
    expect(rows).toHaveLength(1);
    expect(validateSuiteEvent(rows[0]!.event)).toMatchObject({ ok: true });
    expect(rows[0]!.event).toMatchObject({ product: "fennec", orgId: null, data: { source: "website" } });
    expect(rows[0]!.id).toMatch(/^soe_/);

    const probe = newId("lead");
    await expect(
      db.transaction(async (tx) => {
        await events.emitSuiteEvent(tx, { type: "fennec.lead.created", subject: { leadId: probe }, data: { source: null } });
        throw new Error("rolled back");
      }),
    ).rejects.toThrow("rolled back");
    expect(await mine("fennec.lead.created", "leadId", probe)).toEqual([]);
  });

  it("is a no-op when Admin is not connected", async () => {
    vi.spyOn(envModule.features, "mcpAuditRail").mockReturnValue(false);
    const probe = newId("lead");
    await db.transaction((tx) =>
      events.emitSuiteEvent(tx, { type: "fennec.lead.created", subject: { leadId: probe }, data: { source: null } }),
    );
    expect(await mine("fennec.lead.created", "leadId", probe)).toEqual([]);
  });

  it("swallows an event that does not validate instead of failing the change", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const probe = newId("lead");
    await expect(
      db.transaction((tx) =>
        events.emitSuiteEvent(tx, {
          type: "fennec.lead.created",
          subject: { leadId: probe },
          // Free text is refused by the strict schema: the row is dropped, the caller carries on.
          data: { source: "x", note: "free text" } as never,
        }),
      ),
    ).resolves.toBeUndefined();
    expect(await mine("fennec.lead.created", "leadId", probe)).toEqual([]);
  });

  it("emits one stage_changed event with from and to, and nothing for a move that changes nothing", async () => {
    const id = await newDeal("a");
    const moved = await db.transaction((tx) => dealService.moveDealStage(tx, { dealId: id, toStageId: stage.b! }));
    expect(moved).toEqual({ ok: true });
    const rows = await mine("fennec.deal.stage_changed", "dealId", id);
    expect(rows).toHaveLength(1);
    expect(validateSuiteEvent(rows[0]!.event)).toMatchObject({ ok: true });
    expect(rows[0]!.event).toMatchObject({
      subject: { dealId: id, pipelineId },
      data: { fromStageId: stage.a, toStageId: stage.b },
    });

    const again = await db.transaction((tx) => dealService.moveDealStage(tx, { dealId: id, toStageId: stage.b! }));
    expect(again.ok).toBe(false);
    expect(await mine("fennec.deal.stage_changed", "dealId", id)).toHaveLength(1);
  });

  it("reads FIFO, marks posted, counts failures and prunes only old posted rows", async () => {
    await db.delete(schema.suiteEventOutbox);
    const first = await newLead();
    const second = await newLead();
    const pending = await events.readPendingSuiteEvents(db, 10);
    expect(pending.map((r) => r.event.subject.leadId)).toEqual([first, second]);

    await events.recordSuiteEventFailure(db, [pending[0]!.id], "admin returned 503");
    const [failed] = await db.select().from(schema.suiteEventOutbox).where(eq(schema.suiteEventOutbox.id, pending[0]!.id));
    expect(failed).toMatchObject({ attempts: 1, lastError: "admin returned 503", postedAt: null });

    await events.markSuiteEventsPosted(db, [pending[0]!.id]);
    expect((await events.readPendingSuiteEvents(db, 10)).map((r) => r.id)).toEqual([pending[1]!.id]);

    await events.pruneSuiteEvents(db);
    expect(await db.select().from(schema.suiteEventOutbox).where(inArray(schema.suiteEventOutbox.id, [pending[0]!.id]))).toHaveLength(1);
    await events.pruneSuiteEvents(db, -1);
    expect(await db.select().from(schema.suiteEventOutbox)).toHaveLength(1);
  });
});
