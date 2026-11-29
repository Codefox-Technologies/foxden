/**
 * Review F1b: a lost `conference-end`. On the spike (int_cLx6DktM53llczdP) the agent hung up, the caller's
 * leg was ended by our own termination, both participant-leaves arrived — and the room's end got a 502 from the Funnel,
 * was not retried, and the call stayed `live` for good. Nothing read a room's end: the customer's leg ending by OUR
 * termination is not a close (only an end we did not cause is, `onCustomerLegEnded`), and nothing else is.
 *
 * `readRoomEnds` (`./room-ends.ts`) reads each live call's room at the provider and, finding it over, applies its end as
 * `conference-end` would; the takeover inventory reads them too, before dispatch reopens.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { callEvents, interactions, joinTokens, mediaSessions } from "@/lib/db/schema/engine";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { users } from "@/lib/db/schema/auth";
import type { ProviderReads } from "@/lib/driver/types";
import { persistDelivery, resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { workerFixture } from "@/lib/test/worker";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { normalizeConferenceReceipt } from "@/lib/driver/twilio/conference-observation";
import { normalizeCallStatusReceipt } from "@/lib/driver/twilio/call-observation";
import { redactAgentJoin } from "@/lib/driver/twilio/agent-join-receipt";
import { acceptService, agentJoinService, hangUpService } from "@/lib/worker/service";
import { claimSession } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { configureVoicemail, sweepQueueVisits } from "@/lib/engine/voicemail";
import { sweepDeadlines } from "@/lib/engine/deadlines";
import { sweepHoldCaps } from "@/lib/engine/hold";
import { sweepAssignments } from "@/lib/engine/assign";
import { readAgentLegs } from "@/lib/engine/agent-legs";
import { reconcileUncertain, readEarlyJoins } from "@/lib/executor/reconcile";
import { dispatchPass } from "@/lib/executor/cleanup";
import { recoverExecutor } from "@/lib/executor/inventory";
import { readRoomEnds } from "./room-ends";

const e = env();
const account = e.TWILIO_ACCOUNT_SID!;
const address = "+27100000001";
const CA = "CA" + "1".repeat(32), AGENT_CA = "CA" + "9".repeat(32), CF = "CF" + "2".repeat(32);
let worker: Awaited<ReturnType<typeof workerFixture>>;
const verified = () => verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form");
const noop = async () => {};
const mutations = { terminate: noop, hold: noop, redirect: noop, setMember: noop, setRecordingPaused: async () => undefined,
  startRecording: async () => ({ recordingSid: "RE" + "4".repeat(32) }), originateIntoSession: async () => ({ callSid: "CA" + "c".repeat(32) }) };

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); worker = await workerFixture();
  configureVoicemail(e.BASE_URL);
  await db.insert(tenants).values({ id: "tnt_vm", name: "Codefox" });
  await db.insert(clients).values({ id: "cli_vm", tenantId: "tnt_vm", name: "Codefox" });
  await db.insert(numbers).values({ id: "num_vm", e164: address, tenantId: "tnt_vm", clientId: "cli_vm", label: "Codefox line" });
  await db.insert(calendars).values({ id: "cal_vm", tenantId: "tnt_vm", name: "Codefox", timeZone: "Africa/Johannesburg",
    weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" });
  const [today] = await sql<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS d`;
  await db.insert(calendarDays).values({ id: "cdy_force", calendarId: "cal_vm", date: today.d, kind: "open", reason: "test" });
  await staffTenant("tnt_vm");
});

const form = (eventType: string, fields: Record<string, string>, url = e.BASE_URL) => persistDelivery({ driver: "twilio", eventType, stableKey: null,
  signatureVerified: true, verification: verified(), receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url, headers: {},
  idempotencyToken: null, rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, ...fields }).toString()) });
async function conference(fields: Record<string, string>) {
  const r = await form("conference-status", { ConferenceSid: CF, ...fields });
  await normalizeConferenceReceipt(r.inboxId, account);
  await correlateInbox(worker.engine);
}
async function callEnded(callSid: string, seq: string) {
  const r = await form("call-status", { CallSid: callSid, CallStatus: "completed", SequenceNumber: seq });
  await normalizeCallStatusReceipt(r.inboxId, account);
  await correlateInbox(worker.engine);
}

/** A caller answered by an agent, both confirmed in the room by their participant-joins. */
async function answeredCall() {
  const r = await form("instruction-request:incoming", { CallSid: CA, To: address, From: "+27825550123", Direction: "inbound" });
  const call = await worker.plan(r.inboxId);
  if (call.status !== "planned") throw new Error(call.status);
  await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: CA, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-join", SequenceNumber: "1" });
  const uid = "usr_agentxxxxxxxxxxx";
  await db.insert(users).values({ id: uid, email: "agent@vm.test", name: "Agent" });
  const s = await claimSession(worker.engine, uid, null);
  const a = await acceptService(worker.engine)({ userId: uid, ...s, interactionId: call.plan.interactionId });
  if (a.status !== "accepted") throw new Error(a.reason);
  const app = "AP" + "7".repeat(32);
  const safe = redactAgentJoin(Buffer.from(new URLSearchParams({ AccountSid: account, ApplicationSid: app, CallSid: AGENT_CA,
    Direction: "inbound", From: `client:${s.agentSessionId}`, Caller: `client:${s.agentSessionId}`, joinToken: a.joinToken }).toString()));
  const minted = safe.candidateTokenHash ? await db.select().from(joinTokens).where(eq(joinTokens.tokenHash, safe.candidateTokenHash)) : [];
  safe.redaction.tokenHashes = minted.map(m => m.tokenHash);
  const jr = await persistDelivery({ driver: "twilio", eventType: "instruction-request:agent-join", stableKey: null, signatureVerified: true,
    verification: verified(), receivedAt: new Date(), rawBody: safe.rawBody, url: `${e.BASE_URL}/api/voice/agent-join`, redaction: safe.redaction,
    contentType: "application/x-www-form-urlencoded", headers: {}, idempotencyToken: null });
  const joined = await worker.gate.run(() => agentJoinService(worker.engine, worker.executor, { baseUrl: e.BASE_URL, accountSid: account, planSecret: e.APP_SECRET, twimlAppSid: app })(jr.inboxId));
  if (joined.status !== "planned") throw new Error(joined.reason);
  await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: AGENT_CA, ParticipantLabel: joined.plan.legId, StatusCallbackEvent: "participant-join", SequenceNumber: "2" });
  return { call, joined, session: s, uid };
}

