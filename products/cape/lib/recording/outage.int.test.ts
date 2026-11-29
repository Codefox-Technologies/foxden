import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { callEvents, interactions, legs } from "@/lib/db/schema/engine";
import { recordingSegments, recordings } from "@/lib/db/schema/recordings";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { persistDelivery, resetWebhookConnection } from "@/lib/inbox/persist";
import { correlateInbox } from "@/lib/engine/observe";
import { configureVoicemail } from "@/lib/engine/voicemail";
import { applyPendingRecordingStatuses } from "@/lib/engine/recording";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { workerFixture } from "@/lib/test/worker";
import { normalizeCallStatusReceipt } from "@/lib/driver/twilio/call-observation";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { listWorklist } from "@/lib/worklist/query";
import { importCompletedSegments } from "./import";
import { importOutageVoicemails, OUTAGE_CALLS_PER_NUMBER } from "./outage";
import { twilioOutageListing, type OutageProvider, type ProviderCall, type ProviderRecording } from "@/lib/driver/twilio/outage";
import { synthWav } from "./wav";
import { twilioImportConfig } from "@/lib/test/twilio";

const e = env();
const account = e.TWILIO_ACCOUNT_SID!;
const OURS = "+27100000001", CALLER = "+27825550199";
const CA = "CA" + "5".repeat(32), RE = "RE" + "6".repeat(32);
let worker: Awaited<ReturnType<typeof workerFixture>>;

function fakeTwilio(calls: ProviderCall[], recordingsByCall: Record<string, ProviderRecording[]>) {
  const asked: Array<{ to: string; startedAfter: Date; limit: number }> = [];
  const provider: OutageProvider = { accountSid: account,
    listCalls: async args => { asked.push(args); return calls.filter(c => c.to === args.to); },
    listRecordings: async callSid => recordingsByCall[callSid] ?? [] };
  return { provider: twilioOutageListing(provider), asked };
}
const call = (over: Partial<ProviderCall> = {}): ProviderCall => ({ sid: CA, to: OURS, from: CALLER, status: "completed",
  startTime: new Date("2026-09-28T09:00:00Z"), endTime: new Date("2026-09-28T09:01:00Z"), ...over });
const rec = (over: Partial<ProviderRecording> = {}): ProviderRecording => ({ sid: RE, callSid: CA, source: "RecordVerb", channels: 1,
  durationSeconds: 9, status: "completed", startTime: new Date("2026-09-28T09:00:12Z"), ...over });
async function incoming(callSid = CA) {
  const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null, signatureVerified: true,
    verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
    contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
    rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: callSid, To: OURS, From: CALLER, Direction: "inbound" }).toString()) });
  return worker.plan(r.inboxId);
}

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); worker = await workerFixture();
  configureVoicemail(e.BASE_URL);
  await db.insert(tenants).values({ id: "tnt_out", name: "Codefox" });
  await db.insert(clients).values({ id: "cli_out", tenantId: "tnt_out", name: "Codefox" });
  await db.insert(numbers).values({ id: "num_out", e164: OURS, tenantId: "tnt_out", clientId: "cli_out", label: "Codefox line" });
});

