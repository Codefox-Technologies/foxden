import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql as dsql } from "drizzle-orm";
import { newId } from "@/common/ids";

/**
 * All-user edit/delete of calls, meetings, and timeline entries through the real
 * service/DB stack: any logged-in user may edit any call and delete any call,
 * meeting, or note/meeting/call timeline entry (shared team records). System
 * events stay immutable. Each test owns unique fixtures so the suite re-runs
 * against the migrated test DB.
 */
describe("all-user edit/delete integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let processCloudtalkCall: typeof import("@/modules/capture/service").processCloudtalkCall;
  let deleteMeeting: typeof import("@/modules/capture/service").deleteMeeting;
  let processRecallMeeting: typeof import("@/modules/capture/service").processRecallMeeting;
  let updateCall: typeof import("@/modules/calls/service").updateCall;
  let deleteCall: typeof import("@/modules/calls/service").deleteCall;
  let getCall: typeof import("@/modules/calls/service").getCall;
  let recordActivity: typeof import("@/modules/activities/service").recordActivity;
  let deleteActivity: typeof import("@/modules/activities/service").deleteActivity;
  let updateActivityBody: typeof import("@/modules/activities/service").updateActivityBody;

  let ownerId: string;
  let ownerEmail: string;
  let contactId: string;
  let contactEmail: string;
  let contactPhone: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ processCloudtalkCall, deleteMeeting, processRecallMeeting } = await import(
      "@/modules/capture/service"
    ));
    ({ updateCall, deleteCall, getCall } = await import("@/modules/calls/service"));
    ({ recordActivity, deleteActivity, updateActivityBody } = await import(
      "@/modules/activities/service"
    ));

    ownerId = newId("usr");
    ownerEmail = `hugo-${ownerId}@codefox.ai`;
    contactId = newId("cnt");
    contactEmail = `prospect-${ownerId}@meridian.test`;
    contactPhone = `+9715${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

    await db.insert(schema.users).values({
      id: ownerId,
      email: ownerEmail,
      name: "Hugo",
      role: "admin",
    });
    await db.insert(schema.contacts).values({
      id: contactId,
      firstName: "Meridian",
      lastName: "Prospect",
      email: contactEmail,
      normalizedEmail: contactEmail,
      phone: contactPhone,
      normalizedPhone: contactPhone,
    });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("deleteCall removes the call row and its mirrored timeline activity", async () => {
    const callId = newId("ct");
    const res = await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId,
        direction: "outbound",
        externalNumber: contactPhone,
        agentEmail: ownerEmail,
        outcome: "call_connected",
        startedAt: "2026-08-05T09:15:00+04:00",
        talkTimeSec: 120,
      }),
    );
    expect(res.duplicate).toBe(false);

    const [row] = await db
      .select()
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, callId));
    expect(row?.activityId).toBeTruthy();
    const activityId = row!.activityId!;

    const ok = await db.transaction((tx) => deleteCall(tx, row!.id));
    expect(ok).toBe(true);

    const after = await db.select().from(schema.calls).where(eq(schema.calls.id, row!.id));
    expect(after).toHaveLength(0);
    const act = await db
      .select()
      .from(schema.activities)
      .where(eq(schema.activities.id, activityId));
    expect(act).toHaveLength(0);

    // Deleting again is a no-op false, not a throw.
    const again = await db.transaction((tx) => deleteCall(tx, row!.id));
    expect(again).toBe(false);
  });

  it("updateCall edits any call with no ownership check", async () => {
    const callId = newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId,
        direction: "outbound",
        externalNumber: contactPhone,
        agentEmail: ownerEmail,
        outcome: "call_connected",
        startedAt: "2026-08-05T10:00:00+04:00",
        talkTimeSec: 60,
      }),
    );
    const [row] = await db
      .select()
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, callId));

    await db.transaction((tx) =>
      updateCall(tx, row!.id, { outcome: "meeting_booked", notes: "Booked a discovery." }),
    );

    const [updated] = await db.select().from(schema.calls).where(eq(schema.calls.id, row!.id));
    expect(updated?.outcome).toBe("meeting_booked");
    expect(updated?.connected).toBe(true);
    expect(updated?.aiNotes).toBe("Booked a discovery.");
    // Notes mirror onto the timeline activity body.
    const [act] = await db
      .select()
      .from(schema.activities)
      .where(eq(schema.activities.id, updated!.activityId!));
    expect(act?.body).toBe("Booked a discovery.");

    // get_call surfaces the same AI notes over the read/MCP layer.
    const detail = await getCall(db, row!.id);
    expect(detail?.aiNotes).toBe("Booked a discovery.");
    expect(detail?.outcome).toBe("meeting_booked");
  });

  it("deleteActivity removes a note but refuses a system event", async () => {
    const noteId = await db.transaction((tx) =>
      recordActivity(tx, {
        kind: "note",
        subjectType: "contact",
        subjectId: contactId,
        actorUserId: ownerId,
        title: "Note",
        body: "A quick note.",
      }),
    );
    const sysId = await db.transaction((tx) =>
      recordActivity(tx, {
        kind: "system",
        subjectType: "contact",
        subjectId: contactId,
        title: "System event",
        body: "auto",
      }),
    );

    const deletedNote = await db.transaction((tx) => deleteActivity(tx, noteId));
    expect(deletedNote?.id).toBe(noteId);
    expect(
      await db.select().from(schema.activities).where(eq(schema.activities.id, noteId)),
    ).toHaveLength(0);

    const deletedSys = await db.transaction((tx) => deleteActivity(tx, sysId));
    expect(deletedSys).toBeNull();
    expect(
      await db.select().from(schema.activities).where(eq(schema.activities.id, sysId)),
    ).toHaveLength(1);
  });

  it("updateActivityBody edits a note but refuses a system event", async () => {
    const noteId = await db.transaction((tx) =>
      recordActivity(tx, {
        kind: "note",
        subjectType: "contact",
        subjectId: contactId,
        actorUserId: ownerId,
        title: "Note",
        body: "before",
      }),
    );
    const sysId = await db.transaction((tx) =>
      recordActivity(tx, {
        kind: "system",
        subjectType: "contact",
        subjectId: contactId,
        title: "System event",
        body: "before",
      }),
    );

    expect(await db.transaction((tx) => updateActivityBody(tx, noteId, "after"))).toBe(true);
    expect(await db.transaction((tx) => updateActivityBody(tx, sysId, "after"))).toBe(false);

    const [note] = await db.select().from(schema.activities).where(eq(schema.activities.id, noteId));
    const [sys] = await db.select().from(schema.activities).where(eq(schema.activities.id, sysId));
    expect(note?.body).toBe("after");
    expect(sys?.body).toBe("before");
  });

  it("deleteMeeting removes the timeline entries but keeps the ingest row (audit)", async () => {
    const meetingId = `mtg_${Date.now()}`;
    const payload = {
      meetingId,
      title: "Discovery — Meridian",
      startedAt: new Date().toISOString(),
      durationSec: 1800,
      attendees: [
        { email: ownerEmail, name: "Hugo", external: false },
        { email: contactEmail, name: "Meridian Prospect", external: true },
      ],
      summary: { tldr: "Explored a pilot.", decisions: [], actionItems: [], topics: [] },
      transcript: "Full speaker-labelled transcript…",
      recallUrl: "https://recall.codefox.ai/m/y",
    };
    await db.insert(schema.webhookDeliveries).values({
      id: newId("whd"),
      source: "recall",
      idempotencyKey: `recall:${meetingId}`,
      status: "processed",
      payload,
    });
    // Mirror it onto the matched contact's timeline (kind='meeting').
    const { recallMeetingSchema } = await import("@/modules/capture/validation");
    const meeting = recallMeetingSchema.parse(payload);
    await db.transaction((tx) => processRecallMeeting(tx, meeting));

    const before = await db
      .select({ id: schema.activities.id })
      .from(schema.activities)
      .where(
        and(
          eq(schema.activities.kind, "meeting"),
          dsql`${schema.activities.payload}->>'recallMeetingId' = ${meetingId}`,
        ),
      );
    expect(before.length).toBeGreaterThanOrEqual(1);

    const res = await db.transaction((tx) => deleteMeeting(tx, meetingId));
    expect(res.activities).toBe(before.length);

    const afterActs = await db
      .select({ id: schema.activities.id })
      .from(schema.activities)
      .where(dsql`${schema.activities.payload}->>'recallMeetingId' = ${meetingId}`);
    expect(afterActs).toHaveLength(0);
    // The raw ingest row is an immutable audit record — it must remain.
    const afterIngest = await db
      .select({ id: schema.webhookDeliveries.id })
      .from(schema.webhookDeliveries)
      .where(eq(schema.webhookDeliveries.idempotencyKey, `recall:${meetingId}`));
    expect(afterIngest).toHaveLength(1);
  });

  it("a meeting Arctic withdrew leaves the timeline and its stored delivery, and sharing it again brings it back", async () => {
    const { withdrawArcticMeeting, recordWebhookDelivery } = await import("@/modules/capture/service");
    const { arcticMeetingIdempotencyKey } = await import("@/modules/capture/arctic-webhook");
    const { buildMeetingDeleted } = await import("@codefox/shared/contracts/events.ts");
    const meetingId = `mtg_wd_${Date.now()}`;
    const payload = {
      meetingId,
      title: "Discovery — Meridian",
      startedAt: new Date().toISOString(),
      durationSec: 1800,
      attendees: [
        { email: ownerEmail, name: "Hugo", external: false },
        { email: contactEmail, name: "Meridian Prospect", external: true },
      ],
      summary: { tldr: "Explored a pilot.", decisions: [], actionItems: [], topics: [] },
      transcript: "Full speaker-labelled transcript…",
      recallUrl: "https://recall.codefox.ai/m/z",
    };
    const key = `recall:${meetingId}`;
    const timeline = () =>
      db
        .select({ id: schema.activities.id })
        .from(schema.activities)
        .where(dsql`${schema.activities.payload}->>'recallMeetingId' = ${meetingId}`);
    const deliveries = () =>
      db
        .select({ id: schema.webhookDeliveries.id })
        .from(schema.webhookDeliveries)
        .where(eq(schema.webhookDeliveries.idempotencyKey, key));

    await db.transaction((tx) => recordWebhookDelivery(tx, "recall", key, payload));
    const { recallMeetingSchema } = await import("@/modules/capture/validation");
    await db.transaction((tx) => processRecallMeeting(tx, recallMeetingSchema.parse(payload)));
    expect((await timeline()).length).toBeGreaterThanOrEqual(1);

    // The withdrawal is not taken for a replay of the meeting, and a retry of it is.
    const withdrawal = buildMeetingDeleted({
      orgId: "org_codefox_ai",
      meetingId,
      emittedAt: "2026-11-26T10:00:00.000Z",
    }) as unknown as Record<string, unknown>;
    const wkey = arcticMeetingIdempotencyKey(withdrawal)!;
    expect(await db.transaction((tx) => recordWebhookDelivery(tx, "recall", wkey, withdrawal))).not.toBeNull();
    expect(await db.transaction((tx) => recordWebhookDelivery(tx, "recall", wkey, withdrawal))).toBeNull();

    await db.transaction((tx) => withdrawArcticMeeting(tx, meetingId));
    expect(await timeline()).toHaveLength(0);
    expect(await deliveries()).toHaveLength(0);

    // Shared again: the same meeting key is free, so it is a new delivery.
    expect(await db.transaction((tx) => recordWebhookDelivery(tx, "recall", key, payload))).not.toBeNull();
    await db.transaction((tx) => processRecallMeeting(tx, recallMeetingSchema.parse(payload)));
    expect((await timeline()).length).toBeGreaterThanOrEqual(1);
  });
});
