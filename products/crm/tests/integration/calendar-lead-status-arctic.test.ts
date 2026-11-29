import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { newId } from "@/common/ids";

/**
 * Play 19, the Arctic half: a meeting Arctic recorded moves the matched lead to
 * Discovery completed.
 *
 * The flag-off case is the one worth the most here — with it off, this path has
 * to behave byte-for-byte as it did before the feature existed. Regression
 * tested rather than assumed.
 */
describe("a recorded meeting moves the lead", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let processRecallMeeting: typeof import("@/modules/capture/service").processRecallMeeting;
  let recallMeetingSchema: typeof import("@/modules/capture/validation").recallMeetingSchema;
  let createInboundLead: typeof import("@/modules/leads/service").createInboundLead;
  let advanceLeadStatus: typeof import("@/modules/leads/service").advanceLeadStatus;
  let setSetting: typeof import("@/modules/settings/registry").setSetting;
  let leadStageHistory: typeof import("@/modules/leads/stage-history").leadStageHistory;
  let listMilestones: typeof import("@/modules/milestones/service").listMilestones;

  let brandId: string;
  let adminId: string;
  let organiserId: string;
  let organiserEmail: string;

  const FLOOR = "2026-09-01T00:00:00.000Z";
  const HELD_AT = "2026-09-15T10:00:00Z";

  async function gate(on: boolean, opts: { from?: string; cap?: number; title?: string } = {}) {
    await db.transaction(async (tx) => {
      await setSetting(tx, "calendar_lead_status_from", opts.from ?? FLOOR, adminId);
      await setSetting(tx, "calendar_lead_status_cap", String(opts.cap ?? 25), adminId);
      await setSetting(tx, "discovery_meeting_title", opts.title ?? "", adminId);
      await setSetting(tx, "calendar_lead_status", on, adminId);
    });
  }

  async function seedLead(): Promise<{ leadId: string; contactId: string; email: string }> {
    const tag = newId("t");
    const email = `arctic-${tag}@buyer.test`;
    const { leadId, contactId } = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Thabo",
        lastName: "Nkosi",
        email,
        companyName: `Buyer ${tag}`,
        brandId,
        source: "manual",
        createSlaTask: false,
      }),
    );
    return { leadId, contactId, email };
  }

  function meetingFor(email: string, over: Record<string, unknown> = {}) {
    return recallMeetingSchema.parse({
      meetingId: newId("mtg"),
      title: "Discovery — Buyer",
      startedAt: HELD_AT,
      durationSec: 1800,
      organizerEmail: organiserId ? organiserEmail : undefined,
      attendees: [
        { email: "rep@codefox.test", name: "Rep", external: false },
        { email, name: "Thabo Nkosi", external: true },
      ],
      ...over,
    });
  }

  async function statusOf(leadId: string) {
    const [row] = await db
      .select({ status: schema.leads.status, sat: schema.leads.discoveryCompletedAt })
      .from(schema.leads)
      .where(eq(schema.leads.id, leadId));
    return row!;
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ processRecallMeeting } = await import("@/modules/capture/service"));
    ({ recallMeetingSchema } = await import("@/modules/capture/validation"));
    ({ createInboundLead, advanceLeadStatus } = await import("@/modules/leads/service"));
    ({ setSetting } = await import("@/modules/settings/registry"));
    ({ leadStageHistory } = await import("@/modules/leads/stage-history"));
    ({ listMilestones } = await import("@/modules/milestones/service"));

    brandId = newId("br");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Arctic Brand" });
    adminId = newId("usr");
    organiserId = newId("usr");
    organiserEmail = `bastian-${organiserId}@codefox.test`;
    await db.insert(schema.users).values([
      { id: adminId, email: `admin-${adminId}@codefox.test`, name: "Admin", role: "admin" },
      { id: organiserId, email: organiserEmail, name: "Bastian", role: "member" },
    ]);
  });

  beforeEach(async () => {
    await gate(false);
  });

  afterAll(async () => {
    await gate(false);
    await sql.end({ timeout: 5 });
  });

  it("changes nothing at all while the flag is off", async () => {
    const { leadId, contactId, email } = await seedLead();
    const result = await db.transaction((tx) => processRecallMeeting(tx, meetingFor(email)));
    expect(result.matchedContacts).toBe(1);
    // The meeting still lands on the timeline — only the status is untouched.
    const acts = await db
      .select()
      .from(schema.activities)
      .where(and(eq(schema.activities.contactId, contactId), eq(schema.activities.kind, "meeting")));
    expect(acts).toHaveLength(1);
    expect(await statusOf(leadId)).toMatchObject({ status: "new", sat: null });
    expect(await leadStageHistory(db, leadId)).toHaveLength(0);
  });

  it("still logs the sat discovery while the flag is off, without moving the lead", async () => {
    const { leadId, email } = await seedLead();
    const meeting = meetingFor(email);
    await db.transaction((tx) => processRecallMeeting(tx, meeting));
    expect(await statusOf(leadId)).toMatchObject({ status: "new", sat: null });
    const rows = await db.transaction((tx) => listMilestones(tx, { leadId }));
    expect(rows.filter((r) => r.proof !== "filled_in")).toEqual([
      expect.objectContaining({ step: "discovery_sat", proof: "meeting", proofRef: meeting.meetingId, happenedAt: new Date(HELD_AT) }),
    ]);
  });

  it("logs no sat discovery when no floor was ever stamped, the gate's fail-closed reading", async () => {
    await gate(false, { from: "" });
    const { leadId, email } = await seedLead();
    await db.transaction((tx) => processRecallMeeting(tx, meetingFor(email)));
    expect(await db.transaction((tx) => listMilestones(tx, { leadId }))).toEqual([]);
  });

  it("moves the lead to Discovery completed, attributed to the organiser", async () => {
    await gate(true);
    const { leadId, contactId, email } = await seedLead();
    await db.transaction((tx) => processRecallMeeting(tx, meetingFor(email)));

    const after = await statusOf(leadId);
    expect(after.status).toBe("discovery_completed");
    expect(after.sat).not.toBeNull();

    const [move] = await leadStageHistory(db, leadId);
    expect(move).toMatchObject({ to: "discovery_completed", source: "arctic", actorUserId: organiserId });

    const [line] = await db
      .select()
      .from(schema.activities)
      .where(and(eq(schema.activities.contactId, contactId), eq(schema.activities.kind, "system")))
      .orderBy(desc(schema.activities.createdAt));
    expect(line!.title).toMatch(
      /^Moved to Discovery sat: Arctic recorded the meeting with Thabo Nkosi on /,
    );
  });

  it("produces one status change and one timeline line for two deliveries", async () => {
    await gate(true);
    const { leadId, contactId, email } = await seedLead();
    const meeting = meetingFor(email);
    await db.transaction((tx) => processRecallMeeting(tx, meeting));
    // The second delivery, carrying the AI summary, updates the same activity.
    await db.transaction((tx) =>
      processRecallMeeting(tx, {
        ...meeting,
        summary: { tldr: "Agreed next steps.", decisions: [], actionItems: [], topics: [] },
      }),
    );

    expect(await leadStageHistory(db, leadId)).toHaveLength(1);
    const lines = await db
      .select()
      .from(schema.activities)
      .where(and(eq(schema.activities.contactId, contactId), eq(schema.activities.kind, "system")));
    expect(lines.filter((a) => a.title.startsWith("Moved to"))).toHaveLength(1);
  });

  it("leaves a rep's correction alone — the same meeting never moves it forward twice", async () => {
    await gate(true);
    const { leadId, email } = await seedLead();
    const meeting = meetingFor(email);
    await db.transaction((tx) => processRecallMeeting(tx, meeting));
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId, to: "contacted", actorUserId: adminId }),
    );
    await db.transaction((tx) => processRecallMeeting(tx, meeting));
    expect((await statusOf(leadId)).status).toBe("contacted");
  });

  it("refuses a meeting that had already happened when the flag went on", async () => {
    await gate(true, { from: "2026-09-20T00:00:00.000Z" });
    const { leadId, email } = await seedLead();
    await db.transaction((tx) => processRecallMeeting(tx, meetingFor(email)));
    expect((await statusOf(leadId)).status).toBe("new");
  });

  it("moves nothing when the flag is on but no floor was ever stamped", async () => {
    await gate(true, { from: "" });
    const { leadId, email } = await seedLead();
    await db.transaction((tx) => processRecallMeeting(tx, meetingFor(email)));
    expect((await statusOf(leadId)).status).toBe("new");
  });

  it("stops at the cap rather than continuing", async () => {
    await gate(true, { cap: 1 });
    const a = await seedLead();
    const b = await seedLead();
    await db.transaction((tx) =>
      processRecallMeeting(
        tx,
        recallMeetingSchema.parse({
          meetingId: newId("mtg"),
          title: "Joint discovery",
          startedAt: HELD_AT,
          durationSec: 1800,
          attendees: [
            { email: "rep@codefox.test", name: "Rep", external: false },
            { email: a.email, name: "Thabo Nkosi", external: true },
            { email: b.email, name: "Second Buyer", external: true },
          ],
        }),
      ),
    );
    const moved = [(await statusOf(a.leadId)).status, (await statusOf(b.leadId)).status];
    expect(moved.filter((s) => s === "discovery_completed")).toHaveLength(1);
  });

  it("leaves a converted lead alone, and still records the meeting", async () => {
    await gate(true);
    const { leadId, contactId, email } = await seedLead();
    await db
      .update(schema.leads)
      .set({ status: "converted" })
      .where(eq(schema.leads.id, leadId));
    await db.transaction((tx) => processRecallMeeting(tx, meetingFor(email)));
    expect((await statusOf(leadId)).status).toBe("converted");
    const acts = await db
      .select()
      .from(schema.activities)
      .where(and(eq(schema.activities.contactId, contactId), eq(schema.activities.kind, "meeting")));
    expect(acts).toHaveLength(1);
  });

  it("does nothing for a meeting whose only external attendee is unknown", async () => {
    await gate(true);
    const result = await db.transaction((tx) =>
      processRecallMeeting(tx, meetingFor(`stranger-${newId("x")}@nowhere.test`)),
    );
    expect(result).toEqual({ matchedContacts: 0, taskIds: [] });
  });

  it("does nothing for an internal-only meeting", async () => {
    await gate(true);
    const { leadId, email } = await seedLead();
    await db.transaction((tx) =>
      processRecallMeeting(
        tx,
        recallMeetingSchema.parse({
          meetingId: newId("mtg"),
          title: "Standup",
          startedAt: HELD_AT,
          durationSec: 900,
          // The buyer is on the invite but flagged internal: nothing external.
          attendees: [
            { email: "rep@codefox.test", name: "Rep", external: false },
            { email, name: "Thabo Nkosi", external: false },
          ],
        }),
      ),
    );
    expect((await statusOf(leadId)).status).toBe("new");
  });

  it("moves only the lead whose recorded meeting is titled as a discovery, once the instance names one", async () => {
    await gate(true, { title: "Initial Call" });
    const scoping = await seedLead();
    const initial = await seedLead();
    await db.transaction((tx) => processRecallMeeting(tx, meetingFor(scoping.email, { title: "Scoping — Buyer" })));
    await db.transaction((tx) =>
      processRecallMeeting(tx, meetingFor(initial.email, { title: "INITIAL CALL - AI Conversation" })),
    );

    expect(await statusOf(scoping.leadId)).toMatchObject({ status: "new", sat: null });
    expect(await leadStageHistory(db, scoping.leadId)).toHaveLength(0);
    // The recording still lands on the timeline.
    const acts = await db
      .select()
      .from(schema.activities)
      .where(and(eq(schema.activities.contactId, scoping.contactId), eq(schema.activities.kind, "meeting")));
    expect(acts).toHaveLength(1);
    expect((await statusOf(initial.leadId)).status).toBe("discovery_completed");
  });

  it("counts every recorded meeting while no phrase is set, a scoping call included", async () => {
    await gate(true);
    const { leadId, email } = await seedLead();
    await db.transaction((tx) => processRecallMeeting(tx, meetingFor(email, { title: "Scoping — Buyer" })));
    expect((await statusOf(leadId)).status).toBe("discovery_completed");
  });

  it("names nobody when the organiser is not a user here", async () => {
    await gate(true);
    const { leadId, email } = await seedLead();
    await db.transaction((tx) =>
      processRecallMeeting(tx, meetingFor(email, { organizerEmail: "someone@elsewhere.test" })),
    );
    const [move] = await leadStageHistory(db, leadId);
    expect(move).toMatchObject({ to: "discovery_completed", source: "arctic", actorUserId: null });
  });
});