/** Every pass the worker runs, a few times over, a minute later — with `reads` for the provider. */
async function everyPass(reads: ProviderReads, rooms = true) {
  await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '1 minute', dispatched_at = dispatched_at - interval '1 minute'`;
  for (let i = 0; i < 3; i++) {
    await correlateInbox(worker.engine); await sweepDeadlines(worker.engine); await sweepQueueVisits(worker.engine);
    await sweepHoldCaps(worker.engine); await sweepAssignments(worker.engine);
    await reconcileUncertain(worker.engine, worker.executor, reads); await readEarlyJoins(worker.engine, worker.executor, reads);
    await readAgentLegs(worker.engine, worker.executor, reads, { everyTime: true });
    if (rooms) await readRoomEnds(worker.engine, worker.executor, reads, { everyTime: true });
    await dispatchPass(worker.engine, worker.gate, mutations as never, reads);
  }
}
const interaction = async () => (await db.select().from(interactions))[0];
const events = async (type: string) => (await db.select().from(callEvents)).filter(ev => ev.type === type);

/** The provider after the call: the room completed, every participant gone, every call completed. */
const over = (asked: string[]) => ({
  fetchConference: async (_a: string, sid: string) => { asked.push(`conference ${sid}`); return { status: "completed" }; },
  fetchParticipant: async () => null, fetchCall: async (_a: string, sid: string) => { asked.push(`call ${sid}`); return { status: "completed" }; },
  findConference: async () => null, listCallRecordings: async () => [], listInProgress: async () => ({ sids: [], next: null }),
}) as unknown as ProviderReads;

describe("review F1b: the room's end webhook is lost", () => {
  it("the spike's call: the agent hangs up, every other webhook arrives, conference-end does not — the call is closed by a read", async () => {
    const { call, session, uid } = await answeredCall();
    const ended = await hangUpService(worker.engine)({ userId: uid, ...session, interactionId: call.plan.interactionId });
    expect(ended.status).toBe("ended");
    await dispatchPass(worker.engine, worker.gate, mutations as never, over([]));
    // The provider ends the caller's leg (our termination), and posts both leaves and the caller's call-status. Not the room's end.
    await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: AGENT_CA, ParticipantLabel: "x", StatusCallbackEvent: "participant-leave", SequenceNumber: "3" });
    await callEnded(CA, "9");
    await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: CA, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-leave", SequenceNumber: "4" });
    // Without the room read, nothing ever closes it.
    await everyPass(over([]), false);
    expect((await interaction()).state).toBe("live");
    const asked: string[] = [];
    await everyPass(over(asked));
    expect(asked).toContain(`conference ${CF}`);
    expect((await interaction()).state).toBe("closed");
    expect((await db.select().from(mediaSessions)).map(m => m.state)).toEqual(["ended"]);
    expect((await events("interaction.closed")).map(ev => ev.payload)).toEqual([expect.objectContaining({ reason: "main_session_ended", evidence: "conference.read" })]);
    expect((await events("session.ended_by_read")).map(ev => ev.payload)).toEqual([expect.objectContaining({ mediaSessionId: call.plan.mediaSessionId, status: "completed" })]);
    expect((await interaction()).outcome).toBe("handled");
  });

  it("a caller who hangs up while queued, every callback after their join lost: the room read ends the call, and nothing more is read", async () => {
    const r = await form("instruction-request:incoming", { CallSid: CA, To: address, From: "+27825550123", Direction: "inbound" });
    const call = await worker.plan(r.inboxId);
    if (call.status !== "planned") throw new Error(call.status);
    await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: CA, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-join", SequenceNumber: "1" });
    const asked: string[] = [];
    await readRoomEnds(worker.engine, worker.executor, over(asked), { everyTime: true });
    expect((await interaction()).state).toBe("closed");
    expect(await events("interaction.closed")).toHaveLength(1);
    await readRoomEnds(worker.engine, worker.executor, over(asked), { everyTime: true });
    expect(asked).toEqual([`conference ${CF}`]); // a closed call is never read again
  });

  it("a room the provider says is in progress, or cannot find, is left alone; a caller's call also gone closes it as their leg's end", async () => {
    const { call } = await answeredCall();
    const asked: string[] = [];
    const reads = (conferenceStatus: string | null, callStatus: string | null) => ({
      fetchConference: async (_a: string, sid: string) => { asked.push(`conference ${sid}`); return conferenceStatus ? { status: conferenceStatus } : null; },
      fetchCall: async (_a: string, sid: string) => { asked.push(`call ${sid}`); return callStatus ? { status: callStatus } : null; },
    }) as unknown as ProviderReads;
    await readRoomEnds(worker.engine, worker.executor, reads("in-progress", "in-progress"), { everyTime: true });
    expect(asked).toEqual([`conference ${CF}`]);
    // Absent is not proof (OB-19): the room is not ended on a 404 — but the caller's own call is read, and in progress, stands.
    await readRoomEnds(worker.engine, worker.executor, reads(null, "in-progress"), { everyTime: true });
    expect(asked.slice(1)).toEqual([`conference ${CF}`, `call ${CA}`]);
    await readRoomEnds(worker.engine, worker.executor, reads(null, null), { everyTime: true });
    expect((await interaction()).state).toBe("live");
    expect(await events("interaction.closed")).toEqual([]);
    // The room unreadable and the caller's call completed: the contact is over, as their call-status would have said.
    await readRoomEnds(worker.engine, worker.executor, reads(null, "completed"), { everyTime: true });
    expect((await interaction()).state).toBe("closed");
    expect((await events("interaction.closed")).map(ev => ev.payload)).toEqual([expect.objectContaining({ reason: "customer_leg_ended", evidence: "call.read", legId: call.plan.legId })]);
  });

  it("a caller whose room was never bound (still in the menu, every callback lost) is closed when their call reads completed", async () => {
    const r = await form("instruction-request:incoming", { CallSid: CA, To: address, From: "+27825550123", Direction: "inbound" });
    const call = await worker.plan(r.inboxId);
    if (call.status !== "planned") throw new Error(call.status);
    const asked: string[] = [];
    await readRoomEnds(worker.engine, worker.executor, over(asked), { everyTime: true });
    expect(asked).toEqual([`call ${CA}`]);
    expect((await interaction()).state).toBe("closed");
  });

  it("is paced: a live room is read every 60 s (the first a minute into the call), and every 5 s once its caller is known to be leaving", async () => {
    const { call } = await answeredCall();
    const asked: string[] = [];
    const live = { fetchConference: async (_a: string, sid: string) => { asked.push(sid); return { status: "in-progress" }; } } as unknown as ProviderReads;
    let now = Date.now();
    const at = () => now;
    await readRoomEnds(worker.engine, worker.executor, live, { now: at });
    expect(asked).toHaveLength(0); // a new call's webhooks are still on their way
    now += 61_000; await readRoomEnds(worker.engine, worker.executor, live, { now: at });
    now += 6_000; await readRoomEnds(worker.engine, worker.executor, live, { now: at });
    expect(asked).toHaveLength(1);
    now += 55_000; await readRoomEnds(worker.engine, worker.executor, live, { now: at });
    expect(asked).toHaveLength(2);
    await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: CA, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-leave", SequenceNumber: "5" });
    now += 6_000; await readRoomEnds(worker.engine, worker.executor, live, { now: at });
    expect(asked).toHaveLength(3);
  });

  it("the takeover inventory reads every live room before dispatch reopens, and closes the ones that ended while nobody listened", async () => {
    await answeredCall();
    worker.executor.recoveryRequired = true;
    const asked: string[] = [];
    const result = await recoverExecutor(worker.engine, worker.executor, over(asked));
    expect(result.outcome).toBe("completed");
    expect(asked).toContain(`conference ${CF}`);
    expect((await interaction()).state).toBe("closed");
    expect((await events("executor.inventory_completed"))[0].payload).toMatchObject({ roomsRead: 1, roomsEnded: 1 });
    const closedAt = (await events("interaction.closed"))[0].logPosition, resumedAt = (await events("executor.dispatch_resumed"))[0].logPosition;
    expect(closedAt < resumedAt).toBe(true);
  });

  it("a room read that fails never fails the takeover inventory", async () => {
    await answeredCall();
    worker.executor.recoveryRequired = true;
    const reads = { ...over([]), fetchConference: async () => { throw new Error("provider_down"); }, fetchCall: async () => { throw new Error("provider_down"); } } as unknown as ProviderReads;
    expect((await recoverExecutor(worker.engine, worker.executor, reads)).outcome).toBe("completed");
    expect((await interaction()).state).toBe("live");
  });
});
