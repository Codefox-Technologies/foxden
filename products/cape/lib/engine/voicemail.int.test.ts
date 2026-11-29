import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { admissions, callEvents, interactions, joinTokens, legs } from "@/lib/db/schema/engine";
import { commandSubmissions, commands, operations } from "@/lib/db/schema/executor";
import { queueVisits, worklistItems } from "@/lib/db/schema/never-stranded";
import { recordingSegments } from "@/lib/db/schema/recordings";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { listOffers } from "@/lib/agent/session";
import { dispatchRedirects } from "@/lib/executor/cleanup";
import { reconcileUncertain } from "@/lib/executor/reconcile";
import type { ProviderReads } from "@/lib/driver/types";
import { persistDelivery, resetWebhookConnection } from "@/lib/inbox/persist";
import { importCompletedSegments } from "@/lib/recording/import";
import { synthWav } from "@/lib/recording/wav";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { workerFixture } from "@/lib/test/worker";
import { normalizeCallStatusReceipt } from "@/lib/driver/twilio/call-observation";
import { normalizeConferenceReceipt } from "@/lib/driver/twilio/conference-observation";
import { redactAgentJoin } from "@/lib/driver/twilio/agent-join-receipt";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { acceptService, agentJoinService } from "@/lib/worker/service";
import { claimSession } from "./agent";
import { correlateInbox } from "./observe";
import { applyPendingRecordingStatuses } from "./recording";
import { configureVoicemail, sweepQueueVisits } from "./voicemail";
import { sweepDeadlines } from "./deadlines";
import { listWorklist } from "@/lib/worklist/query";
import { changeWorklistItem } from "./worklist";
import { renderVoicemailDocument } from "@/lib/driver/twilio/render";
import { twilioImportConfig } from "@/lib/test/twilio";

const e = env();
const account = e.TWILIO_ACCOUNT_SID!;
const address = "+27100000001";
const CALLER = "+27825550123";
const CA = "CA" + "1".repeat(32);
const AGENT_CA = "CA" + "9".repeat(32);
const app = "AP" + "7".repeat(32);
let worker: Awaited<ReturnType<typeof workerFixture>>;
const verified = () => verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form");

