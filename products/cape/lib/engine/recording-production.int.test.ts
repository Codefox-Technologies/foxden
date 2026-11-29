import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, sql as dsql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { callFixture, account, e } from "@/lib/test/calls";
import { startFakeStt, type FakeStt } from "@/lib/test/fake-stt";
import { persistDelivery } from "@/lib/inbox/persist";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { dispatchRecordingStarts } from "@/lib/executor/cleanup";
import { importCompletedSegments } from "@/lib/recording/import";
import { synthWav } from "@/lib/recording/wav";
import { aiRunner } from "@/lib/ai/jobs";
import { transcribeHandler } from "@/lib/ai/transcribe";
import { groqGatewayAdapter } from "@/lib/ai/stt/groq";
import { renderInboundDocument } from "@/lib/driver/twilio/render";
import { DEFAULT_NOTICE_TEXT } from "@/lib/recording/notice";
import { recordingCapture, recordingDecision } from "@/lib/recording/capture";
import { sayBoundSeconds } from "./plan/voicemail";
import { applyPendingRecordingStatuses, ensureProfileB } from "./recording";

// Production keeps the provider's copies until a restore has been tried (`.env.prod.example`), which is what opens the
// A5 gate for AI on a box without off-box backups. This file is about production's path, so it does the same.
const keptCopies = vi.hoisted(() => { const was = process.env.CAPE_PROVIDER_RECORDING_DELETE; process.env.CAPE_PROVIDER_RECORDING_DELETE = "off"; return was; });
afterAll(() => { if (keptCopies === undefined) delete process.env.CAPE_PROVIDER_RECORDING_DELETE; else process.env.CAPE_PROVIDER_RECORDING_DELETE = keptCopies; });

/**
 * The production gap: the first live call (Twilio, int_hXfZwh7UXmCYFrqz) was not recorded — no
 * recording, no transcript, no summary — while Settings → Recording said "Recording on, kept 365 days" and Settings → AI had
 * transcription on. Recording a conversation was gated on an M0 experiment switch in the environment
 * (`CAPE_M0_RECORDING_EXPERIMENT=b`) that production may never set. A call is recorded iff the recording policy says
 * so: here, with nothing in the environment, the policy and the number on (their defaults), a caller confirmed in the
 * room is recorded under the instance driver's profile B, and the recording goes on to AI as Settings → AI says it will.
 */
let f: Awaited<ReturnType<typeof callFixture>>;
let admin: FakeStt, storageDir: string;
const RE = "RE" + "4".repeat(32);
const AGENT_CALL = "CA" + "9".repeat(32);
const beep = (t: number) => Math.floor(t * 2) % 2 === 0;
const tone = (hz: number, on: (t: number) => boolean) => (t: number) => (on(t) ? 0.4 * Math.sin(2 * Math.PI * hz * t) : 0);

async function recordingStatus(fields: Record<string, string>) {
  await persistDelivery({ driver: "twilio", eventType: "recording-status", stableKey: `recording-status|${account}|${fields.RecordingSid}|${fields.RecordingStatus}`,
    signatureVerified: true, verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
    rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: "CA" + "1".repeat(32), ...fields }).toString()),
    contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null });
  await applyPendingRecordingStatuses(f.worker.engine);
}

beforeAll(async () => { admin = await startFakeStt(); });
afterAll(async () => { await admin.close(); });
beforeEach(async () => {
  f = await callFixture();
  admin.reset();
  storageDir = await mkdtemp(path.join(tmpdir(), "cape-rec-prod-"));
  // The instance's declared profile B, as the database holds it.
  await ensureProfileB();
});

