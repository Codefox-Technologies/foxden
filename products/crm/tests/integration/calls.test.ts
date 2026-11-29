import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Transcription is configured for this file, deliberately: (c2) asserts that an
 * answered call queues `call.transcribe` and an unanswered one does not, and
 * with transcription off neither queues and the test would pass while proving
 * nothing. It needs the switch and Codefox Admin's gateway, the only route.
 * Nothing is transcribed: the worker is not running, so these are only read by
 * `features.callTranscription()`, before anything reads `env()` (it caches).
 */
process.env.CALL_TRANSCRIPTION = "true";
process.env.CODEFOX_AUTH_ORIGIN = process.env.CODEFOX_AUTH_ORIGIN || "https://admin.test.invalid";
process.env.CODEFOX_AUTH_FEED_SECRET = process.env.CODEFOX_AUTH_FEED_SECRET || "integration-suite-feed-secret-0000000";

/**
 * CloudTalk auto-log through the real service/DB stack: a call event → a `calls`
 * row plus a mirrored `call` activity on the matched contact's timeline,
 * idempotent on the CloudTalk call id, and an unknown number still logged
 * (attributed to the rep, no contact, no activity). Each test owns unique
 * fixtures so the suite re-runs against the migrated test DB.
 */
describe("cloudtalk call auto-log integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let processCloudtalkCall: typeof import("@/modules/capture/service").processCloudtalkCall;
  let processDelivery: typeof import("@/modules/capture/service").processDelivery;

  let ownerId: string;
  let ownerEmail: string;
  let contactId: string;
  let contactPhone: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    ({ processCloudtalkCall, processDelivery } = await import("@/modules/capture/service"));

    ownerId = newId("usr");
    ownerEmail = `hugo-${ownerId}@codefox.ai`;
    contactId = newId("cnt");
    contactPhone = `+9715${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

    await db.insert(schema.users).values({
      id: ownerId,
      email: ownerEmail,
      name: "Hugo (CloudTalk)",
      role: "admin",
    });
    await db.insert(schema.contacts).values({
      id: contactId,
      firstName: "Meridian",
      lastName: "Prospect",
      phone: contactPhone,
      normalizedPhone: contactPhone,
    });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("(a) logs a call row + a call activity on the matched contact", async () => {
    const callId = newId("ct");
    const res = await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId,
        direction: "outbound",
        externalNumber: contactPhone,
        agentEmail: ownerEmail.toUpperCase(), // case-insensitive agent match
        outcome: "meeting_booked",
        startedAt: "2026-07-29T09:15:00+04:00",
        endedAt: "2026-07-29T09:19:30+04:00",
        talkTimeSec: 270,
        aiSummary: "Booked a discovery call.",
        aiNotes: "Wants a reporting demo first.",
        recordingUrl: "https://my.cloudtalk.io/rec/1.mp3",
        transcriptUrl: null,
      }),
    );
    expect(res.duplicate).toBe(false);
    expect(res.contactId).toBe(contactId);

    const [row] = await db
      .select()
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, callId));
    expect(row?.contactId).toBe(contactId);
    expect(row?.ownerId).toBe(ownerId);
    expect(row?.outcome).toBe("meeting_booked");
    expect(row?.connected).toBe(true);
    expect(row?.talkTimeSec).toBe(270);
    expect(row?.activityId).toBeTruthy();

    const activity = (
      await db.select().from(schema.activities).where(eq(schema.activities.id, row!.activityId!))
    )[0];
    expect(activity?.kind).toBe("call");
    expect(activity?.contactId).toBe(contactId);
    expect(activity?.actorUserId).toBe(ownerId);
    expect(activity?.durationMinutes).toBe(5); // round(270/60)
  });

  it("(b) is idempotent on the CloudTalk call id — no second row or activity", async () => {
    const callId = newId("ct");
    const call = {
      callId,
      direction: "outbound" as const,
      externalNumber: contactPhone,
      agentEmail: ownerEmail,
      outcome: "meeting_booked",
      startedAt: "2026-07-29T10:00:00+04:00",
      talkTimeSec: 60,
    };
    const first = await db.transaction((tx) => processCloudtalkCall(tx, call));
    const second = await db.transaction((tx) => processCloudtalkCall(tx, call));
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);

    const rows = await db
      .select()
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, callId));
    expect(rows).toHaveLength(1);
    const activities = await db
      .select()
      .from(schema.activities)
      .where(eq(schema.activities.id, rows[0]!.activityId!));
    expect(activities).toHaveLength(1);
  });

  it("(c) logs an unknown number with no contact and no activity", async () => {
    const callId = newId("ct");
    const res = await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId,
        direction: "inbound",
        externalNumber: `+9715${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
        agentEmail: ownerEmail,
        startedAt: "2026-07-29T11:00:00+04:00",
        talkTimeSec: 0,
      }),
    );
    expect(res.duplicate).toBe(false);
    expect(res.contactId).toBeNull();

    const [row] = await db
      .select()
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, callId));
    expect(row?.contactId).toBeNull();
    expect(row?.ownerId).toBe(ownerId); // still attributed to the rep
    expect(row?.activityId).toBeNull();
    expect(row?.connected).toBe(false);
  });

  /**
   * CloudTalk hands us a recording URL for every call, answered or not, and for
   * an unanswered one there is nothing behind it — every fetch 404s, retries six
   * times, and dies. On production that was 26 dead jobs in fourteen days
   * against zero for connected calls, and `redriveUntranscribedCalls` filters on
   * `connected = true`, so they were never cleared.
   */
  it("(c2) does not queue transcription for a call nobody answered", async () => {
    const missedId = newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId: missedId,
        direction: "outbound",
        externalNumber: contactPhone,
        agentEmail: ownerEmail,
        talkTimeSec: 0,
        recordingUrl: "https://my.cloudtalk.io/pub/r/never-recorded.wav",
      }),
    );
    const [missed] = await db.select().from(schema.calls).where(eq(schema.calls.providerCallId, missedId));
    expect(missed?.connected).toBe(false);
    const missedJobs = await db
      .select()
      .from(schema.jobOutbox)
      .where(eq(schema.jobOutbox.idempotencyKey, `call-transcribe:${missed!.id}`));
    expect(missedJobs).toHaveLength(0);

    // The same delivery on a call that DID connect still queues, so this is a
    // narrower gate and not the feature being switched off.
    const answeredId = newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId: answeredId,
        direction: "outbound",
        externalNumber: contactPhone,
        agentEmail: ownerEmail,
        talkTimeSec: 240,
        recordingUrl: "https://my.cloudtalk.io/pub/r/real-conversation.wav",
      }),
    );
    const [answered] = await db.select().from(schema.calls).where(eq(schema.calls.providerCallId, answeredId));
    expect(answered?.connected).toBe(true);
    const answeredJobs = await db
      .select()
      .from(schema.jobOutbox)
      .where(eq(schema.jobOutbox.idempotencyKey, `call-transcribe:${answered!.id}`));
    expect(answeredJobs).toHaveLength(1);
  });

  it("(d) one delivery stores the transcript and derives the outcome from it", async () => {
    // Voicemail transcript, no mappable disposition → no_answer / not connected.
    const vmId = newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId: vmId,
        direction: "outbound",
        externalNumber: contactPhone,
        agentEmail: ownerEmail,
        talkTimeSec: 8,
        transcript: "You've reached Danny. Please leave a message after the tone.",
      }),
    );
    const [vm] = await db.select().from(schema.calls).where(eq(schema.calls.providerCallId, vmId));
    expect(vm?.outcome).toBe("no_answer");
    expect(vm?.connected).toBe(false);
    expect(vm?.transcript).toContain("leave a message");

    // A real two-sided conversation → call_connected / connected.
    const liveId = newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId: liveId,
        direction: "outbound",
        externalNumber: contactPhone,
        agentEmail: ownerEmail,
        talkTimeSec: 95,
        transcript: "Hey, my name is Danny.\nHi Danny, yes let's set up a demo.",
      }),
    );
    const [live] = await db
      .select()
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, liveId));
    expect(live?.outcome).toBe("call_connected");
    expect(live?.connected).toBe(true);
    expect(live?.transcript).toContain("set up a demo");

    // A mappable CloudTalk disposition still wins over the transcript.
    const dispId = newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId: dispId,
        direction: "outbound",
        externalNumber: contactPhone,
        agentEmail: ownerEmail,
        talkTimeSec: 120,
        outcome: "Meeting Booked",
        transcript: "You've reached voicemail, please leave a message.", // ignored; disposition wins
      }),
    );
    const [disp] = await db
      .select()
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, dispId));
    expect(disp?.outcome).toBe("meeting_booked");
    expect(disp?.connected).toBe(true);
  });

  it("(e) has no started time → falls back to receipt time, still logs", async () => {
    // Defensive: a body missing started_at falls back to receipt time. (The
    // call-ended event does carry started_at; this covers a body that omits it.)
    const callId = newId("ct");
    const before = Date.now();
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId,
        direction: "outbound",
        externalNumber: contactPhone,
        agentEmail: ownerEmail,
        talkTimeSec: 30,
        transcript: "Hi, thanks for taking my call. Sure, tell me more.",
      }),
    );
    const [row] = await db
      .select()
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, callId));
    expect(row?.startedAt).toBeInstanceOf(Date);
    expect(row!.startedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it("(f) a null/absent direction defaults to outbound, still logs (no dead-letter)", async () => {
    // Regression: CloudTalk posted a real, recorded call with `direction: null`,
    // which used to throw and dead-letter the delivery. It must now ingest with a
    // defaulted direction so the call (and its recording) is never lost.
    const callId = newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId,
        direction: null,
        externalNumber: contactPhone,
        agentEmail: ownerEmail,
        talkTimeSec: 29,
        recordingUrl: "https://my.cloudtalk.io/recording/nulldir.wav",
      }),
    );
    const [row] = await db
      .select()
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, callId));
    expect(row?.direction).toBe("outbound");
    expect(row?.recordingUrl).toBe("https://my.cloudtalk.io/recording/nulldir.wav");
  });

  it("(h) a missed-call event from an unknown number is inbound, unconnected, no_answer", async () => {
    // The row play C1 exists for. It must not inherit the dialer's outbound
    // default, and its outcome must come from the event rather than from a talk
    // time that an abandoned outbound dial shares.
    const callId = newId("ct");
    const res = await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId,
        event: "missed",
        externalNumber: "+27 82 555 9001", // nobody we know
        talkTimeSec: 0,
        startedAt: "2026-09-16T09:10:00.000Z",
      }),
    );
    expect(res.contactId).toBeNull();
    const [row] = await db
      .select()
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, callId));
    expect(row?.direction).toBe("inbound");
    expect(row?.connected).toBe(false);
    expect(row?.outcome).toBe("no_answer");
    // Match-only stands: an unknown number creates no contact and no timeline row.
    expect(row?.contactId).toBeNull();
    expect(row?.activityId).toBeNull();
  });

  it("(i) a missed event never overrides an explicit direction, and never files inbound as outbound", async () => {
    // An outbound dial that reached a voicemail box is still outbound — the
    // sender said so, and an explicit direction always wins over the default.
    const outbound = newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId: outbound,
        event: "voicemail",
        direction: "outbound",
        externalNumber: contactPhone,
        talkTimeSec: 0,
      }),
    );
    const [out] = await db
      .select()
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, outbound));
    expect(out?.direction).toBe("outbound");

    // And the pre-existing shape is untouched: no event, no direction, still
    // outbound — the dialer account's rule, which this play must not disturb.
    const legacy = newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, { callId: legacy, externalNumber: contactPhone, talkTimeSec: 0 }),
    );
    const [old] = await db
      .select()
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, legacy));
    expect(old?.direction).toBe("outbound");
  });

  it("(j) a voicemail's recording rides the existing transcription path", async () => {
    // The unanswered-call guard exists because CloudTalk hands out a recording
    // URL for every call and an unanswered one 404s behind it. A voicemail is
    // the exception the guard has to make: the caller recorded something, and
    // it is usually the only place they say their name.
    const callId = newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId,
        event: "voicemail",
        externalNumber: "+27 82 555 9002",
        voicemailUrl: "https://my.cloudtalk.io/vm/9002.mp3",
        talkTimeSec: 0,
      }),
    );
    const [row] = await db
      .select()
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, callId));
    expect(row?.direction).toBe("inbound");
    expect(row?.connected).toBe(false);
    // Stored as the call's recording, which is what puts it on the STT path.
    expect(row?.recordingUrl).toBe("https://my.cloudtalk.io/vm/9002.mp3");
    const [job] = await db
      .select({ kind: schema.jobOutbox.kind })
      .from(schema.jobOutbox)
      .where(eq(schema.jobOutbox.idempotencyKey, `call-transcribe:${row!.id}`));
    expect(job?.kind).toBe("call.transcribe");

    // A plain missed call with no voicemail queues nothing — the guard still holds.
    const bare = newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        callId: bare,
        event: "missed",
        externalNumber: "+27 82 555 9003",
        recordingUrl: "https://my.cloudtalk.io/rec/nothing-behind-it.mp3",
        talkTimeSec: 0,
      }),
    );
    const [bareRow] = await db
      .select({ id: schema.calls.id })
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, bare));
    const queued = await db
      .select({ id: schema.jobOutbox.id })
      .from(schema.jobOutbox)
      .where(eq(schema.jobOutbox.idempotencyKey, `call-transcribe:${bareRow!.id}`));
    expect(queued).toHaveLength(0);
  });

  it("(g) a failing delivery commits status=failed (not silently stuck on pending)", async () => {
    // Load-bearing part of the hardening: processDelivery records a failure on a
    // SEPARATE connection so it survives the job transaction's rollback (the
    // re-throw). A payload that fails schema (invalid direction) must leave the
    // delivery visibly `failed`, never reverting to `pending`.
    const deliveryId = newId("whd");
    await db.insert(schema.webhookDeliveries).values({
      id: deliveryId,
      source: "cloudtalk",
      idempotencyKey: `cloudtalk:${newId("ct")}`,
      payload: { callId: newId("ct"), direction: "sideways" }, // invalid enum → schema throws
    });
    await expect(
      db.transaction((tx) => processDelivery(tx, deliveryId)),
    ).rejects.toThrow();
    const [delivery] = await db
      .select({ status: schema.webhookDeliveries.status })
      .from(schema.webhookDeliveries)
      .where(eq(schema.webhookDeliveries.id, deliveryId));
    expect(delivery?.status).toBe("failed");
  });
});