async function incoming(callSid = CA, from = CALLER) {
  const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null, signatureVerified: true,
    verification: verified(), receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
    rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: callSid, To: address, From: from, Direction: "inbound" }).toString()) });
  return worker.plan(r.inboxId);
}
async function conference(fields: Record<string, string>) {
  const r = await persistDelivery({ driver: "twilio", eventType: "conference-status", stableKey: null, signatureVerified: true, verification: verified(),
    receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
    rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, ConferenceSid: "CF" + "2".repeat(32), ...fields }).toString()) });
  await normalizeConferenceReceipt(r.inboxId, account);
  await correlateInbox(worker.engine);
}
async function callEnded(callSid = CA, status = "completed", seq = "9") {
  const r = await persistDelivery({ driver: "twilio", eventType: "call-status", stableKey: null, signatureVerified: true, verification: verified(),
    receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
    rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: callSid, CallStatus: status, SequenceNumber: seq }).toString()) });
  await normalizeCallStatusReceipt(r.inboxId, account);
  await correlateInbox(worker.engine);
}
/** Exactly the callback our `<Record>` asks for: the URL names the segment. */
async function recordingStatus(segmentId: string, fields: Record<string, string>, callSid = CA) {
  await persistDelivery({ driver: "twilio", eventType: "recording-status", stableKey: `recording-status|${account}|${fields.RecordingSid}|${fields.RecordingStatus}`,
    signatureVerified: true, verification: verified(), receivedAt: new Date(), contentType: "application/x-www-form-urlencoded",
    url: `${e.BASE_URL}/api/voice/recording-status?segment=${segmentId}`, headers: {}, idempotencyToken: null,
    rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: callSid, ...fields }).toString()) });
  await applyPendingRecordingStatuses(worker.engine);
}
const RE = "RE" + "4".repeat(32);
async function leaveVoicemail(segmentId: string, seconds = 7, callSid = CA) {
  await recordingStatus(segmentId, { RecordingSid: RE, RecordingStatus: "in-progress" }, callSid);
  await recordingStatus(segmentId, { RecordingSid: RE, RecordingStatus: "completed", RecordingDuration: String(seconds), RecordingChannels: "1", RecordingSource: "RecordVerb" }, callSid);
}
async function events(type?: string) {
  const rows = await db.select().from(callEvents).orderBy(callEvents.logPosition);
  return type ? rows.filter(r => r.type === type) : rows;
}
async function forceCalendar(kind: "closed" | "open") {
  const [today] = await sql<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS d`;
  await db.insert(calendarDays).values({ id: "cdy_force", calendarId: "cal_vm", date: today.d, kind, reason: "test" });
}
/** A queued caller Twilio has confirmed in the room. */
async function queued(callSid = CA) {
  const reply = await incoming(callSid);
  if (reply.status !== "planned") throw new Error(`expected the queue, got ${reply.status}`);
  await conference({ FriendlyName: reply.plan.mediaSessionId, CallSid: callSid, ParticipantLabel: reply.plan.legId,
    StatusCallbackEvent: "participant-join", SequenceNumber: "1" });
  return reply;
}
/** Move the visit's clock: entered `seconds` ago (and the accept with it, keeping their offset). */
async function enteredAgo(interactionId: string, seconds: number) {
  await sql`UPDATE queue_visits SET accepted_at = accepted_at + ((clock_timestamp() - ${seconds} * interval '1 second') - entered_at),
    entered_at = clock_timestamp() - ${seconds} * interval '1 second' WHERE interaction_id = ${interactionId}`;
}
async function worklist() { return (await listWorklist("tnt_vm", "open")).items; }

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); worker = await workerFixture();
  configureVoicemail(e.BASE_URL);
  await db.insert(tenants).values({ id: "tnt_vm", name: "Codefox" });
  await db.insert(clients).values({ id: "cli_vm", tenantId: "tnt_vm", name: "Codefox" });
  await db.insert(numbers).values({ id: "num_vm", e164: address, tenantId: "tnt_vm", clientId: "cli_vm", label: "Codefox line" });
  await db.insert(calendars).values({ id: "cal_vm", tenantId: "tnt_vm", name: "Codefox", timeZone: "Africa/Johannesburg",
    weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" });
});

describe("00 §2.4 closed hours (CH-1)", () => {
  it("reads the closed message in the voice of the tenant's home country (26 Nov 2026): a UK tenant hears Amy in en-GB", async () => {
    await sql`INSERT INTO outbound_settings (tenant_id, countries, purposes, home_country) VALUES ('tnt_vm', '["GB"]', '{"agent":[],"lead":[]}', 'GB')`;
    await forceCalendar("closed");
    const reply = await incoming();
    if (reply.status !== "voicemail") throw new Error(reply.status);
    expect(reply.plan.prompt.language).toBe("en-GB");
    expect(renderVoicemailDocument(reply.plan)).toContain("<Say voice=\"Polly.Amy-Neural\" language=\"en-GB\">Thank you for calling. We are closed right now.");
  });
  it("answers with the closed message then a mono <Record>, records voicemail + a worklist item, and imports one channel", async () => {
    await staffTenant("tnt_vm"); // closed wins over staffed
    await forceCalendar("closed");
    const reply = await incoming();
    if (reply.status !== "voicemail") throw new Error(reply.status);
    const doc = renderVoicemailDocument(reply.plan);
    expect(doc).toContain("<Say voice=\"Polly.Ayanda-Neural\" language=\"en-ZA\">Thank you for calling. We are closed right now.");
    expect(doc).toContain(`recordingStatusCallback="${e.BASE_URL}/api/voice/recording-status?segment=${reply.plan.segmentId}"`);
    expect(doc).toContain(`action="${e.BASE_URL}/api/voice/voicemail-done"`);
    expect(doc).toMatch(/<Record maxLength="120" timeout="5" playBeep="true"[^>]*\/><Hangup\/><\/Response>$/);
    expect(doc).not.toMatch(/Dial|Conference|recordingChannels/);
    const [command] = await db.select().from(commands).where(eq(commands.id, reply.commandId));
    expect(command).toMatchObject({ state: "submitted", effectClass: "irreversible-external" });
    expect(command.desiredEffect.kind).toBe("voicemail.answer");
    const [plan] = await events("inbound.plan_committed");
    expect(plan.payload).toMatchObject({ treatment: "voicemail", treatmentReason: "closed-hours", numberId: "num_vm",
      calendar: expect.objectContaining({ open: false, basis: "declared-closed" }) });
    expect(await db.select().from(queueVisits)).toEqual([]);

    await leaveVoicemail(reply.plan.segmentId);
    expect((await db.select().from(operations).where(eq(operations.id, reply.plan.operationId)))[0].state).toBe("effected");
    expect(await events("voicemail.recorded")).toHaveLength(1);
    await callEnded();
    const [i] = await db.select().from(interactions);
    expect(i).toMatchObject({ state: "closed", outcome: "voicemail" });
    expect((await db.select().from(legs))[0].endCause).toBe("voicemail-completed");
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "voicemail", reason: "closed-hours", interactionId: i.id,
      numberLabel: "Codefox line", clientLabel: "Codefox", callerNumber: CALLER, state: "open", claimedBy: null,
      voicemail: { segmentId: reply.plan.segmentId, durationMs: 7000, importState: "pending" } })]);

    // RC-5 / RD-1: the import asks for ONE channel and accepts a mono file under profile V.
    const asked: string[] = [];
    await importCompletedSegments(worker.engine, twilioImportConfig({ apiKeySid: "SK", apiKeySecret: "s", storageDir: await mkdtemp(path.join(tmpdir(), "cape-vm-")),
      download: async url => { asked.push(url); return { status: 200, body: synthWav(7, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)]) }; }  }));
    expect(asked).toEqual([`https://api.twilio.com/2010-04-01/Accounts/${account}/Recordings/${RE}.wav?RequestedChannels=1`]);
    expect((await db.select().from(recordingSegments))[0]).toMatchObject({ importState: "imported", declaredChannels: 1 });
    expect((await worklist())[0].voicemail).toMatchObject({ importState: "imported" });
  });

  // Review E1 C5: Twilio's duration is exact, so the ±1 s bound holds in BOTH directions (Telnyx's is an upper bound only).
  it.each([[7, "imported"], [6.2, "imported"], [7.8, "imported"], [5, "failed"], [9, "failed"]] as const)(
    "a %s s Twilio WAV for a 7 s recording is %s", async (seconds, state) => {
      await forceCalendar("closed");
      const reply = await incoming();
      if (reply.status !== "voicemail") throw new Error(reply.status);
      await leaveVoicemail(reply.plan.segmentId, 7);
      await importCompletedSegments(worker.engine, { ...twilioImportConfig({ apiKeySid: "SK", apiKeySecret: "s", storageDir: await mkdtemp(path.join(tmpdir(), "cape-vm-")),
        download: async () => ({ status: 200, body: synthWav(seconds, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)]) }) }), attempts: 1 }); // a refusal is final at once here
      expect((await db.select().from(recordingSegments))[0].importState).toBe(state);
    });

  it("0080: the longest message is the tenant's, stamped into the plan the carrier runs", async () => {
    await db.update(tenants).set({ voicemailMaxSeconds: 240 }).where(eq(tenants.id, "tnt_vm"));
    await forceCalendar("closed");
    const reply = await incoming();
    if (reply.status !== "voicemail") throw new Error(reply.status);
    expect(reply.plan.record).toMatchObject({ maxLength: 240, timeout: 5 });
    expect(reply.plan.boundSeconds).toBe(reply.plan.prompt.boundSeconds + 240 + 5);
    expect(renderVoicemailDocument(reply.plan)).toMatch(/<Record maxLength="240" timeout="5"/);
    const [planned] = await events("voicemail.planned");
    expect(planned.payload).toMatchObject({ boundSeconds: reply.plan.boundSeconds });
  });

  it("a caller who leaves during the closed message is `closed-hours`, a missed-call item", async () => {
    await forceCalendar("closed");
    const reply = await incoming();
    expect(reply.status).toBe("voicemail");
    await callEnded();
    expect((await db.select().from(interactions))[0].outcome).toBe("closed-hours");
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "missed", reason: "closed-hours", voicemail: null })]);
  });

  it("a recording that completes after the call ended amends the record (late fact) rather than being lost", async () => {
    await forceCalendar("closed");
    const reply = await incoming();
    if (reply.status !== "voicemail") throw new Error(reply.status);
    await callEnded();
    expect((await db.select().from(interactions))[0].outcome).toBe("closed-hours");
    await leaveVoicemail(reply.plan.segmentId, 5);
    expect((await db.select().from(interactions))[0].outcome).toBe("voicemail");
    expect(await events("interaction.outcome_amended")).toHaveLength(1);
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "voicemail", reason: "closed-hours" })]);
  });
});

