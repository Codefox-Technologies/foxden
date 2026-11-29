import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Bastian's PRD of 5 October, section 4, Part B (the Meetings box, outcomes and
 * the next step after a miss), and its acceptance tests in section 9. These
 * drive the meetings service the lead page and the MCP tools both call, and
 * read the lead, its tasks and the milestone log back.
 */
describe("the Meetings box", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let leads: typeof import("@/modules/leads/service");
  let meetings: typeof import("@/modules/meetings/service");
  let milestones: typeof import("@/modules/milestones/service");
  let meetingMoves: typeof import("@/modules/leads/meeting-moves");
  let runtime: typeof import("@/mcp/runtime");

  const repId = newId("usr");
  const brandId = newId("br");

  const at = (iso: string) => new Date(iso);
  const now = at("2026-10-06T08:00:00Z");

  /** A lead at a company of its own (or at `companyName`'s, or at none), owned by the rep. */
  async function lead(companyName: string | null = `Acme ${newId("t")}`) {
    const tag = newId("t");
    const { leadId, contactId } = await db.transaction((tx) =>
      leads.createInboundLead(tx, {
        firstName: "Lee",
        lastName: tag,
        email: `lee-${tag}@example.test`,
        companyName: companyName ?? undefined,
        brandId,
        source: "manual",
        createSlaTask: false,
        ownerId: repId,
      }),
    );
    return { leadId, contactId };
  }

  const leadRow = async (leadId: string) =>
    (await db.select().from(schema.leads).where(eq(schema.leads.id, leadId)))[0]!;

  const add = (leadId: string, scheduledAt: string, bookedAt = "2026-09-25T00:00:00Z", when = now) =>
    db.transaction((tx) =>
      meetings.addLeadMeeting(tx, { leadId, scheduledAt: at(scheduledAt), bookedAt: at(bookedAt), actorUserId: repId }, when),
    );

  const setOutcome = (input: Omit<import("@/modules/meetings/service").OutcomeInput, "actorUserId">, when = now) =>
    db.transaction((tx) => meetings.setMeetingOutcome(tx, { ...input, actorUserId: repId }, when));

  const box = (leadId: string, when = now) => db.transaction((tx) => meetings.listLeadMeetings(tx, leadId, when));

  /** The milestone rows that count for a lead, as "step/proof". */
  const counted = async (leadId: string) =>
    (await db.transaction((tx) => milestones.listMilestones(tx, { leadId })))
      .filter((r) => !r.voided)
      .map((r) => `${r.step}/${r.proof}`)
      .sort();

  const openTasks = (contactId: string) =>
    db
      .select()
      .from(schema.tasks)
      .where(and(eq(schema.tasks.contactId, contactId)));

  /** An Arctic recording of a discovery with this person, as the webhook hands it over (the moves switched on). */
  const recording = (contactId: string, recordingId: string, when = at("2026-09-30T07:30:00Z")) =>
    db.transaction(async (tx) => {
      const run = await meetingMoves.beginMeetingMoves(tx);
      run.gate = { enabled: true, floor: at("2026-09-01T00:00:00Z"), cap: 25, discoveryTitle: "" };
      return meetingMoves.moveLeadForMeeting(tx, run, {
        contactId,
        person: "Lee",
        at: when,
        title: "Discovery call",
        to: "discovery_completed",
        actorUserId: null,
        source: "arctic",
        recorded: true,
        recordingId,
        payload: { recallMeetingId: recordingId },
      });
    });

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    leads = await import("@/modules/leads/service");
    meetings = await import("@/modules/meetings/service");
    milestones = await import("@/modules/milestones/service");
    meetingMoves = await import("@/modules/leads/meeting-moves");
    runtime = await import("@/mcp/runtime");
    await db.insert(schema.users).values({ id: repId, email: `${repId}@example.test`, name: "Sales Rep", role: "member" });
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Meetings" });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("a meeting added by hand appears in the box and counts as booked from the day it was agreed", async () => {
    const l = await lead();
    await db.transaction((tx) => leads.advanceLeadStatus(tx, { leadId: l.leadId, to: "contacted", actorUserId: repId }));
    const { meetingId } = await add(l.leadId, "2026-10-08T06:00:00Z", "2026-10-01T00:00:00Z");

    const { meetings: rows } = await box(l.leadId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: meetingId, outcome: "upcoming", shownOutcome: "upcoming", leadId: l.leadId });
    expect((await leadRow(l.leadId)).status).toBe("discovery_booked");
    // One booked row, proved by the meeting and dated the day it was agreed: the
    // stage move it made names the meeting rather than writing a second.
    const booked = (await db.transaction((tx) => milestones.listMilestones(tx, { leadId: l.leadId }))).filter(
      (r) => r.step === "discovery_booked",
    );
    expect(booked).toHaveLength(1);
    expect(booked[0]).toMatchObject({ proof: "meeting", proofRef: meetingId, happenedAt: at("2026-10-01T00:00:00Z") });
  });

  it("refuses a meeting agreed in the future or after it starts", async () => {
    const l = await lead();
    await expect(add(l.leadId, "2026-10-08T06:00:00Z", "2026-10-07T00:00:00Z")).rejects.toThrow(
      "The date it was agreed can't be in the future.",
    );
    await expect(add(l.leadId, "2026-09-20T06:00:00Z", "2026-09-25T00:00:00Z")).rejects.toThrow(
      "A meeting can't be agreed after it starts.",
    );
  });

  it("Sat moves the lead to Discovery sat dated at the meeting's start, and the log gets the sat row", async () => {
    const l = await lead();
    const { meetingId } = await add(l.leadId, "2026-10-02T07:30:00Z");
    await setOutcome({ meetingId, outcome: "sat" });

    const row = await leadRow(l.leadId);
    expect(row.status).toBe("discovery_completed");
    expect(row.discoveryCompletedAt).toEqual(at("2026-10-02T07:30:00Z"));
    const sat = (await db.transaction((tx) => milestones.listMilestones(tx, { leadId: l.leadId }))).find(
      (r) => r.step === "discovery_sat",
    );
    expect(sat).toMatchObject({ proof: "meeting", proofRef: meetingId, happenedAt: at("2026-10-02T07:30:00Z"), voided: false });
  });

  it("a No-show leaves the lead at Discovery booked and cannot be saved without a next step", async () => {
    const l = await lead();
    const { meetingId } = await add(l.leadId, "2026-10-02T07:30:00Z");
    await expect(setOutcome({ meetingId, outcome: "no_show" })).rejects.toThrow(
      "Choose the next step after a no-show or a cancellation: rebook, nurture or drop_out.",
    );
    expect((await box(l.leadId)).meetings[0]!.outcome).toBe("upcoming");
    await expect(setOutcome({ meetingId, outcome: "sat", nextStep: "rebook" })).rejects.toThrow(
      "Only a no-show, a cancellation or a second reschedule by the prospect takes a next step.",
    );

    await setOutcome({ meetingId, outcome: "no_show", nextStep: "rebook" });
    expect((await leadRow(l.leadId)).status).toBe("discovery_booked");
    expect((await box(l.leadId)).meetings[0]).toMatchObject({ outcome: "no_show", nextStep: "rebook", decidedBy: repId });
  });

  it("Rebook raises one task for the owner, booking the next meeting closes it, and 14 days without one is Rebook overdue", async () => {
    const l = await lead();
    const { meetingId } = await add(l.leadId, "2026-09-29T07:30:00Z");
    const { rebookTaskId } = await setOutcome({ meetingId, outcome: "cancelled", nextStep: "rebook" });
    // Saved again: still one task.
    await setOutcome({ meetingId, outcome: "no_show", nextStep: "rebook" });
    const tasks = await openTasks(l.contactId);
    expect(tasks.filter((t) => t.slaKind === "rebook")).toHaveLength(1);
    expect(tasks.find((t) => t.id === rebookTaskId)).toMatchObject({ title: "Rebook the meeting", ownerId: repId, completedAt: null });

    expect((await box(l.leadId, at("2026-10-19T08:00:00Z"))).rebookOverdue).toBe(false);
    expect((await box(l.leadId, at("2026-10-20T08:00:00Z"))).rebookOverdue).toBe(true);

    await add(l.leadId, "2026-10-12T07:30:00Z", "2026-10-06T00:00:00Z", at("2026-10-06T09:00:00Z"));
    const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, rebookTaskId!));
    expect(task!.completedAt).not.toBeNull();
    expect((await box(l.leadId, at("2026-11-30T08:00:00Z"))).rebookOverdue).toBe(false);
  });

  it("a second miss offers Nurture first", async () => {
    const l = await lead();
    const first = await add(l.leadId, "2026-09-22T07:30:00Z", "2026-09-15T00:00:00Z");
    expect((await box(l.leadId)).meetings[0]!.nextStepDefault).toBe("rebook");
    await setOutcome({ meetingId: first.meetingId, outcome: "no_show", nextStep: "rebook" });
    const second = await add(l.leadId, "2026-10-01T07:30:00Z", "2026-09-24T00:00:00Z");
    const shown = (await box(l.leadId)).meetings.find((m) => m.id === second.meetingId)!;
    expect(shown).toMatchObject({ shownOutcome: "not_recorded", nextStepDefault: "nurture" });
    // Recording the second miss leaves the first one's default where it was.
    await setOutcome({ meetingId: second.meetingId, outcome: "no_show", nextStep: "nurture", reason: "Twice now" });
    expect((await box(l.leadId)).meetings.find((m) => m.id === first.meetingId)!.nextStepDefault).toBe("rebook");
  });

  it("Nurture moves the lead to Nurture with its reason and a come-back task for the owner on that day", async () => {
    const l = await lead();
    const { meetingId } = await add(l.leadId, "2026-10-02T07:30:00Z");
    await expect(setOutcome({ meetingId, outcome: "no_show", nextStep: "nurture", reason: " " })).rejects.toThrow(
      "Say why this lead is going to Nurture.",
    );
    const comeBackAt = at("2026-12-01T14:00:00Z");
    await setOutcome({ meetingId, outcome: "no_show", nextStep: "nurture", reason: "Budget next year", comeBackAt });

    expect((await leadRow(l.leadId)).status).toBe("nurture");
    const comeBack = (await openTasks(l.contactId)).find((t) => t.dueAt?.getTime() === comeBackAt.getTime());
    expect(comeBack).toMatchObject({ ownerId: repId, body: "Budget next year", completedAt: null });
    const audits = await db
      .select()
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.entityId, l.leadId), eq(schema.auditEvents.action, "lead.stage_changed")));
    expect(audits.map((a) => a.after)).toContainEqual(
      expect.objectContaining({ status: "nurture", reason: "Budget next year" }),
    );
  });

  it("Drop out disqualifies the lead with its reason", async () => {
    const l = await lead();
    const { meetingId } = await add(l.leadId, "2026-10-02T07:30:00Z");
    await expect(setOutcome({ meetingId, outcome: "cancelled", nextStep: "drop_out" })).rejects.toThrow(
      "Choose why the lead drops out",
    );
    await setOutcome({ meetingId, outcome: "cancelled", nextStep: "drop_out", reasonCode: "no_budget", reason: "Froze spend" });
    const row = await leadRow(l.leadId);
    expect(row).toMatchObject({ status: "disqualified", disqualifiedReasonCode: "no_budget", disqualifiedReason: "Froze spend" });
  });

  it("Rescheduled keeps the lead at Discovery booked and makes the new date a new Upcoming meeting", async () => {
    const l = await lead();
    const { meetingId } = await add(l.leadId, "2026-10-02T07:30:00Z");
    await expect(setOutcome({ meetingId, outcome: "rescheduled" })).rejects.toThrow(
      "Give the date and time the meeting was moved to.",
    );
    const { rescheduledToId } = await setOutcome({
      meetingId,
      outcome: "rescheduled",
      newScheduledAt: at("2026-10-09T07:30:00Z"),
      newBookedAt: at("2026-10-01T00:00:00Z"),
      movedBy: "prospect",
    });
    expect((await leadRow(l.leadId)).status).toBe("discovery_booked");
    const rows = (await box(l.leadId)).meetings;
    expect(rows.map((m) => [m.id === rescheduledToId ? "new" : "old", m.outcome])).toEqual([
      ["new", "upcoming"],
      ["old", "rescheduled"],
    ]);
    expect(rows[1]).toMatchObject({ rescheduledToId, movedBy: "prospect" });
    expect(rows[0]!.scheduledAt).toEqual(at("2026-10-09T07:30:00Z"));
    // A meeting already moved keeps its new meeting: another date is refused, not silently dropped.
    await expect(
      setOutcome({ meetingId, outcome: "rescheduled", newScheduledAt: at("2026-10-16T07:30:00Z") }),
    ).rejects.toThrow(`This meeting was already moved to`);
    expect((await box(l.leadId)).meetings).toHaveLength(2);
  });

  it("a reschedule's new date can't be agreed in the future or after it starts", async () => {
    const l = await lead();
    const { meetingId } = await add(l.leadId, "2026-10-02T07:30:00Z");
    const moved = { meetingId, outcome: "rescheduled", newScheduledAt: at("2026-10-09T07:30:00Z") } as const;
    await expect(setOutcome({ ...moved, newBookedAt: at("2026-10-07T00:00:00Z") })).rejects.toThrow(
      "The date it was agreed can't be in the future.",
    );
    await expect(
      setOutcome({ ...moved, newScheduledAt: at("2026-10-03T07:30:00Z"), newBookedAt: at("2026-10-04T00:00:00Z") }),
    ).rejects.toThrow("A meeting can't be agreed after it starts.");
    expect((await box(l.leadId)).meetings).toHaveLength(1);
  });

  it("a meeting added by mistake can be removed: its booked row stops counting and the box is empty", async () => {
    const l = await lead();
    await db.transaction((tx) => leads.advanceLeadStatus(tx, { leadId: l.leadId, to: "contacted", actorUserId: repId }));
    const { meetingId } = await add(l.leadId, "2026-10-08T06:00:00Z", "2026-10-01T00:00:00Z");
    expect(await counted(l.leadId)).toContain("discovery_booked/meeting");

    await db.transaction((tx) => meetings.removeLeadMeeting(tx, { meetingId, actorUserId: repId }));
    expect((await box(l.leadId)).meetings).toEqual([]);
    expect(await counted(l.leadId)).not.toContain("discovery_booked/meeting");
    const [audit] = await db
      .select()
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.entityId, meetingId), eq(schema.auditEvents.action, "discovery_meeting.removed")));
    expect(audit).toBeDefined();
    // The stage is left alone: the stage bar moves it back.
    expect((await leadRow(l.leadId)).status).toBe("discovery_booked");

    // A meeting with an outcome, or one a reschedule points to, is history and stays.
    const kept = await add(l.leadId, "2026-10-02T07:30:00Z");
    const { rescheduledToId } = await setOutcome({
      meetingId: kept.meetingId,
      outcome: "rescheduled",
      newScheduledAt: at("2026-10-09T07:30:00Z"),
      newBookedAt: at("2026-10-01T00:00:00Z"),
    });
    const remove = (id: string) => db.transaction((tx) => meetings.removeLeadMeeting(tx, { meetingId: id, actorUserId: repId }));
    await expect(remove(kept.meetingId)).rejects.toThrow(
      "Only an upcoming or unrecorded meeting with no outcome recorded can be removed.",
    );
    await expect(remove(rescheduledToId!)).rejects.toThrow("which was rescheduled, so it can't be removed.");
    expect((await box(l.leadId)).meetings).toHaveLength(2);
  });

  it("names the lead in this instance's word when it refuses", async () => {
    const { setSetting } = await import("@/modules/settings/registry");
    const l = await lead();
    await db.transaction((tx) =>
      leads.disqualifyLead(tx, { leadId: l.leadId, reasonCode: "no_budget", reason: null, actorUserId: repId }),
    );
    const found = await db.select().from(schema.appSettings).where(eq(schema.appSettings.key, "lead_noun"));
    await db.transaction((tx) => setSetting(tx, "lead_noun", "Enquiry, Enquiries", repId));
    try {
      await expect(add(l.leadId, "2026-10-08T06:00:00Z")).rejects.toThrow(
        "A disqualified enquiry can't book a meeting.",
      );
    } finally {
      await db.delete(schema.appSettings).where(eq(schema.appSettings.key, "lead_noun"));
      if (found.length > 0) await db.insert(schema.appSettings).values(found);
    }
  });

  it("the Rebook overdue flag ends when the lead leaves Discovery booked", async () => {
    const l = await lead();
    const { meetingId } = await add(l.leadId, "2026-09-29T07:30:00Z");
    await setOutcome({ meetingId, outcome: "no_show", nextStep: "rebook" });
    expect((await box(l.leadId, at("2026-10-21T08:00:00Z"))).rebookOverdue).toBe(true);
    await db.transaction((tx) =>
      leads.disqualifyLead(tx, { leadId: l.leadId, reasonCode: "no_budget", reason: null, actorUserId: repId }),
    );
    expect((await box(l.leadId, at("2026-10-21T08:00:00Z"))).rebookOverdue).toBe(false);
  });

  it("refuses Sat and No-show before the meeting has started, and the lead does not move", async () => {
    const l = await lead();
    const { meetingId } = await add(l.leadId, "2026-10-08T06:00:00Z");
    for (const outcome of ["sat", "no_show"]) {
      await expect(setOutcome({ meetingId, outcome, nextStep: outcome === "no_show" ? "rebook" : null })).rejects.toThrow(
        "This meeting hasn't started yet; mark it Sat or No-show once it has.",
      );
    }
    expect((await leadRow(l.leadId)).status).toBe("discovery_booked");
    expect(await counted(l.leadId)).not.toContain("discovery_sat/meeting");
    expect((await box(l.leadId)).meetings[0]!.outcome).toBe("upcoming");
  });

  it("the prospect's second reschedule asks for the next step: Nurture books no new meeting, Rebook keeps the new date", async () => {
    // First lead: a no-show, then the prospect moves the next meeting.
    const l = await lead();
    const first = await add(l.leadId, "2026-09-22T07:30:00Z", "2026-09-15T00:00:00Z");
    await setOutcome({ meetingId: first.meetingId, outcome: "no_show", nextStep: "rebook" });
    const second = await add(l.leadId, "2026-10-01T07:30:00Z", "2026-09-24T00:00:00Z");
    const moved = { meetingId: second.meetingId, outcome: "rescheduled", movedBy: "prospect" } as const;
    await expect(setOutcome({ ...moved, newScheduledAt: at("2026-10-09T07:30:00Z") })).rejects.toThrow(
      "This is the lead's second missed meeting: choose the next step",
    );
    const { rescheduledToId } = await setOutcome({ ...moved, nextStep: "nurture", reason: "Keeps moving it" });
    expect(rescheduledToId).toBeNull();
    expect((await leadRow(l.leadId)).status).toBe("nurture");
    expect((await box(l.leadId)).meetings.map((m) => m.outcome)).toEqual(["rescheduled", "no_show"]);

    // Second lead: the prospect moves it twice; the first asks nothing, the second Rebook books the new date.
    const k = await lead();
    const a = await add(k.leadId, "2026-09-22T07:30:00Z", "2026-09-15T00:00:00Z");
    await expect(
      setOutcome({ meetingId: a.meetingId, outcome: "rescheduled", movedBy: "prospect", nextStep: "rebook", newScheduledAt: at("2026-10-01T07:30:00Z") }),
    ).rejects.toThrow("Only a no-show, a cancellation or a second reschedule by the prospect takes a next step.");
    const b = await setOutcome({
      meetingId: a.meetingId,
      outcome: "rescheduled",
      movedBy: "prospect",
      newScheduledAt: at("2026-10-01T07:30:00Z"),
    });
    const c = await setOutcome({
      meetingId: b.rescheduledToId!,
      outcome: "rescheduled",
      movedBy: "prospect",
      nextStep: "rebook",
      newScheduledAt: at("2026-10-09T07:30:00Z"),
    });
    expect(c.rescheduledToId).toMatch(/^mtg_/);
    // The new meeting is the rebook: no task, and never Rebook overdue.
    expect(c.rebookTaskId).toBeNull();
    expect((await leadRow(k.leadId)).status).toBe("discovery_booked");
    expect((await box(k.leadId, at("2026-11-30T08:00:00Z"))).rebookOverdue).toBe(false);
  });

  it("a disqualified lead's miss takes no next step, so a later Rebook raises no task", async () => {
    const l = await lead();
    const { meetingId } = await add(l.leadId, "2026-10-02T07:30:00Z");
    await setOutcome({ meetingId, outcome: "no_show", nextStep: "drop_out", reasonCode: "no_budget" });
    await expect(setOutcome({ meetingId, outcome: "no_show", nextStep: "rebook" })).rejects.toThrow(
      "This lead is already disqualified, so the outcome takes no next step.",
    );
    await setOutcome({ meetingId, outcome: "cancelled" });
    expect((await leadRow(l.leadId)).status).toBe("disqualified");
    expect((await openTasks(l.contactId)).filter((t) => t.slaKind === "rebook")).toHaveLength(0);
    expect((await box(l.leadId)).meetings[0]).toMatchObject({ outcome: "cancelled", nextStep: null });
  });

  it("correcting a hand-added Sat leaves a lead an Arctic recording proved sat where it is", async () => {
    const l = await lead();
    const rec = `rec_${newId("t")}`;
    expect(await recording(l.contactId, rec)).toBe("advanced");
    const { meetingId } = await add(l.leadId, "2026-09-30T07:30:00Z");
    await setOutcome({ meetingId, outcome: "sat" });
    await setOutcome({ meetingId, outcome: "no_show", nextStep: "rebook" });

    expect((await leadRow(l.leadId)).status).toBe("discovery_completed");
    const sats = (await db.transaction((tx) => milestones.listMilestones(tx, { leadId: l.leadId }))).filter(
      (r) => r.step === "discovery_sat",
    );
    expect(sats.find((r) => r.proofRef === rec)).toMatchObject({ voided: false });
    expect(sats.find((r) => r.proofRef === meetingId)).toMatchObject({ voided: true });
  });

  it("changing Sat to No-show voids the sat row and puts the lead back; Sat again brings the same row back", async () => {
    const l = await lead();
    const { meetingId } = await add(l.leadId, "2026-10-02T07:30:00Z");
    await setOutcome({ meetingId, outcome: "sat" });
    expect(await counted(l.leadId)).toContain("discovery_sat/meeting");

    await setOutcome({ meetingId, outcome: "no_show", nextStep: "rebook" });
    expect(await counted(l.leadId)).not.toContain("discovery_sat/meeting");
    // The Meetings Sat report and the partner portal read the stamp: it goes with the sat.
    expect(await leadRow(l.leadId)).toMatchObject({ status: "discovery_booked", discoveryCompletedAt: null });

    await setOutcome({ meetingId, outcome: "sat" });
    const sats = (await db.transaction((tx) => milestones.listMilestones(tx, { leadId: l.leadId }))).filter(
      (r) => r.step === "discovery_sat",
    );
    expect(sats).toHaveLength(1);
    expect(sats[0]).toMatchObject({ voided: false, happenedAt: at("2026-10-02T07:30:00Z") });
    expect(await leadRow(l.leadId)).toMatchObject({
      status: "discovery_completed",
      discoveryCompletedAt: at("2026-10-02T07:30:00Z"),
    });
    // Sat closes the rebook task the no-show raised.
    expect((await openTasks(l.contactId)).filter((t) => t.slaKind === "rebook" && !t.completedAt)).toHaveLength(0);
  });

  it("one invite makes one row per lead, and a second sync of it makes no second row", async () => {
    const company = `Two Seats Ltd ${newId("t")}`;
    const a = await lead(company);
    const b = await lead(company);
    const book = (leadId: string, start: string) =>
      db.transaction((tx) =>
        meetings.recordDiscoveryBooking(tx, {
          leadId,
          scheduledAt: at(start),
          bookedAt: at("2026-09-30T10:00:00Z"),
          googleEventId: "evt_one_invite",
          actorUserId: null,
        }),
      );
    const first = await book(a.leadId, "2026-10-07T07:00:00Z");
    expect(first.created).toBe(true);
    expect((await book(b.leadId, "2026-10-07T07:00:00Z")).created).toBe(true);
    const again = await book(a.leadId, "2026-10-07T08:00:00Z");
    expect(again).toEqual({ id: first.id, created: false });
    expect((await box(a.leadId)).meetings.map((m) => m.scheduledAt)).toEqual([at("2026-10-07T08:00:00Z")]);
    expect((await box(b.leadId)).meetings).toHaveLength(1);
    // Two leads, one company: both booked rows count for the same company.
    const keys = await sql`
      SELECT DISTINCT company_key FROM pipeline_milestones
      WHERE step = 'discovery_booked' AND lead_id IN (${a.leadId}, ${b.leadId})`;
    expect(keys).toHaveLength(1);
  });

  it("a meeting booked before the lead had a company takes the company it is given", async () => {
    const l = await lead(null);
    const { meetingId } = await add(l.leadId, "2026-10-08T06:00:00Z");
    const meetingCompany = async () =>
      (
        await db
          .select({ companyId: schema.discoveryMeetings.companyId })
          .from(schema.discoveryMeetings)
          .where(eq(schema.discoveryMeetings.id, meetingId))
      )[0]!.companyId;
    expect(await meetingCompany()).toBeNull();
    const { findOrCreateCompany } = await import("@/modules/contacts/service");
    const companyId = await db.transaction((tx) => findOrCreateCompany(tx, `Later Ltd ${newId("t")}`));
    await db.transaction((tx) => leads.updateLead(tx, l.leadId, { companyId }, repId));
    expect(await meetingCompany()).toBe(companyId);
  });

  it("Sat on a lead clicked into Discovery sat re-dates the stamp to the meeting's start", async () => {
    const l = await lead();
    const move = (to: "discovery_booked" | "discovery_completed", when: string) =>
      db.transaction((tx) => leads.advanceLeadStatus(tx, { leadId: l.leadId, to, actorUserId: repId }, at(when)));
    await move("discovery_booked", "2026-10-01T08:00:00Z");
    await move("discovery_completed", "2026-10-05T08:00:00Z");
    expect((await leadRow(l.leadId)).discoveryCompletedAt).toEqual(at("2026-10-05T08:00:00Z"));

    const { meetingId } = await add(l.leadId, "2026-10-02T07:30:00Z");
    await setOutcome({ meetingId, outcome: "sat" });
    expect(await leadRow(l.leadId)).toMatchObject({
      status: "discovery_completed",
      discoveryCompletedAt: at("2026-10-02T07:30:00Z"),
    });
  });

  it("a lead booked back out of Nurture and missed again goes back to Nurture with its come-back task", async () => {
    const l = await lead();
    const first = await add(l.leadId, "2026-09-22T07:30:00Z", "2026-09-15T00:00:00Z");
    await setOutcome({ meetingId: first.meetingId, outcome: "no_show", nextStep: "nurture", reason: "Not now" });
    // Booking a new discovery brings it back to Discovery booked.
    const second = await add(l.leadId, "2026-10-01T07:30:00Z", "2026-09-24T00:00:00Z");
    expect((await leadRow(l.leadId)).status).toBe("discovery_booked");
    const comeBackAt = at("2027-01-10T14:00:00Z");
    await setOutcome({ meetingId: second.meetingId, outcome: "cancelled", nextStep: "nurture", reason: "Still not now", comeBackAt });

    expect((await leadRow(l.leadId)).status).toBe("nurture");
    const comeBack = (await openTasks(l.contactId)).find((t) => t.dueAt?.getTime() === comeBackAt.getTime());
    expect(comeBack).toMatchObject({ ownerId: repId, body: "Still not now", completedAt: null });
  });

  it("a nurtured lead's missed meeting saved again with a new come-back date moves its task to that date, and stays in Nurture", async () => {
    const l = await lead();
    const { meetingId } = await add(l.leadId, "2026-09-22T07:30:00Z", "2026-09-15T00:00:00Z");
    const first = at("2026-11-02T14:00:00Z");
    await setOutcome({ meetingId, outcome: "no_show", nextStep: "nurture", reason: "Not now", comeBackAt: first });
    const later = at("2027-02-01T14:00:00Z");
    await setOutcome({ meetingId, outcome: "no_show", nextStep: "nurture", reason: "Next year", comeBackAt: later });

    expect((await leadRow(l.leadId)).status).toBe("nurture");
    // One reminder, on the date given last: the one is done.
    const comeBacks = (await openTasks(l.contactId)).filter((t) => t.slaKind === "nurture");
    expect(comeBacks.map((t) => [t.dueAt?.toISOString(), t.completedAt !== null]).sort()).toEqual([
      [first.toISOString(), true],
      [later.toISOString(), false],
    ]);
  });

  it("a confirmed reschedule keeps who moved it unless the person clears it", async () => {
    const l = await lead();
    // A reschedule suggested with who moved it, as the calendar will leave it.
    const suggested = async () => {
      const { meetingId } = await add(l.leadId, "2026-10-02T07:30:00Z");
      await db
        .update(schema.discoveryMeetings)
        .set({ suggestedOutcome: "rescheduled", movedBy: "us" })
        .where(eq(schema.discoveryMeetings.id, meetingId));
      return meetingId;
    };
    const moved = { outcome: "rescheduled", newScheduledAt: at("2026-10-09T07:30:00Z"), newBookedAt: at("2026-10-01T00:00:00Z") };
    const kept = await suggested();
    await setOutcome({ meetingId: kept, ...moved });
    const cleared = await suggested();
    await setOutcome({ meetingId: cleared, ...moved, movedBy: null });

    const rows = (await box(l.leadId)).meetings;
    expect(rows.find((m) => m.id === kept)!.movedBy).toBe("us");
    expect(rows.find((m) => m.id === cleared)!.movedBy).toBeNull();
  });

  it("the same outcome saved again acts on a new come-back date and a new answer to who moved it", async () => {
    const l = await lead();
    const { meetingId } = await add(l.leadId, "2026-10-02T07:30:00Z");
    await setOutcome({ meetingId, outcome: "no_show", nextStep: "nurture", reason: "Not now" });
    const comeBackAt = at("2027-02-01T14:00:00Z");
    await setOutcome({ meetingId, outcome: "no_show", nextStep: "nurture", reason: "Not now", comeBackAt });
    const comeBack = (await openTasks(l.contactId)).find((t) => t.dueAt?.getTime() === comeBackAt.getTime());
    expect(comeBack).toMatchObject({ ownerId: repId, completedAt: null });

    const other = await lead();
    const moved = await add(other.leadId, "2026-10-02T07:30:00Z");
    const reschedule = {
      meetingId: moved.meetingId,
      outcome: "rescheduled",
      newScheduledAt: at("2026-10-09T07:30:00Z"),
      newBookedAt: at("2026-10-01T00:00:00Z"),
    } as const;
    await setOutcome(reschedule);
    await setOutcome({ ...reschedule, movedBy: "prospect" });
    const rows = (await box(other.leadId)).meetings;
    expect(rows).toHaveLength(2);
    expect(rows.find((m) => m.id === moved.meetingId)!.movedBy).toBe("prospect");
  });

  it("deleting a lead flagged as a test takes its meetings with it; a real lead's outlive it", async () => {
    const test = await lead();
    const real = await lead();
    const a = await add(test.leadId, "2026-10-08T06:00:00Z");
    const b = await add(real.leadId, "2026-10-08T06:00:00Z");
    await db.update(schema.leads).set({ isTest: true }).where(eq(schema.leads.id, test.leadId));
    for (const leadId of [test.leadId, real.leadId]) {
      await db.transaction((tx) => leads.deleteLead(tx, { leadId, actorUserId: repId }));
    }
    const left = await db
      .select({ id: schema.discoveryMeetings.id })
      .from(schema.discoveryMeetings)
      .where(inArray(schema.discoveryMeetings.id, [a.meetingId, b.meetingId]));
    expect(left.map((r) => r.id)).toEqual([b.meetingId]);
  });

  it("the MCP tools add a meeting, refuse a no-show without a next step, and list the box", async () => {
    const l = await lead();
    const write = runtime.buildWriteLayer({ userId: repId, role: "member" });
    const { meetingId } = await write.addLeadMeeting({
      leadId: l.leadId,
      scheduledAt: "2026-10-05T10:00",
      bookedAt: "2026-10-01",
    });
    await expect(write.setMeetingOutcome({ meetingId, outcome: "no_show" })).rejects.toThrow(
      "Choose the next step after a no-show or a cancellation",
    );
    await expect(
      write.addLeadMeeting({ leadId: l.leadId, scheduledAt: "next tuesday", bookedAt: "2026-10-01" }),
    ).rejects.toThrow('"next tuesday" is not a date');
    await write.setMeetingOutcome({ meetingId, outcome: "no_show", nextStep: "rebook" });
    const listed = await runtime.crm.listLeadMeetings({ leadId: l.leadId });
    expect(listed.meetings).toHaveLength(1);
    expect(listed.meetings[0]).toMatchObject({ id: meetingId, outcome: "no_show", nextStep: "rebook" });
    expect(listed.meetings[0]!.rebookTaskId).toMatch(/^tsk_/);
  });
});