describe("production: a call is recorded iff the recording policy says so — no experiment switch", () => {
  it("an answered call, the policy and its number on: recorded once on the caller's own leg, imported, and transcribed", async () => {
    // Settings → AI: transcription on (through Codefox Admin's gateway, the only way Cape transcribes).
    await db.insert(schema.aiPolicies).values({ tenantId: f.tenantId, transcribe: true });
    const call = await f.customerCall();
    // Told first: the notice is the last thing the caller hears before the conference, in their committed document.
    expect(call.plan.prejoin).toEqual([{ kind: "say", text: DEFAULT_NOTICE_TEXT, seconds: sayBoundSeconds(DEFAULT_NOTICE_TEXT) }]);
    expect(renderInboundDocument(call.plan)).toContain(`<Say voice="Polly.Ayanda-Neural" language="en-ZA">${DEFAULT_NOTICE_TEXT}</Say><Dial `);
    // Planned as the caller is confirmed in the room, before any audio — with what they were told.
    const recorded = await db.select().from(schema.recordings);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ state: "planned", profileId: "twilio-b-customer-leg", interactionId: call.plan.interactionId,
      noticeRequirement: "spoken-before-join", noticeEvidence: [{ kind: "spoken-before-join", text: DEFAULT_NOTICE_TEXT }] });
    // The agent answers; the start goes once, on the caller's call, two channels.
    await f.answer(call, await f.agent("ann@example.com"), AGENT_CALL);
    const starts: string[] = [];
    await dispatchRecordingStarts(f.worker.engine, f.worker.gate, async ({ callSid, channels }) => { starts.push(`${callSid}/${channels}`); return { recordingSid: RE }; });
    await dispatchRecordingStarts(f.worker.engine, f.worker.gate, async () => { throw new Error("must never start twice"); });
    expect(starts).toEqual([`${call.callSid}/2`]);
    await recordingStatus({ RecordingSid: RE, RecordingStatus: "in-progress", RecordingStartTime: new Date().toUTCString() });
    await recordingStatus({ RecordingSid: RE, RecordingStatus: "completed", RecordingDuration: "4", RecordingChannels: "2" });
    expect((await db.select().from(schema.recordings))[0].state).toBe("stopped");

    // Recording complete → imported → its transcription queued in the import's own transaction.
    const wav = synthWav(4, [tone(1000, beep), tone(2000, t => !beep(t))]);
    await importCompletedSegments(f.worker.engine, { storageDir, downloadRecording: async () => ({ status: 200, body: wav }) });
    const [segment] = await db.select().from(schema.recordingSegments);
    expect(segment).toMatchObject({ importState: "imported", declaredChannels: 2 });
    expect((await db.select().from(schema.callAi).where(eq(schema.callAi.segmentId, segment.id)))[0])
      .toMatchObject({ state: "queued", interactionId: call.plan.interactionId });
    const [job] = await db.execute<{ kind: string; status: string }>(dsql`SELECT kind, status FROM job_outbox WHERE payload->>'segmentId' = ${segment.id}`);
    expect(job).toEqual({ kind: "ai.transcribe", status: "pending" });

    // The job runs beside the tick: each channel to the gateway's speech route, a two-lane transcript, the call ready.
    await aiRunner(f.worker.engine, { transcribe: transcribeHandler(f.worker.engine, { stt: groqGatewayAdapter({ origin: admin.url, secret: "g".repeat(40) }), storageDir }) },
      { workerId: "test-worker" }).pass(() => false);
    expect(admin.requests.map(r => [r.path, r.wav?.channels])).toEqual([["/api/llm/transcribe", 1], ["/api/llm/transcribe", 1]]);
    const [transcript] = await db.select().from(schema.transcripts).where(eq(schema.transcripts.segmentId, segment.id));
    expect(transcript.channels!.map(c => [c.channel, c.role])).toEqual([[1, "customer"], [2, "agent"]]);
    expect((await db.select().from(schema.callAi).where(eq(schema.callAi.segmentId, segment.id)))[0].state).toBe("ready");
  });
});