describe("00 §2.4 nobody logged in (MW-2)", () => {
  it("goes straight to voicemail flagged no-agents when no console is present", async () => {
    // A console that last polled a minute ago is not present.
    await staffTenant("tnt_vm");
    await sql`UPDATE agent_sessions SET last_heartbeat_at = clock_timestamp() - interval '60 seconds'`;
    await forceCalendar("open");
    const reply = await incoming();
    if (reply.status !== "voicemail") throw new Error(reply.status);
    expect(reply.plan.reason).toBe("no-agents");
    expect(renderVoicemailDocument(reply.plan)).toContain("Nobody is available");
    await leaveVoicemail(reply.plan.segmentId);
    await callEnded();
    expect((await db.select().from(interactions))[0].outcome).toBe("voicemail");
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "voicemail", reason: "no-agents" })]);
  });

  it("without a message it is `rejected` (empty-queue refusal), a missed item flagged no-agents", async () => {
    await forceCalendar("open");
    expect((await incoming()).status).toBe("voicemail");
    await callEnded();
    expect((await db.select().from(interactions))[0].outcome).toBe("rejected");
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "missed", reason: "no-agents" })]);
  });

  it("an agent on a call, or in wrap-up, still staffs the line", async () => {
    await forceCalendar("open");
    await staffTenant("tnt_vm");
    await sql`UPDATE agent_sessions SET last_heartbeat_at = clock_timestamp() - interval '10 minutes'`;
    const [session] = await sql<{ id: string }[]>`SELECT id FROM agent_sessions`;
    await sql`INSERT INTO interactions (id, tenant_id, client_id, direction, state, closed_at) VALUES ('int_wrapupxxxxxxxxxx', 'tnt_vm', 'cli_vm', 'inbound', 'closed', clock_timestamp() - interval '1 minute')`;
    await sql`INSERT INTO legs (id, interaction_id, tenant_id, role, state, agent_session_id, agent_session_generation) VALUES ('leg_wrapupxxxxxxxxxx', 'int_wrapupxxxxxxxxxx', 'tnt_vm', 'agent', 'ended', ${session.id}, 1)`;
    expect((await incoming()).status).toBe("planned");
  });

  it("0080: the tenant's wrap-up window, not a constant, decides how long a call that ended keeps the line staffed", async () => {
    await forceCalendar("open");
    await staffTenant("tnt_vm");
    await sql`UPDATE agent_sessions SET last_heartbeat_at = clock_timestamp() - interval '10 minutes'`;
    const [session] = await sql<{ id: string }[]>`SELECT id FROM agent_sessions`;
    await sql`INSERT INTO interactions (id, tenant_id, client_id, direction, state, closed_at) VALUES ('int_wrapupxxxxxxxxxx', 'tnt_vm', 'cli_vm', 'inbound', 'closed', clock_timestamp() - interval '4 minutes')`;
    await sql`INSERT INTO legs (id, interaction_id, tenant_id, role, state, agent_session_id, agent_session_generation) VALUES ('leg_wrapupxxxxxxxxxx', 'int_wrapupxxxxxxxxxx', 'tnt_vm', 'agent', 'ended', ${session.id}, 1)`;
    // Two minutes of wrap-up: a call that ended four minutes ago no longer staffs the line.
    await db.update(tenants).set({ wrapupSeconds: 120 }).where(eq(tenants.id, "tnt_vm"));
    const reply = await incoming();
    expect([reply.status, reply.status === "voicemail" && reply.plan.reason]).toEqual(["voicemail", "no-agents"]);
    // The default five minutes: it still does.
    await db.update(tenants).set({ wrapupSeconds: 300 }).where(eq(tenants.id, "tnt_vm"));
    expect((await incoming("CA" + "5".repeat(32))).status).toBe("planned");
  });
});