describe("VM-1 / GA-1 / BT-21: voicemails recorded while we were down", () => {
  it("imports a fallback voicemail on recovery as an outage item, by late fact, once", async () => {
    const { provider, asked } = fakeTwilio([call()], { [CA]: [rec()] });
    expect(await importOutageVoicemails(worker.engine, provider, { lookbackHours: 24 })).toMatchObject({ outageImported: 1, recovered: 0 });
    // Bounded: our number only, a 24 h window, a page cap.
    expect(asked).toEqual([{ to: OURS, startedAfter: expect.any(Date), limit: OUTAGE_CALLS_PER_NUMBER }]);
    expect(Date.now() - asked[0].startedAfter.getTime()).toBeGreaterThan(23.9 * 3_600_000);
    const [i] = await db.select().from(interactions);
    expect(i).toMatchObject({ state: "closed", outcome: "voicemail", tenantId: "tnt_out" });
    expect(i.startedAt.toISOString()).toBe("2026-09-28T09:00:00.000Z"); // the provider's start, not ours
    const items = (await listWorklist("tnt_out")).items;
    expect(items).toEqual([expect.objectContaining({ kind: "voicemail", reason: "outage", callerNumber: CALLER, numberLabel: "Codefox line",
      voicemail: expect.objectContaining({ durationMs: 9000, importState: "pending" }) })]);
    const types = (await db.select().from(callEvents)).map(ev => ev.type);
    expect(types).toEqual(expect.arrayContaining(["voicemail.outage_imported", "alert.raised", "voicemail.recorded", "interaction.outcome_recorded"]));
    // Idempotent on the recording's binding.
    expect(await importOutageVoicemails(worker.engine, provider, { lookbackHours: 24 })).toMatchObject({ outageImported: 0, recovered: 0 });
    expect(await db.select().from(interactions)).toHaveLength(1);
    // And the import honours the profile's ONE channel (RC-5, RD-1).
    const urls: string[] = [];
    await importCompletedSegments(worker.engine, twilioImportConfig({ apiKeySid: "SK", apiKeySecret: "s", storageDir: await mkdtemp(path.join(tmpdir(), "cape-out-")),
      download: async url => { urls.push(url); return { status: 200, body: synthWav(9, [t => 0.2 * Math.sin(2 * Math.PI * 300 * t)]) }; }  }));
    expect(urls).toEqual([`https://api.twilio.com/2010-04-01/Accounts/${account}/Recordings/${RE}.wav?RequestedChannels=1`]);
    expect((await db.select().from(recordingSegments))[0].importState).toBe("imported");
  });

  it("amends the interaction our plan committed when its response never reached Twilio", async () => {
    await staffTenant("tnt_out");
    const planned = await incoming();
    expect(planned.status).toBe("planned");
    const { provider } = fakeTwilio([call()], { [CA]: [rec()] });
    await importOutageVoicemails(worker.engine, provider, { lookbackHours: 24 });
    const all = await db.select().from(interactions);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ state: "closed", outcome: "voicemail" });
    expect((await listWorklist("tnt_out")).items).toEqual([expect.objectContaining({ kind: "voicemail", reason: "outage" })]);
  });

  it("recovers our own <Record> whose callback was lost onto its planned segment — not an outage", async () => {
    await db.insert(calendars).values({ id: "cal_out", tenantId: "tnt_out", name: "C", timeZone: "Africa/Johannesburg", weekly: [], holidaySet: null });
    const [today] = await sql<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS d`;
    await db.insert(calendarDays).values({ id: "cdy_out", calendarId: "cal_out", date: today.d, kind: "closed" });
    const answered = await incoming();
    if (answered.status !== "voicemail") throw new Error(answered.status);
    const r = await persistDelivery({ driver: "twilio", eventType: "call-status", stableKey: null, signatureVerified: true,
      verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
      contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
      rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: CA, CallStatus: "completed", SequenceNumber: "4" }).toString()) });
    await normalizeCallStatusReceipt(r.inboxId, account);
    await correlateInbox(worker.engine);
    expect((await listWorklist("tnt_out")).items).toEqual([expect.objectContaining({ kind: "missed", reason: "closed-hours" })]);
    const { provider } = fakeTwilio([call()], { [CA]: [rec()] });
    expect(await importOutageVoicemails(worker.engine, provider, { lookbackHours: 24 })).toMatchObject({ recovered: 1, outageImported: 0 });
    expect((await db.select().from(recordings))).toHaveLength(1);
    expect((await listWorklist("tnt_out")).items).toEqual([expect.objectContaining({ kind: "voicemail", reason: "closed-hours",
      voicemail: expect.objectContaining({ segmentId: answered.plan.segmentId, durationMs: 9000 }) })]);
    expect((await db.select().from(interactions))[0].outcome).toBe("voicemail");
  });

  async function closedHoursAnswer() {
    await db.insert(calendars).values({ id: "cal_out", tenantId: "tnt_out", name: "C", timeZone: "Africa/Johannesburg", weekly: [], holidaySet: null });
    const [today] = await sql<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS d`;
    await db.insert(calendarDays).values({ id: "cdy_out", calendarId: "cal_out", date: today.d, kind: "closed" });
    const answered = await incoming();
    if (answered.status !== "voicemail") throw new Error(answered.status);
    return answered;
  }
  /** Our `<Record>`'s `in-progress` callback: it binds the SID to the segment. */
  async function recordingInProgress(segmentId: string) {
    await persistDelivery({ driver: "twilio", eventType: "recording-status", stableKey: `recording-status|${account}|${RE}|in-progress`, signatureVerified: true,
      verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
      contentType: "application/x-www-form-urlencoded", url: `${e.BASE_URL}/api/voice/recording-status?segment=${segmentId}`, headers: {}, idempotencyToken: null,
      rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: CA, RecordingSid: RE, RecordingStatus: "in-progress" }).toString()) });
    await applyPendingRecordingStatuses(worker.engine);
  }
  async function callCompleted() {
    const r = await persistDelivery({ driver: "twilio", eventType: "call-status", stableKey: null, signatureVerified: true,
      verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
      contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
      rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: CA, CallStatus: "completed", SequenceNumber: "4" }).toString()) });
    await normalizeCallStatusReceipt(r.inboxId, account);
    await correlateInbox(worker.engine);
  }

  it("recovers a bound voicemail whose completed callback was lost: the binding is identity, not proof of completion (DB A1)", async () => {
    const answered = await closedHoursAnswer();
    await recordingInProgress(answered.plan.segmentId);
    expect((await db.select().from(recordings))[0].state).toBe("capturing");
    await callCompleted();
    expect((await listWorklist("tnt_out")).items).toEqual([expect.objectContaining({ kind: "missed", reason: "closed-hours" })]);
    const { provider } = fakeTwilio([call()], { [CA]: [rec()] });
    expect(await importOutageVoicemails(worker.engine, provider, { lookbackHours: 24 })).toMatchObject({ recovered: 1, outageImported: 0 });
    expect(await db.select().from(recordings)).toEqual([expect.objectContaining({ state: "stopped" })]);
    expect((await db.select().from(recordingSegments))[0]).toMatchObject({ captureStopBoundary: "call-ended", durationMs: 9000 });
    expect((await listWorklist("tnt_out")).items).toEqual([expect.objectContaining({ kind: "voicemail", reason: "closed-hours",
      voicemail: expect.objectContaining({ segmentId: answered.plan.segmentId, durationMs: 9000 }) })]);
    // Applied once: the next pass skips it and writes nothing.
    const before = (await db.select().from(callEvents)).length;
    expect(await importOutageVoicemails(worker.engine, provider, { lookbackHours: 24 })).toMatchObject({ recovered: 0, outageImported: 0 });
    expect((await db.select().from(callEvents)).length).toBe(before);
  });

  for (const bound of [false, true]) it(`recovery of our own voicemail closes the call the provider says ended${bound ? " (SID already bound)" : ""} (DB A2)`, async () => {
    // Answer committed and delivered, then we went down: neither the recording's
    // completion nor the call's end ever reached the inbox.
    const answered = await closedHoursAnswer();
    if (bound) await recordingInProgress(answered.plan.segmentId);
    expect((await db.select().from(interactions))[0].state).toBe("live");
    const { provider } = fakeTwilio([call()], { [CA]: [rec()] });
    expect(await importOutageVoicemails(worker.engine, provider, { lookbackHours: 24 })).toMatchObject({ recovered: 1, outageImported: 0 });
    const [i] = await db.select().from(interactions);
    expect(i).toMatchObject({ state: "closed", outcome: "voicemail" });
    expect(i.closedAt?.toISOString()).toBe("2026-09-28T09:01:00.000Z"); // the provider's end time
    expect((await db.select().from(legs)).filter(l => l.role === "customer")).toEqual([expect.objectContaining({ state: "ended" })]);
    expect((await db.select().from(callEvents)).filter(ev => ev.type === "interaction.closed").map(ev => ev.payload))
      .toEqual([expect.objectContaining({ reason: "provider_call_completed" })]);
    expect((await listWorklist("tnt_out")).items).toEqual([expect.objectContaining({ kind: "voicemail", reason: "closed-hours",
      voicemail: expect.objectContaining({ segmentId: answered.plan.segmentId }) })]);
    // The late call-status callback, if it ever arrives, changes nothing.
    await callCompleted();
    expect((await db.select().from(callEvents)).filter(ev => ev.type === "interaction.closed")).toHaveLength(1);
  });

  it("leaves profile-B recordings, live calls and other numbers' calls alone", async () => {
    const other = "CA" + "7".repeat(32), live = "CA" + "8".repeat(32);
    const { provider } = fakeTwilio([call(), call({ sid: live, status: "in-progress" }), call({ sid: other, to: "+27100000009" })], {
      [CA]: [rec({ source: "StartCallRecordingAPI", channels: 2 }), rec({ sid: "RE" + "9".repeat(32), status: "processing" })],
      [live]: [rec({ sid: "RE" + "a".repeat(32), callSid: live })], [other]: [rec({ sid: "RE" + "b".repeat(32), callSid: other })] });
    expect(await importOutageVoicemails(worker.engine, provider, { lookbackHours: 24 })).toEqual({ callsSeen: 1, recordingsSeen: 0, recovered: 0, outageImported: 0, callsKnown: 0, capped: [] });
    expect(await db.select().from(interactions)).toEqual([]);
  });
});
