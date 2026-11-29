import { and, eq, inArray, sql as sqlOp } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";
import { handoffSignature } from "@/modules/pulse/contract";

const session = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/session", () => ({
  requireUser: async () => ({ id: session.id, role: "admin" }),
  requireAdmin: async () => ({ id: session.id, role: "admin" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

/**
 * Deleting an opportunity (Bastian: the test opportunity in the
 * pipeline skews the count). What goes with it, what stays with the link
 * emptied, what refuses it, the lead it came from, the admin gate on the MCP
 * tool, and Delete selected, each one in its own savepoint.
 */
describe("deleting an opportunity", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let leads: typeof import("@/modules/leads/service");
  let deals: typeof import("@/modules/deals/service");
  let listMilestones: typeof import("@/modules/milestones/service").listMilestones;
  let addDealContact: typeof import("@/modules/deals/contacts").addDealContact;
  let recordActivity: typeof import("@/modules/activities/service").recordActivity;
  let createTask: typeof import("@/modules/tasks/service").createTask;
  let createProposal: typeof import("@/modules/proposals/service").createProposal;
  let createPartner: typeof import("@/modules/partners/service").createPartner;
  let buildWriteLayer: typeof import("@/mcp/runtime").buildWriteLayer;
  let sendPulseEvent: typeof import("@/modules/pulse/handoff").sendPulseEvent;
  let bulkDeleteDealsAction: typeof import("@/app/(crm)/deals/actions").bulkDeleteDealsAction;

  const adminId = newId("usr");
  const repId = newId("usr");
  const brandId = newId("br");
  const pipelineId = newId("pip");
  const stage: Record<string, string> = {};
  const PAPER_REFUSAL =
    "This opportunity has an agreement sent for signature or signed, so it can't be deleted. Mark it lost instead. If it was only ever a test, flag it as a test record first.";

  async function lead(status: "discovery_completed" | "contacted" = "discovery_completed") {
    const tag = newId("t");
    const { leadId, contactId } = await db.transaction((tx) =>
      leads.createInboundLead(tx, {
        firstName: "Dee",
        lastName: tag,
        email: `dee-${tag}@example.test`,
        companyName: `Delco ${tag}`,
        brandId,
        source: "manual",
        createSlaTask: false,
        ownerId: repId,
      }),
    );
    const path = status === "contacted" ? ["contacted"] : ["discovery_booked", "discovery_completed"];
    for (const to of path) {
      await db.transaction((tx) =>
        leads.advanceLeadStatus(tx, { leadId, to: to as "contacted", actorUserId: repId }),
      );
    }
    return { leadId, contactId };
  }

  /** A lead converted into an opportunity at Qualified. */
  async function converted(from: "discovery_completed" | "contacted" = "discovery_completed") {
    const l = await lead(from);
    const dealId = await db.transaction((tx) =>
      leads.qualifyLead(tx, {
        leadId: l.leadId,
        deal: { title: `Delco ${newId("t")}`, pipelineId, contactId: l.contactId, currency: "USD", stageId: stage.qualified },
        actorUserId: repId,
      }),
    );
    return { ...l, dealId };
  }

  const remove = (dealId: string) => db.transaction((tx) => deals.deleteDeal(tx, { dealId, actorUserId: adminId }));
  const dealExists = async (dealId: string) =>
    (await db.select({ id: schema.deals.id }).from(schema.deals).where(eq(schema.deals.id, dealId))).length === 1;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    leads = await import("@/modules/leads/service");
    deals = await import("@/modules/deals/service");
    ({ listMilestones } = await import("@/modules/milestones/service"));
    ({ addDealContact } = await import("@/modules/deals/contacts"));
    ({ recordActivity } = await import("@/modules/activities/service"));
    ({ createTask } = await import("@/modules/tasks/service"));
    ({ createProposal } = await import("@/modules/proposals/service"));
    ({ createPartner } = await import("@/modules/partners/service"));
    ({ buildWriteLayer } = await import("@/mcp/runtime"));
    ({ sendPulseEvent } = await import("@/modules/pulse/handoff"));
    ({ bulkDeleteDealsAction } = await import("@/app/(crm)/deals/actions"));

    session.id = adminId;
    await db.insert(schema.users).values([
      { id: adminId, email: `${adminId}@codefox.test`, name: "Admin", role: "admin" },
      { id: repId, email: `${repId}@codefox.test`, name: "Rep", role: "member" },
    ]);
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Delete" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Sales" });
    for (const [key, name, position, flags] of [
      ["qualified", "Qualified", 0, {}],
      ["scoping", "Scoping / Audit", 1, {}],
      ["won", "Closed Won", 2, { isWon: true }],
      ["lost", "Closed Lost", 3, { isLost: true }],
    ] as const) {
      stage[key] = newId("stg");
      await db.insert(schema.pipelineStages).values({ id: stage[key]!, pipelineId, name, slug: `${key}-${pipelineId}`, position, ...flags });
    }
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("takes what is the opportunity's own, keeps the people's history, and puts its leads back", async () => {
    const c = await converted();
    const attached = await lead("contacted");
    await db.transaction((tx) => addDealContact(tx, { dealId: c.dealId, leadId: attached.leadId, actorUserId: repId }));
    const moved = await db.transaction((tx) =>
      deals.moveDealStage(tx, { dealId: c.dealId, toStageId: stage.scoping!, actorUserId: repId }),
    );
    expect(moved).toEqual({ ok: true });
    const [personNote, dealNote] = await db.transaction(async (tx) => [
      await recordActivity(tx, { kind: "note", subjectType: "deal", subjectId: c.dealId, contactId: c.contactId, title: "Spoke to them" }),
      await recordActivity(tx, { kind: "note", subjectType: "deal", subjectId: c.dealId, title: "Pricing idea" }),
    ]);
    const taskId = await db.transaction((tx) => createTask(tx, { title: "Send the proposal", dealId: c.dealId, contactId: c.contactId }));
    const proposalId = await db.transaction((tx) => createProposal(tx, { dealId: c.dealId, name: "Proposal v1" }, repId));
    const paperId = newId("ppr");
    await db.insert(schema.dealPapers).values({ id: paperId, dealId: c.dealId, kind: "nda", status: "draft" });
    const callId = newId("call");
    await db.insert(schema.calls).values({
      id: callId,
      providerCallId: callId,
      direction: "outbound",
      startedAt: new Date(),
      contactId: c.contactId,
      dealId: c.dealId,
    });
    const rowIds = (await listMilestones(db, { dealId: c.dealId })).map((r) => r.id);
    expect(rowIds.length).toBeGreaterThan(0);
    const [{ title }] = (await db.select({ title: schema.deals.title }).from(schema.deals).where(eq(schema.deals.id, c.dealId))) as [{ title: string }];

    const result = await remove(c.dealId);

    expect(await dealExists(c.dealId)).toBe(false);
    // Each lead is a working lead again, where it was before it was converted.
    expect([...result.revertedLeads].sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      [
        { id: c.leadId, status: "discovery_completed" },
        { id: attached.leadId, status: "contacted" },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    );
    const leadRows = await db
      .select({ id: schema.leads.id, status: schema.leads.status, dealId: schema.leads.qualifiedDealId, at: schema.leads.qualifiedAt })
      .from(schema.leads)
      .where(inArray(schema.leads.id, [c.leadId, attached.leadId]));
    expect(leadRows.every((l) => l.status !== "converted" && l.dealId === null && l.at === null)).toBe(true);

    // The person's note stays on their timeline; the one naming nobody goes.
    const notes = await db.select().from(schema.activities).where(inArray(schema.activities.id, [personNote, dealNote]));
    expect(notes.map((a) => [a.id, a.dealId])).toEqual([[personNote, null]]);
    // The call is kept, unlinked.
    const [call] = await db.select().from(schema.calls).where(eq(schema.calls.id, callId));
    expect(call?.dealId).toBeNull();
    // Its own work goes with it.
    expect(await db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId))).toEqual([]);
    expect(await db.select().from(schema.proposals).where(eq(schema.proposals.id, proposalId))).toEqual([]);
    expect(await db.select().from(schema.dealPapers).where(eq(schema.dealPapers.id, paperId))).toEqual([]);
    expect(await db.select().from(schema.dealContacts).where(eq(schema.dealContacts.dealId, c.dealId))).toEqual([]);
    // Rule 2: its milestone rows stay, the link emptied, still counting.
    const rows = await db.select().from(schema.pipelineMilestones).where(inArray(schema.pipelineMilestones.id, rowIds));
    expect(rows).toHaveLength(rowIds.length);
    expect(rows.every((r) => r.dealId === null && r.voidedAt === null)).toBe(true);

    // Both people are told on their timeline, and the delete is audited with what the row said.
    const told = await db
      .select({ contactId: schema.activities.contactId })
      .from(schema.activities)
      .where(eq(schema.activities.title, `Opportunity deleted: ${title}`));
    expect(told.map((t) => t.contactId).sort()).toEqual([c.contactId, attached.contactId].sort());
    const audit = await auditOf(c.dealId);
    expect(audit.actorUserId).toBe(adminId);
    expect(audit.before).toMatchObject({ status: "open", stageId: stage.scoping, contactId: c.contactId, isTest: false });
    expect(audit.after).toEqual({ revertedLeads: result.revertedLeads });
  });

  it("puts a lead converted from an earlier stage back at that stage, not at meeting held, and says so in the instance's word", async () => {
    // Any stage marked "Can convert from here" converts (migration 0145); the
    // conversion's own audit row says which one it was.
    const contacted = and(eq(schema.optionListItems.list, "lead_stage"), eq(schema.optionListItems.key, "contacted"));
    const [{ converts }] = (await db.select({ converts: schema.optionListItems.converts }).from(schema.optionListItems).where(contacted)) as [{ converts: boolean }];
    await db.update(schema.optionListItems).set({ converts: true }).where(contacted);
    // …and the person's timeline says it in the instance's word.
    await db.insert(schema.appSettings).values({ key: "opportunity_noun", value: "Event,Events" })
      .onConflictDoUpdate({ target: schema.appSettings.key, set: { value: "Event,Events" } });
    try {
      const c = await converted("contacted");
      const result = await remove(c.dealId);
      expect(result.revertedLeads).toEqual([{ id: c.leadId, status: "contacted" }]);
      const told = await db
        .select({ title: schema.activities.title })
        .from(schema.activities)
        .where(and(eq(schema.activities.contactId, c.contactId), eq(schema.activities.kind, "system")));
      expect(told.map((t) => t.title).find((t) => t.includes("deleted"))).toMatch(/^Event deleted: Delco /);
    } finally {
      await db.update(schema.optionListItems).set({ converts }).where(contacted);
      await db.delete(schema.appSettings).where(eq(schema.appSettings.key, "opportunity_noun"));
    }
  });

  async function auditOf(dealId: string) {
    const [row] = await db
      .select()
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.entityId, dealId), eq(schema.auditEvents.action, "deal.deleted")));
    return row!;
  }

  it("voids the milestone rows of one flagged as a test, which would otherwise count as real", async () => {
    const c = await converted();
    await db.update(schema.deals).set({ isTest: true }).where(eq(schema.deals.id, c.dealId));
    const rowIds = (await listMilestones(db, { dealId: c.dealId })).map((r) => r.id);
    expect(rowIds.length).toBeGreaterThan(0);
    await remove(c.dealId);
    const rows = await db.select().from(schema.pipelineMilestones).where(inArray(schema.pipelineMilestones.id, rowIds));
    expect(rows.every((r) => r.voidedAt !== null && r.voidReason === "A test record was deleted." && r.voidedBy === adminId)).toBe(true);
  });

  it("refuses one with an NDA or SOW out for signature or signed, unless it is a test record", async () => {
    for (const status of ["sent", "completed"] as const) {
      const c = await converted();
      await db.insert(schema.dealPapers).values({ id: newId("ppr"), dealId: c.dealId, kind: "nda", status });
      await expect(remove(c.dealId)).rejects.toThrow(PAPER_REFUSAL);
      expect(await dealExists(c.dealId)).toBe(true);
    }
    // A signed SOW stamp, made by hand in Corsac, refuses it too.
    const stamped = await converted();
    await db.update(schema.deals).set({ sowSignedAt: new Date() }).where(eq(schema.deals.id, stamped.dealId));
    await expect(remove(stamped.dealId)).rejects.toThrow(PAPER_REFUSAL);

    // A test record's paperwork is practice, and a draft or a dead document holds nothing.
    await db.update(schema.deals).set({ isTest: true }).where(eq(schema.deals.id, stamped.dealId));
    await remove(stamped.dealId);
    expect(await dealExists(stamped.dealId)).toBe(false);
    const voided = await converted();
    await db.insert(schema.dealPapers).values({ id: newId("ppr"), dealId: voided.dealId, kind: "sow", status: "voided" });
    await remove(voided.dealId);
    expect(await dealExists(voided.dealId)).toBe(false);
  });

  it("refuses one with partner payouts recorded, test or not, and an id that names nothing", async () => {
    const c = await converted();
    const partner = await lead();
    const { partnerId } = await db.transaction((tx) =>
      createPartner(tx, { contactId: partner.contactId, brandId, name: "Referrer", actorUserId: adminId }),
    );
    await db.update(schema.deals).set({ partnerId, isTest: true }).where(eq(schema.deals.id, c.dealId));
    await db.insert(schema.partnerPayouts).values({
      id: newId("ppo"),
      partnerId,
      dealId: c.dealId,
      amountCentimes: 50_000n,
      currency: "USD",
      paidOn: "2026-10-01",
      createdBy: adminId,
    });
    await expect(remove(c.dealId)).rejects.toThrow(
      "Partner payouts are recorded against this opportunity, so it can't be deleted.",
    );
    expect(await dealExists(c.dealId)).toBe(true);
    await expect(remove("dl_nothing")).rejects.toThrow("No opportunity has that id.");
  });

  it("is a manager's over MCP, and a handoff still queued for it is never sent to Pulse", async () => {
    const c = await converted();
    // The binding refuses before it returns a promise, so the call goes in a function.
    await expect(async () => buildWriteLayer({ userId: repId, role: "member" }).deleteDeal({ dealId: c.dealId })).rejects.toThrow(
      "Managers only",
    );
    expect(await dealExists(c.dealId)).toBe(true);
    expect(await buildWriteLayer({ userId: adminId, role: "admin" }).deleteDeal({ dealId: c.dealId })).toEqual({
      ok: true,
      revertedLeads: [{ id: c.leadId, status: "discovery_completed" }],
    });

    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    try {
      await sendPulseEvent({
        eventId: "evt_deleted",
        eventType: "opportunity.qualified",
        version: 1,
        occurredAt: "2026-10-12T09:00:00.000Z",
        data: {
          fennecCompanyId: "cmp_gone",
          companyName: "Gone",
          fennecOpportunityId: c.dealId,
          opportunityName: "Gone",
          opportunityUrl: `https://crm.test/deals/${c.dealId}`,
          owner: { fennecUserId: repId, name: "Rep", email: "rep@codefox.test" },
          qualifiedAt: "2026-10-12T09:00:00.000Z",
        },
      });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  // Two duplicates qualified and deleted 14 minutes later left two
  // Discovery folders in Pulse pointing at nothing.
  it("tells Pulse once when it deletes a handed-off opportunity, and never for one Pulse was not handed", async () => {
    const handed = await converted();
    // What the qualification stamps alongside the job it queues (enqueueQualifiedHandoff).
    await db
      .update(schema.deals)
      .set({ pulseFennecCompanyId: schema.deals.companyId })
      .where(eq(schema.deals.id, handed.dealId));
    const plain = await converted();
    await remove(handed.dealId);
    await remove(plain.dealId);

    const deletedJobs = (dealId: string) =>
      db
        .select()
        .from(schema.jobOutbox)
        .where(
          and(
            eq(schema.jobOutbox.kind, "pulse.opportunity_deleted"),
            sqlOp`${schema.jobOutbox.payload}->'data'->>'fennecOpportunityId' = ${dealId}`,
          ),
        );
    const [job, ...more] = await deletedJobs(handed.dealId);
    expect(more).toEqual([]);
    expect(job).toMatchObject({
      idempotencyKey: `pulse-deleted:${handed.dealId}`,
      payload: {
        eventType: "opportunity.deleted",
        version: 1,
        data: { fennecOpportunityId: handed.dealId, deletedAt: expect.any(String) },
      },
    });
    expect(Object.keys((job!.payload as { data: object }).data).sort()).toEqual(["deletedAt", "fennecOpportunityId"]);
    expect(await deletedJobs(plain.dealId)).toEqual([]);

    // Sent although the deal is gone (a queued qualification is not), signed like the others.
    const sent: Array<{ url: string; body: string; signature: string | null }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
      sent.push({ url: String(input), body: String(init.body), signature: new Headers(init.headers).get("x-codefox-signature") });
      return Response.json({ ok: true, outcome: "deleted", discoveryChannelId: null });
    });
    try {
      await sendPulseEvent(job!.payload);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(`${process.env.PULSE_HANDOFF_URL!.replace(/\/$/, "")}/api/webhooks/fennec`);
    expect(JSON.parse(sent[0]!.body)).toEqual(job!.payload);
    expect(sent[0]!.signature).toBe(handoffSignature(process.env.PULSE_HANDOFF_SECRET!, sent[0]!.body));
  });

  it("Delete selected takes each in its own savepoint: one refused is kept, the rest still go", async () => {
    const plain = await converted();
    const signed = await converted();
    await db.insert(schema.dealPapers).values({ id: newId("ppr"), dealId: signed.dealId, kind: "nda", status: "completed" });

    const result = await bulkDeleteDealsAction([plain.dealId, signed.dealId, "dl_nothing", plain.dealId]);

    expect(result).toEqual({ deleted: 1, kept: 2, reasons: [PAPER_REFUSAL, "No opportunity has that id."] });
    expect(await dealExists(plain.dealId)).toBe(false);
    expect(await dealExists(signed.dealId)).toBe(true);
    // The refused one was rolled back to its savepoint whole: its lead is still converted into it.
    const [kept] = await db.select().from(schema.leads).where(eq(schema.leads.id, signed.leadId));
    expect(kept).toMatchObject({ status: "converted", qualifiedDealId: signed.dealId });
  });
});