describe("00 §2.4 max wait (MW-1, MW-6)", () => {
  beforeEach(async () => { await forceCalendar("open"); await staffTenant("tnt_vm"); });
  const redirects: Array<{ callSid: string; twiml: string }> = [];
  const send = async (x: { callSid: string; twiml: string }) => { redirects.push(x); };
  beforeEach(() => { redirects.length = 0; });

  it("a caller who reaches 120 s leaves the queue timed-out and is redirected to voicemail exactly once", async () => {
    const call = await queued();
    const [visit] = await db.select().from(queueVisits);
    expect(visit).toMatchObject({ state: "waiting", maxWaitSeconds: 120, maxWaitSource: "queue", interactionId: call.plan.interactionId });
    await enteredAgo(call.plan.interactionId, 119);
    await sweepQueueVisits(worker.engine);
    expect((await db.select().from(queueVisits))[0].state).toBe("waiting");
    expect(await listOffers("tnt_vm")).toHaveLength(1);
    await enteredAgo(call.plan.interactionId, 120.2);
    expect(await listOffers("tnt_vm")).toEqual([]); // no offer at or after max wait
    await sweepQueueVisits(worker.engine);
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "timed-out", next: "voicemail", redirectAttempts: 1 });
    const [left] = await events("queue.left");
    expect(left.payload).toMatchObject({ exitReason: "timed-out", next: "voicemail", graceApplied: false });
    await dispatchRedirects(worker.engine, worker.gate, send);
    await dispatchRedirects(worker.engine, worker.gate, async () => { throw new Error("must never redirect twice"); });
    await sweepQueueVisits(worker.engine);
    expect(redirects).toHaveLength(1);
    expect(redirects[0].callSid).toBe(CA);
    expect(redirects[0].twiml).toContain("Sorry to keep you waiting");
    const [redirect] = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect");
    expect(redirect).toMatchObject({ state: "accepted", effectClass: "irreversible-external", conflictClass: "last-writer-unsafe" });
    // Twilio: the caller's member left the room by our API update, and the room ended (the customer ends it on exit).
    await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: CA, ParticipantLabel: call.plan.legId,
      StatusCallbackEvent: "participant-leave", ReasonParticipantLeft: "participant_updated_via_api", SequenceNumber: "2" });
    await conference({ FriendlyName: call.plan.mediaSessionId, StatusCallbackEvent: "conference-end", SequenceNumber: "3" });
    expect((await db.select().from(interactions))[0].state).toBe("live"); // the caller is in voicemail, not gone
    expect((await db.select().from(operations).where(eq(operations.id, redirect.operationId)))[0].state).toBe("effected");
    await leaveVoicemail(String(redirect.desiredEffect.segmentId));
    await callEnded();
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed", outcome: "voicemail" });
    expect((await db.select().from(legs))[0].endCause).toBe("timed-out");
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "voicemail", reason: "timed-out" })]);
    expect(await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, redirect.id))).toHaveLength(1);
  });

  it("0080: the max-wait redirect's voicemail takes the tenant's longest message too", async () => {
    await db.update(tenants).set({ voicemailMaxSeconds: 300 }).where(eq(tenants.id, "tnt_vm"));
    const call = await queued();
    await enteredAgo(call.plan.interactionId, 121);
    await sweepQueueVisits(worker.engine);
    await dispatchRedirects(worker.engine, worker.gate, send);
    expect(redirects).toHaveLength(1);
    expect(redirects[0].twiml).toMatch(/<Record maxLength="300" timeout="5"/);
  });

  it("a caller who hangs up during the voicemail prompt is `timed-out` with end cause timed-out", async () => {
    const call = await queued();
    await enteredAgo(call.plan.interactionId, 121);
    await sweepQueueVisits(worker.engine);
    await dispatchRedirects(worker.engine, worker.gate, send);
    await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: CA, ParticipantLabel: call.plan.legId,
      StatusCallbackEvent: "participant-leave", ReasonParticipantLeft: "participant_updated_via_api", SequenceNumber: "2" });
    await callEnded();
    expect((await db.select().from(interactions))[0].outcome).toBe("timed-out");
    expect((await db.select().from(legs))[0].endCause).toBe("timed-out");
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "missed", reason: "timed-out" })]);
  });

  describe("an agent accepts at 119.9 s", () => {
    async function acceptAt(seconds: number) {
      const call = await queued();
      const uid = "usr_agentxxxxxxxxxxx";
      await db.insert(users).values({ id: uid, email: "agent@vm.test", name: "Agent" });
      const s = await claimSession(worker.engine, uid, null);
      await enteredAgo(call.plan.interactionId, seconds);
      return { call, uid, s, a: await acceptService(worker.engine)({ userId: uid, ...s, interactionId: call.plan.interactionId }) };
    }
    async function join(a: { joinToken: string }, identity: string) {
      const safe = redactAgentJoin(Buffer.from(new URLSearchParams({ AccountSid: account, ApplicationSid: app, CallSid: AGENT_CA,
        Direction: "inbound", From: `client:${identity}`, Caller: `client:${identity}`, joinToken: a.joinToken }).toString()));
      const minted = safe.candidateTokenHash ? await db.select().from(joinTokens).where(eq(joinTokens.tokenHash, safe.candidateTokenHash)) : [];
      safe.redaction.tokenHashes = minted.map(m => m.tokenHash);
      const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:agent-join", stableKey: null, signatureVerified: true,
        verification: verified(), receivedAt: new Date(), rawBody: safe.rawBody, url: `${e.BASE_URL}/api/voice/agent-join`, redaction: safe.redaction,
        contentType: "application/x-www-form-urlencoded", headers: {}, idempotencyToken: null });
      const service = agentJoinService(worker.engine, worker.executor, { baseUrl: e.BASE_URL, accountSid: account, planSecret: e.APP_SECRET, twimlAppSid: app });
      return worker.gate.run(() => service(r.inboxId));
    }

    it("is inside the window: the grace holds max wait while it connects, and a confirmed join is answered", async () => {
      const { call, s, a } = await acceptAt(119.9);
      if (a.status !== "accepted") throw new Error(a.reason);
      const joined = await join(a, s.agentSessionId);
      if (joined.status !== "planned") throw new Error(joined.reason);
      await enteredAgo(call.plan.interactionId, 125); // past 120, inside 130
      await sweepQueueVisits(worker.engine);
      expect((await db.select().from(queueVisits))[0].state).toBe("waiting");
      expect(await db.select().from(commands).then(c => c.filter(x => x.desiredEffect.kind === "call.redirect"))).toEqual([]);
      await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: AGENT_CA, ParticipantLabel: joined.plan.legId,
        StatusCallbackEvent: "participant-join", SequenceNumber: "2" });
      expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "answered" });
      await enteredAgo(call.plan.interactionId, 140);
      await sweepQueueVisits(worker.engine);
      expect((await db.select().from(commands)).filter(x => x.desiredEffect.kind === "call.redirect")).toEqual([]);
    });

    it("review EA A1: a join confirmed after max wait + grace, but inside its own effect deadline, answers the caller — the agent is not evicted", async () => {
      const { call, s, a } = await acceptAt(119.9);
      if (a.status !== "accepted") throw new Error(a.reason);
      const joined = await join(a, s.agentSessionId);
      if (joined.status !== "planned") throw new Error(joined.reason);
      await enteredAgo(call.plan.interactionId, 131);
      await sweepQueueVisits(worker.engine);
      expect((await db.select().from(queueVisits))[0].state).toBe("waiting");
      await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: AGENT_CA, ParticipantLabel: joined.plan.legId,
        StatusCallbackEvent: "participant-join", SequenceNumber: "2" });
      expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "answered" });
      expect((await db.select().from(commands)).filter(c => c.desiredEffect.kind === "leg.terminate-obsolete" || c.desiredEffect.kind === "call.redirect")).toEqual([]);
    });

    it("an accept that never connects is cut off at max wait + grace + 90 s (review EA A1; 130 s before): the agent is withdrawn and the caller redirected", async () => {
      const { call, s, a } = await acceptAt(119.9);
      if (a.status !== "accepted") throw new Error(a.reason);
      const joined = await join(a, s.agentSessionId);
      if (joined.status !== "planned") throw new Error(joined.reason);
      await enteredAgo(call.plan.interactionId, 130.1);
      await sweepQueueVisits(worker.engine);
      expect((await db.select().from(queueVisits))[0].state).toBe("waiting"); // the join is still inside its own deadline
      await enteredAgo(call.plan.interactionId, 220.1);
      await sweepQueueVisits(worker.engine);
      expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "timed-out" });
      expect((await events("queue.left"))[0].payload).toMatchObject({ graceApplied: true });
      expect((await db.select().from(admissions).where(eq(admissions.id, joined.plan.admissionId)))[0].state).toBe("refused");
      await dispatchRedirects(worker.engine, worker.gate, send);
      expect(redirects).toHaveLength(1);
      // The agent's late confirmation is obsolete: cleaned up, never answered.
      await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: AGENT_CA, ParticipantLabel: joined.plan.legId,
        StatusCallbackEvent: "participant-join", SequenceNumber: "2" });
      expect((await db.select().from(queueVisits))[0].exitReason).toBe("timed-out");
      expect((await db.select().from(commands)).some(c => c.desiredEffect.kind === "leg.terminate-obsolete" && c.desiredEffect.legId === joined.plan.legId)).toBe(true);
    });

    it("full review I-1: ruling 7 Oct (join read after deadline) reaches Twilio, which reads joins now: a failed join holds max wait within the 90 s bound", async () => {
      const { call, s, a } = await acceptAt(119.9);
      if (a.status !== "accepted") throw new Error(a.reason);
      const joined = await join(a, s.agentSessionId);
      if (joined.status !== "planned") throw new Error(joined.reason);
      const [{ operationId }] = await db.select().from(admissions).where(eq(admissions.id, joined.plan.admissionId));
      await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE id = ${operationId}`;
      await sweepDeadlines(worker.engine);
      expect((await db.select().from(commands).where(eq(commands.operationId, operationId)))[0].state).toBe("uncertain");
      await enteredAgo(call.plan.interactionId, 131);
      await sweepQueueVisits(worker.engine);
      expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "waiting" }); // the RN-8 read may still confirm her
      await enteredAgo(call.plan.interactionId, 221); // past max wait + grace + 90 s
      await sweepQueueVisits(worker.engine);
      expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "timed-out" });
    });

    it("an accept at 120.0 s is late and refused", async () => {
      const { a } = await acceptAt(120.05);
      expect(a).toEqual({ status: "refused", reason: "offer_gone" });
    });
  });

  it("the caller hangs up as the redirect is sent: the failed send is never repeated, and the call is `abandoned`", async () => {
    const call = await queued();
    await enteredAgo(call.plan.interactionId, 121);
    await sweepQueueVisits(worker.engine);
    // Twilio refuses the update — the call already completed (21220).
    await dispatchRedirects(worker.engine, worker.gate, async () => { throw Object.assign(new Error("Call is not in-progress"), { code: 21220 }); });
    const [redirect] = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect");
    expect(redirect.state).toBe("uncertain");
    await dispatchRedirects(worker.engine, worker.gate, async () => { throw new Error("must never redirect twice"); });
    await sql`UPDATE queue_visits SET last_redirect_at = clock_timestamp() - interval '1 minute'`;
    await sweepQueueVisits(worker.engine);
    expect((await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect")).toHaveLength(1);
    await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: CA, ParticipantLabel: call.plan.legId,
      StatusCallbackEvent: "participant-leave", ReasonParticipantLeft: "participant_hung_up", SequenceNumber: "2" });
    await conference({ FriendlyName: call.plan.mediaSessionId, StatusCallbackEvent: "conference-end", SequenceNumber: "3" });
    await callEnded();
    const [i] = await db.select().from(interactions);
    expect(i).toMatchObject({ state: "closed", outcome: "abandoned" });
    expect((await db.select().from(legs))[0].endCause).toBe("customer-disconnect");
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "missed", reason: "abandoned" })]);
    expect(await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, redirect.id))).toHaveLength(1);
  });

  it("the redirect's response is lost: uncertain, never re-sent, then settled by the provider's own evidence", async () => {
    const call = await queued();
    await enteredAgo(call.plan.interactionId, 121);
    await sweepQueueVisits(worker.engine);
    await dispatchRedirects(worker.engine, worker.gate, async () => { throw new Error("ETIMEDOUT"); });
    const [redirect] = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect");
    expect(redirect.state).toBe("uncertain");
    await sql`UPDATE queue_visits SET last_redirect_at = clock_timestamp() - interval '1 minute'`;
    await sweepQueueVisits(worker.engine);
    await dispatchRedirects(worker.engine, worker.gate, async () => { throw new Error("must never redirect twice"); });
    // It did execute: the voicemail's recording starts on the caller's leg.
    await leaveVoicemail(String(redirect.desiredEffect.segmentId));
    const [settled] = await db.select().from(commands).where(eq(commands.id, redirect.id));
    expect(settled.state).toBe("accepted");
    expect((await db.select().from(operations).where(eq(operations.id, redirect.operationId)))[0].state).toBe("effected");
    await callEnded();
    expect((await db.select().from(interactions))[0].outcome).toBe("voicemail");
    expect(await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, redirect.id))).toHaveLength(1);
  });

  it("review EA A2: a redirect Twilio refused with a 4xx was never applied — it fails never-executed, and is decided and sent again", async () => {
    const call = await queued();
    await enteredAgo(call.plan.interactionId, 121);
    await sweepQueueVisits(worker.engine);
    await dispatchRedirects(worker.engine, worker.gate, async () => { throw Object.assign(new Error("Too Many Requests"), { status: 429, code: 20429 }); });
    const [first] = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect");
    expect(first).toMatchObject({ state: "failed", failureReason: "provider_rejected" });
    expect((await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, first.id)))[0])
      .toMatchObject({ responseClass: "rejected", knowledgeState: "never-executed", proofSource: "provider-rejection" });
    await sql`UPDATE queue_visits SET last_redirect_at = clock_timestamp() - interval '1 minute'`;
    await sweepQueueVisits(worker.engine);
    await dispatchRedirects(worker.engine, worker.gate, send);
    expect(redirects).toHaveLength(1);
    expect((await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect").map(c => c.state).sort()).toEqual(["accepted", "failed"]);
  });

  it("founder's ruling 7 Oct (review EA A2): a redirect whose outcome is unknown, and that RN-8's read from step 1 cannot prove took, is re-sent exactly once; a re-send not taken pages caller_stranded", async () => {
    const call = await queued();
    await enteredAgo(call.plan.interactionId, 121);
    await sweepQueueVisits(worker.engine);
    await dispatchRedirects(worker.engine, worker.gate, async () => { throw new Error("ETIMEDOUT"); });
    const [redirect] = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect");
    expect(redirect.state).toBe("uncertain");
    const reads: ProviderReads = { fetchCall: async () => ({ status: "in-progress" }), listCallRecordings: async () => [],
      fetchParticipant: async () => ({ hold: false }), listInProgress: async () => ({ sids: [], next: null }) };
    const sentAgo = (s: number) => sql`UPDATE command_submissions SET pre_send_at = clock_timestamp() - ${s} * interval '1 second',
      dispatched_at = clock_timestamp() - ${s} * interval '1 second' WHERE command_id IN (SELECT id FROM commands WHERE desired_effect->>'kind' = 'call.redirect')`;
    await sentAgo(61);
    await reconcileUncertain(worker.engine, worker.executor, reads);
    expect((await events("voicemail.redirect_resend_decided")).map(x => x.payload)).toEqual([expect.objectContaining({ previousCommandId: redirect.id,
      reason: "redirect_not_taken", step: 1 })]);
    expect(await events("alert.raised")).toEqual([]);
    // The re-send is not fenced out by the uncertain redirect it re-sends; its own outcome is lost too.
    await dispatchRedirects(worker.engine, worker.gate, async () => { throw new Error("ETIMEDOUT"); });
    const all = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect");
    expect(all.map(c => c.state)).toEqual(["uncertain", "uncertain"]);
    await sentAgo(61);
    await reconcileUncertain(worker.engine, worker.executor, reads);
    await dispatchRedirects(worker.engine, worker.gate, async () => { throw new Error("must never redirect a third time"); });
    expect((await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect")).toHaveLength(2);
    expect(await events("voicemail.redirect_resend_decided")).toHaveLength(1);
    expect((await events("alert.raised")).map(x => x.payload)).toEqual([expect.objectContaining({ kind: "caller_stranded", reason: "redirect_not_taken",
      commandId: all.find(c => c.id !== redirect.id)!.id })]);
  });

  it("a redirect the fence refuses was never sent: it is unwound and decided again, at most five times", async () => {
    const call = await queued();
    await enteredAgo(call.plan.interactionId, 121);
    await sweepQueueVisits(worker.engine);
    for (let attempt = 1; attempt <= 6; attempt++) {
      // Something revised the customer leg after the decision: strict-revision refuses.
      await sql`UPDATE resources SET current_revision = current_revision + 1 WHERE id = ${call.plan.legId}`;
      await dispatchRedirects(worker.engine, worker.gate, send);
      await sql`UPDATE queue_visits SET last_redirect_at = clock_timestamp() - interval '1 minute'`;
      await sweepQueueVisits(worker.engine);
    }
    expect(redirects).toEqual([]);
    const all = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect");
    expect(all).toHaveLength(5);
    expect(all.every(c => c.state === "failed" && c.failureReason === "dispatch_refused")).toBe(true);
    expect(await db.select().from(commandSubmissions)).toHaveLength(1); // the customer's own join only
    expect(await events("alert.raised")).toEqual([expect.objectContaining({ payload: expect.objectContaining({ kind: "caller_stranded" }) })]);
  });

  it("a caller who hangs up while queued is `abandoned` (phase queue) on Twilio's participant_hung_up", async () => {
    const call = await queued();
    await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: CA, ParticipantLabel: call.plan.legId,
      StatusCallbackEvent: "participant-leave", ReasonParticipantLeft: "participant_hung_up", SequenceNumber: "2" });
    await conference({ FriendlyName: call.plan.mediaSessionId, StatusCallbackEvent: "conference-end", SequenceNumber: "3" });
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed", outcome: "abandoned" });
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "abandoned" });
    expect((await events("interaction.outcome_recorded"))[0].payload).toMatchObject({ outcome: "abandoned", phase: "queue", endCause: "customer-disconnect" });
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "missed", reason: "abandoned" })]);
  });

  it("a `member.left` the pre-driver worker wrote (no reasonClass, after 0019 ran) is still read as a hang-up (review DT B1)", async () => {
    const call = await queued();
    await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: CA, ParticipantLabel: call.plan.legId,
      StatusCallbackEvent: "participant-leave", ReasonParticipantLeft: "participant_hung_up", SequenceNumber: "2" });
    await sql`UPDATE observations SET payload = payload - 'reasonClass' - 'providerReason' WHERE type = 'member.left'`;
    await conference({ FriendlyName: call.plan.mediaSessionId, StatusCallbackEvent: "conference-end", SequenceNumber: "3" });
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed", outcome: "abandoned" });
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "missed", reason: "abandoned" })]);
  });

  it("without evidence of who ended it, a queued call is `unserved-unknown` and not asserted abandoned", async () => {
    const call = await queued();
    await conference({ FriendlyName: call.plan.mediaSessionId, StatusCallbackEvent: "conference-end", SequenceNumber: "3" });
    expect((await db.select().from(interactions))[0].outcome).toBe("unserved-unknown");
    expect(await worklist()).toEqual([]);
  });

  it("uses the test-only max-wait override and records that it did", async () => {
    await sql`DELETE FROM agent_sessions`; await staffTenant("tnt_vm", "1");
    const { decisionService } = await import("@/lib/worker/service");
    const svc = decisionService(worker.engine, worker.executor, { baseUrl: e.BASE_URL, accountSid: account, planSecret: e.APP_SECRET,
      maxWait: { seconds: 20, source: "test-only-override" } });
    const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null, signatureVerified: true,
      verification: verified(), receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
      rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: CA, To: address, From: "anonymous", Direction: "inbound" }).toString()) });
    await worker.gate.run(() => svc(r.inboxId));
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ maxWaitSeconds: 20, maxWaitSource: "test-only-override" });
    expect((await sql`SELECT number_class, e164 FROM caller_numbers`)[0]).toEqual({ number_class: "withheld", e164: null });
  });
});

describe("the worklist is exclusive (03 §1.7)", () => {
  it("claim is exclusive, release and done are the claimer's, and each change is an event", async () => {
    await forceCalendar("closed");
    await incoming(); await callEnded();
    const [item] = await worklist();
    await db.insert(users).values([{ id: "usr_annxxxxxxxxxxxxx", email: "ann@vm.test", name: "Ann" }, { id: "usr_bobxxxxxxxxxxxxx", email: "bob@vm.test", name: "Bob" }]);
    const ann = { userId: "usr_annxxxxxxxxxxxxx", itemId: item.id }, bob = { userId: "usr_bobxxxxxxxxxxxxx", itemId: item.id };
    const [first, second] = await Promise.all([changeWorklistItem(worker.engine, { ...ann, action: "claim" }), changeWorklistItem(worker.engine, { ...bob, action: "claim" })]);
    expect([first.status, second.status].sort()).toEqual(["ok", "refused"]);
    const winner = first.status === "ok" ? ann : bob, loser = first.status === "ok" ? bob : ann;
    expect(await changeWorklistItem(worker.engine, { ...loser, action: "claim" })).toMatchObject({ status: "refused", code: "already_claimed",
      claimedBy: { userId: winner.userId } });
    expect(await changeWorklistItem(worker.engine, { ...loser, action: "release" })).toMatchObject({ code: "not_yours" });
    expect(await changeWorklistItem(worker.engine, { ...loser, action: "done" })).toMatchObject({ code: "not_yours" });
    expect((await worklist())[0]).toMatchObject({ state: "claimed", claimedBy: { userId: winner.userId } });
    expect(await changeWorklistItem(worker.engine, { ...winner, action: "release" })).toEqual({ status: "ok" });
    expect(await changeWorklistItem(worker.engine, { ...loser, action: "claim" })).toEqual({ status: "ok" });
    expect(await changeWorklistItem(worker.engine, { ...loser, action: "done", note: "  called back, sorted  " })).toEqual({ status: "ok" });
    expect(await worklist()).toEqual([]);
    expect((await listWorklist("tnt_vm", "done")).items).toEqual([expect.objectContaining({ state: "done", id: item.id })]);
    expect(await changeWorklistItem(worker.engine, { ...winner, action: "claim" })).toMatchObject({ code: "already_claimed" });
    expect((await events()).map(ev => ev.type).filter(t => t.startsWith("worklist."))).toEqual(
      ["worklist.item_created", "worklist.claimed", "worklist.released", "worklist.claimed", "worklist.done"]);
    expect((await db.select().from(worklistItems))[0].doneNote).toBe("called back, sorted");
  });

  it("a missed call marked done keeps its late voicemail: amended, still done, still the claimer's (DB A3)", async () => {
    await forceCalendar("closed");
    const reply = await incoming();
    if (reply.status !== "voicemail") throw new Error(reply.status);
    await callEnded();
    const [item] = await worklist();
    expect(item).toMatchObject({ kind: "missed", voicemail: null });
    await db.insert(users).values({ id: "usr_annxxxxxxxxxxxxx", email: "ann@vm.test", name: "Ann" });
    const ann = { userId: "usr_annxxxxxxxxxxxxx", itemId: item.id };
    expect(await changeWorklistItem(worker.engine, { ...ann, action: "claim" })).toEqual({ status: "ok" });
    expect(await changeWorklistItem(worker.engine, { ...ann, action: "done", note: "no answer" })).toEqual({ status: "ok" });
    // The recording callback was delayed: it arrives after the item was finished.
    await leaveVoicemail(reply.plan.segmentId, 6);
    expect(await worklist()).toEqual([]); // not reopened
    expect((await listWorklist("tnt_vm", "done")).items).toEqual([expect.objectContaining({ id: item.id, state: "done", kind: "voicemail",
      reason: "closed-hours", claimedBy: { userId: ann.userId, name: "Ann" }, voicemail: expect.objectContaining({ segmentId: reply.plan.segmentId }) })]);
    const [row] = await db.select().from(worklistItems);
    expect(row).toMatchObject({ state: "done", doneBy: ann.userId, doneNote: "no answer" });
    expect(await events("worklist.item_amended")).toHaveLength(1);
  });

  it("returns every outstanding item, however many; the done list stays bounded (DB B1)", async () => {
    await sql`INSERT INTO interactions (id, tenant_id, client_id, direction, state, started_at)
      SELECT 'int_b1' || lpad(g::text, 13, '0'), 'tnt_vm', 'cli_vm', 'inbound', 'closed', clock_timestamp() FROM generate_series(1, 460) g`;
    await db.insert(users).values({ id: "usr_annxxxxxxxxxxxxx", email: "ann@vm.test", name: "Ann" });
    // 230 outstanding — the oldest ten claimed by Ann — and 230 done, all older first.
    await sql`INSERT INTO worklist_items (id, tenant_id, client_id, interaction_id, kind, reason, state, claimed_by, claimed_at, done_by, done_at, created_at)
      SELECT 'wli_b1' || lpad(g::text, 12, '0'), 'tnt_vm', 'cli_vm', 'int_b1' || lpad(g::text, 13, '0'), 'missed', 'closed-hours',
        CASE WHEN g <= 10 THEN 'claimed' WHEN g <= 230 THEN 'open' ELSE 'done' END,
        CASE WHEN g <= 10 OR g > 230 THEN 'usr_annxxxxxxxxxxxxx' END, CASE WHEN g <= 10 OR g > 230 THEN clock_timestamp() END,
        CASE WHEN g > 230 THEN 'usr_annxxxxxxxxxxxxx' END, CASE WHEN g > 230 THEN clock_timestamp() END,
        clock_timestamp() - (1000 - g) * interval '1 minute' FROM generate_series(1, 460) g`;
    const open = await worklist();
    expect(open).toHaveLength(230);
    expect(open.at(-1)!.id).toBe("wli_b1000000000001"); // the oldest callback is not hidden
    expect(open.filter(i => i.state === "claimed")).toHaveLength(10); // nor is anybody's claimed work
    expect((await listWorklist("tnt_vm", "done")).items).toHaveLength(200);
  });

  it("orders open and claimed items first, newest first", async () => {
    await forceCalendar("closed");
    await incoming("CA" + "a".repeat(32)); await callEnded("CA" + "a".repeat(32));
    await incoming("CA" + "b".repeat(32)); await callEnded("CA" + "b".repeat(32));
    const items = await worklist();
    expect(items).toHaveLength(2);
    expect(Date.parse(items[0].createdAt)).toBeGreaterThanOrEqual(Date.parse(items[1].createdAt));
  });
});