describe("production: what is not recorded, and why (0079)", () => {
  const notPlanned = async () => (await db.select().from(schema.callEvents)).filter(ev => ev.type === "recording.not_planned").map(ev => ev.payload);
  const joinNotice = async () => (await db.select().from(schema.callEvents)).filter(ev => ev.type === "inbound.plan_committed").map(ev => ev.payload.recordingNotice);

  it("Settings → Recording off: no notice, nothing planned, nothing sent", async () => {
    await db.insert(schema.recordingPolicies).values({ tenantId: f.tenantId, recordCalls: false, retentionDays: 365 });
    const call = await f.customerCall();
    expect(call.plan.prejoin).toEqual([]);
    expect(await db.select().from(schema.recordings)).toEqual([]);
    expect(await notPlanned()).toEqual([{ reason: "policy", profileId: "twilio-b-customer-leg", topology: "inbound-main-customer" }]);
    await dispatchRecordingStarts(f.worker.engine, f.worker.gate, async () => { throw new Error("nothing to start"); });
  });

  it("the number's own switch off: no notice, nothing planned", async () => {
    await db.update(schema.numbers).set({ recordCalls: false });
    const call = await f.customerCall();
    expect(call.plan.prejoin).toEqual([]);
    expect(await db.select().from(schema.recordings)).toEqual([]);
    expect(await notPlanned()).toEqual([{ reason: "number", profileId: "twilio-b-customer-leg", topology: "inbound-main-customer" }]);
  });

  it("the notice switched off by the manager: recorded, nobody told, and the recording says so", async () => {
    await db.insert(schema.recordingPolicies).values({ tenantId: f.tenantId, recordCalls: true, retentionDays: 365, notice: false });
    const call = await f.customerCall();
    expect(call.plan.prejoin).toEqual([]);
    expect(await joinNotice()).toEqual([null]);
    expect(await db.select().from(schema.recordings)).toMatchObject([{ state: "planned", noticeRequirement: "off-by-policy", noticeEvidence: [] }]);
  });

  it("the manager's own words are what the caller hears, and what the recording says they heard", async () => {
    await db.insert(schema.recordingPolicies).values({ tenantId: f.tenantId, recordCalls: true, retentionDays: 365, noticeText: "Codefox records its calls." });
    const call = await f.customerCall();
    expect(call.plan.prejoin).toEqual([{ kind: "say", text: "Codefox records its calls.", seconds: sayBoundSeconds("Codefox records its calls.") }]);
    expect(await db.select().from(schema.recordings)).toMatchObject([{ noticeEvidence: [{ kind: "spoken-before-join", text: "Codefox records its calls." }] }]);
  });

  it("a caller who was not told is not recorded: recording switched on between the queue join and the caller's arrival", async () => {
    await db.insert(schema.recordingPolicies).values({ tenantId: f.tenantId, recordCalls: false, retentionDays: 365 });
    const callSid = "CA" + "1".repeat(32);
    const reply = await f.incoming(callSid);
    if (reply.status !== "planned") throw new Error(reply.status);
    expect(reply.plan.prejoin).toEqual([]);
    await db.update(schema.recordingPolicies).set({ recordCalls: true });
    await f.conferenceEvent({ FriendlyName: reply.plan.mediaSessionId, CallSid: callSid, ParticipantLabel: reply.plan.legId, StatusCallbackEvent: "participant-join" });
    expect(await db.select().from(schema.recordings)).toEqual([]);
    expect(await notPlanned()).toEqual([{ reason: "notice_not_given", profileId: "twilio-b-customer-leg", topology: "inbound-main-customer" }]);
  });

  it("no evidence for the line's profile (RP-1): nothing recorded and nobody told", async () => {
    await db.delete(schema.recordingProfiles);
    const call = await f.customerCall();
    expect(call.plan.prejoin).toEqual([]);
    expect(await db.select().from(schema.recordings)).toEqual([]);
    expect(await notPlanned()).toEqual([{ reason: "profile_unproven", profileId: "twilio-b-customer-leg", topology: "inbound-main-customer" }]);
  });

  it("Twilio outbound is declared (the founder's ruling of 20 Oct 2026 accepts its 9/9): recorded with no spoken notice, and Admin says so", async () => {
    expect(await recordingDecision(db, f.tenantId, "num_calls", "outbound-main-customer")).toMatchObject({ records: true, notice: null });
    expect(await recordingDecision(db, f.tenantId, "num_calls", "inbound-main-customer")).toMatchObject({ records: true, notice: DEFAULT_NOTICE_TEXT });
    expect(await recordingCapture(db, f.tenantId)).toEqual({ driver: "twilio", profileId: "twilio-b-customer-leg", recordCalls: true,
      inbound: true, outbound: true, proven: { inbound: true, outbound: true }, notice: DEFAULT_NOTICE_TEXT });
  });

  it("a profile proven for inbound only records inbound calls and refuses outbound ones (RP-1 per topology)", async () => {
    await db.update(schema.recordingProfiles).set({ topologies: ["inbound-main-customer"] });
    expect(await recordingDecision(db, f.tenantId, "num_calls", "outbound-main-customer")).toMatchObject({ records: false, reason: "profile_unproven" });
    expect(await recordingCapture(db, f.tenantId)).toMatchObject({ inbound: true, outbound: false, proven: { inbound: true, outbound: false } });
  });
});
