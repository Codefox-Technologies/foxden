import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

/**
 * Every teammate creates and edits (Corwin: "there is no edit or create
 * actions for me ... it should be for all of us"). Each server action below is
 * called as a MEMBER who owns none of the records it touches: the agents'
 * accounts are members, and the owner-or-admin rules were what refused them.
 */
const session = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/session", () => ({
  requireUser: async () => ({ id: session.id, role: "member" }),
  requireAdmin: async () => {
    throw new Error("managers only");
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

describe("a member who owns nothing can create and edit", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let leads: typeof import("@/modules/leads/service");
  let meetings: typeof import("@/modules/meetings/service");
  let createPartner: typeof import("@/modules/partners/service").createPartner;
  let dealActions: typeof import("@/app/(crm)/deals/actions");
  let partnerActions: typeof import("@/app/(crm)/partners/actions");
  let meetingActions: typeof import("@/app/(crm)/meeting-actions");
  let taskActions: typeof import("@/app/(crm)/task-actions");
  let timelineActions: typeof import("@/app/(crm)/timeline-actions");
  let leadActions: typeof import("@/app/(crm)/leads/actions");
  let buildWriteLayer: typeof import("@/mcp/runtime").buildWriteLayer;

  const adminId = newId("usr");
  const memberId = newId("usr");
  const brandId = newId("br");
  const pipelineId = newId("pip");
  const stageId = newId("stg");
  let partnerId: string;

  const form = (fields: Record<string, string>) => {
    const fd = new FormData();
    for (const [key, value] of Object.entries(fields)) fd.set(key, value);
    return fd;
  };

  /** A lead owned by the admin. */
  async function lead() {
    const tag = newId("t");
    return db.transaction((tx) =>
      leads.createInboundLead(tx, {
        firstName: "Tee",
        lastName: tag,
        email: `tee-${tag}@example.test`,
        companyName: `Teamco ${tag}`,
        brandId,
        source: "manual",
        createSlaTask: false,
        ownerId: adminId,
      }),
    );
  }

  /** An opportunity owned by the admin and credited to the partner. */
  async function referredDeal() {
    const { contactId } = await lead();
    const id = newId("dl");
    await db.insert(schema.deals).values({
      id,
      pipelineId,
      stageId,
      contactId,
      ownerId: adminId,
      title: `Deal ${id}`,
      currency: "USD",
      status: "open",
      partnerId,
    });
    return id;
  }
  /** A company of its own, with one person on it (the admin's lead). */
  async function company() {
    const { contactId } = await lead();
    const [row] = await db.select({ companyId: schema.contacts.companyId }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
    return row!.companyId!;
  }
  const companyTasks = (companyId: string) =>
    db
      .select()
      .from(schema.tasks)
      .where(and(eq(schema.tasks.subjectType, "company"), eq(schema.tasks.subjectId, companyId)));
  const companyActivities = (companyId: string) =>
    db
      .select()
      .from(schema.activities)
      .where(and(eq(schema.activities.subjectType, "company"), eq(schema.activities.subjectId, companyId)));
  const dealRow = async (id: string) => (await db.select().from(schema.deals).where(eq(schema.deals.id, id)))[0]!;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    leads = await import("@/modules/leads/service");
    meetings = await import("@/modules/meetings/service");
    ({ createPartner } = await import("@/modules/partners/service"));
    dealActions = await import("@/app/(crm)/deals/actions");
    partnerActions = await import("@/app/(crm)/partners/actions");
    meetingActions = await import("@/app/(crm)/meeting-actions");
    taskActions = await import("@/app/(crm)/task-actions");
    timelineActions = await import("@/app/(crm)/timeline-actions");
    leadActions = await import("@/app/(crm)/leads/actions");
    ({ buildWriteLayer } = await import("@/mcp/runtime"));

    await db.insert(schema.users).values([
      { id: adminId, email: `${adminId}@t.local`, name: "Admin", role: "admin" },
      { id: memberId, email: `${memberId}@t.local`, name: "Member", role: "member" },
    ]);
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Teammate Brand" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Teammates" });
    await db.insert(schema.pipelineStages).values({ id: stageId, pipelineId, name: "Qualified", slug: `q-${pipelineId}`, position: 0 });
    const { contactId } = await lead();
    ({ partnerId } = await db.transaction((tx) =>
      createPartner(tx, { contactId, brandId, name: "Teammate Partner", ownerId: adminId, actorUserId: adminId }),
    ));
    session.id = memberId;
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  describe("the partner credit on an opportunity they do not own", () => {
    // Agreeing the share, setting the referral period and recording a payout stay
    // with the opportunity's owner or an admin (Bastian's referral PRD, section 12)
    // until he answers whether agent keys may do them too.

    it("re-points the credit on a confirmed split", async () => {
      const id = await referredDeal();
      await dealActions.confirmPartnerPercentageAction(id, {}, form({ partnerPct: "4" }));
      expect(await partnerActions.setPartnerAttributionAction("deal", id, {}, form({ partnerId: "" }))).toEqual({});
      expect((await dealRow(id)).partnerId).toBeNull();
    });
  });

  describe("the partner page", () => {
    const partnerRow = async () => (await db.select().from(schema.partners).where(eq(schema.partners.id, partnerId)))[0]!;

    it("hands the partner to another owner, and to nobody", async () => {
      expect(await partnerActions.assignPartnerOwnerAction(partnerId, memberId)).toEqual({});
      expect((await partnerRow()).ownerId).toBe(memberId);
      expect(await partnerActions.assignPartnerOwnerAction(partnerId, "")).toEqual({});
      expect((await partnerRow()).ownerId).toBeNull();
    });

    it("edits the partnership's terms", async () => {
      const done = await partnerActions.updatePartnerAction(
        partnerId,
        {},
        form({ name: "Renamed partnership", status: "active", kind: "referral", commissionPct: "6.5", notes: "Edited by a member" }),
      );
      expect(done).toEqual({});
      expect(await partnerRow()).toMatchObject({ name: "Renamed partnership", commissionPct: "6.50", notes: "Edited by a member" });
      // A blank name leaves it as it was: a partner always has one.
      expect(await partnerActions.updatePartnerAction(partnerId, {}, form({ name: " ", status: "active" }))).toEqual({});
      expect((await partnerRow()).name).toBe("Renamed partnership");
    });

    it("changes the owner over MCP with a member's key", async () => {
      await buildWriteLayer({ userId: memberId, role: "member" }).updatePartner({ id: partnerId, ownerId: adminId });
      expect((await partnerRow()).ownerId).toBe(adminId);
    });
  });

  describe("the partnership lead page", () => {
    let partnerLeadId: string;
    const row = async () => (await db.select().from(schema.partnerLeads).where(eq(schema.partnerLeads.id, partnerLeadId)))[0]!;

    beforeAll(async () => {
      const { createPartnerLead } = await import("@/modules/partner-leads/service");
      const tag = newId("t");
      ({ partnerLeadId } = await db.transaction((tx) =>
        createPartnerLead(tx, { firstName: "Pat", lastName: tag, email: `pat-${tag}@example.test`, brandId, ownerId: adminId, actorUserId: adminId }),
      ));
    });

    it("edits the nature and the region", async () => {
      const actions = await import("@/app/(crm)/partner-leads/actions");
      expect(await actions.updatePartnerLeadAction(partnerLeadId, {}, form({ partnershipNature: "Resells our audits", location: "UK" }))).toEqual({});
      expect(await row()).toMatchObject({ partnershipNature: "Resells our audits", location: "UK" });
    });

    it("hands it to another owner", async () => {
      const actions = await import("@/app/(crm)/partner-leads/actions");
      expect(await actions.assignPartnerLeadOwnerAction(partnerLeadId, memberId)).toEqual({});
      expect((await row()).ownerId).toBe(memberId);
    });

    it("does both over MCP with a member's key", async () => {
      await buildWriteLayer({ userId: memberId, role: "member" }).updatePartnerLead({ partnerLeadId, location: "EU", ownerId: "" });
      expect(await row()).toMatchObject({ location: "EU", ownerId: null, partnershipNature: "Resells our audits" });
    });
  });

  describe("the company page", () => {
    it("schedules a task on the company itself", async () => {
      const companyId = await company();
      const done = await taskActions.createTaskAction({}, form({ description: "Call the switchboard", kind: "call", dueAt: "2026-12-01T10:00", companyId }));
      expect(done).toEqual({ ok: true });
      expect(await companyTasks(companyId)).toEqual([
        expect.objectContaining({ title: "Call the switchboard", ownerId: memberId, contactId: null, dealId: null }),
      ]);
    });

    it("logs an activity on the company itself, with its follow-up", async () => {
      const companyId = await company();
      const done = await timelineActions.logActivityAction({}, form({ kind: "note", body: "Met them at the expo", companyId, followUpTitle: "Send the deck" }));
      expect(done).toEqual({ ok: true });
      expect(await companyActivities(companyId)).toEqual([
        expect.objectContaining({ kind: "note", body: "Met them at the expo", actorUserId: memberId, contactId: null }),
      ]);
      expect((await companyTasks(companyId)).map((task) => task.title)).toEqual(["Send the deck"]);
    });

    it("adds a person, who starts as a lead at that company", async () => {
      const companyId = await company();
      const [row] = await db.select({ name: schema.companies.name }).from(schema.companies).where(eq(schema.companies.id, companyId));
      const name = row!.name;
      const email = `added-${newId("t")}@example.test`;
      const refused = await leadActions.createLeadAction({}, form({ name: "Ada Added", email, company: name, next: `/companies/${companyId}` }));
      expect(refused).toBeUndefined(); // the good path redirects (mocked here)
      const [person] = await db.select().from(schema.contacts).where(eq(schema.contacts.email, email));
      expect(person!.companyId).toBe(companyId);
      const [added] = await db.select().from(schema.leads).where(eq(schema.leads.contactId, person!.id));
      expect(added!.ownerId).toBe(memberId);
    });

    it("does both over MCP with a member's key", async () => {
      const companyId = await company();
      const write = buildWriteLayer({ userId: memberId, role: "member" });
      await write.createTask({ title: "Agent follow-up", companyId });
      await write.addNote({ companyId, body: "Agent note" });
      expect((await companyTasks(companyId)).map((task) => task.title)).toEqual(["Agent follow-up"]);
      expect((await companyActivities(companyId)).map((activity) => activity.body)).toEqual(["Agent note"]);
    });
  });

  it("creates a task of their own from the Tasks list, on no record", async () => {
    const title = `Own task ${newId("t")}`;
    expect(await taskActions.createTaskAction({}, form({ description: title, kind: "email", dueAt: "2026-12-02T09:00" }))).toEqual({ ok: true });
    const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.title, title));
    expect(task).toMatchObject({ ownerId: memberId, createdBy: memberId, kind: "email", subjectType: null, contactId: null, dealId: null });
  });

  // Soft-launch test: the archive dialog says "Active sequences will stop", and the enrolment read Active.
  it("stops an archived person's sequences there and then", async () => {
    const { archiveContact } = await import("@/modules/contacts/service");
    const { contactId } = await lead();
    const sequenceId = newId("seq");
    const enrollmentId = newId("enr");
    await db.insert(schema.sequences).values({ id: sequenceId, brandId, name: "Archive check", slug: `archive-${sequenceId}` });
    await db.insert(schema.sequenceEnrollments).values({ id: enrollmentId, sequenceId, contactId, nextRunAt: new Date(Date.now() + 86_400_000) });
    await db.transaction((tx) => archiveContact(tx, contactId, adminId));
    const [row] = await db.select().from(schema.sequenceEnrollments).where(eq(schema.sequenceEnrollments.id, enrollmentId));
    expect(row).toMatchObject({ status: "stopped", stopReason: "contact_archived", nextRunAt: null });
  });

  it("brings an archived person back", async () => {
    const { archiveContact } = await import("@/modules/contacts/service");
    const { unarchiveContactAction } = await import("@/app/(crm)/contacts/actions");
    const { contactId } = await lead();
    await db.transaction((tx) => archiveContact(tx, contactId, adminId));
    await unarchiveContactAction(contactId);
    const [person] = await db.select({ archivedAt: schema.contacts.archivedAt }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
    expect(person!.archivedAt).toBeNull();
  });

});
