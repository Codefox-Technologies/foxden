import { eq } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { calendars } from "@/lib/db/schema/calendar";
import { joinTokens } from "@/lib/db/schema/engine";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { claimSession } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { persistDelivery, resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { workerFixture } from "@/lib/test/worker";
import { redactAgentJoin } from "@/lib/driver/twilio/agent-join-receipt";
import { normalizeCallStatusReceipt } from "@/lib/driver/twilio/call-observation";
import { normalizeConferenceReceipt } from "@/lib/driver/twilio/conference-observation";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { acceptService, agentJoinService } from "@/lib/worker/service";

/**
 * A live call with agents, driven entirely through the receipts Twilio would
 * send (M1 slice 3 tests). Same shapes as `agent.int.test.ts`: a verified
 * incoming request, the conference-status callbacks, the agent-join request
 * with its redacted join token, and call-status for a leg's end.
 */
export const e = env();
export const account = e.TWILIO_ACCOUNT_SID!;
export const app = "AP" + "7".repeat(32);
export const address = "+27100000001";
export const conferenceSid = "CF" + "2".repeat(32);
const verified = () => verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form");

/**
 * The fixture centre's own clock (0080: a tenant with no calendar reads its days in UTC, never in a country's zone):
 * an always-open calendar in `zone` with no holidays — what a calendar-less tenant does, on that zone's clock.
 */
export async function centreZone(tenantId = "tnt_calls", zone = "Africa/Johannesburg") {
  await db.insert(calendars).values({ id: "cal_calls", tenantId, name: "Calls", timeZone: zone,
    weekly: [1, 2, 3, 4, 5, 6, 7].map(day => ({ day, open: "00:00", close: "24:00" })), holidaySet: null, holidayRule: "none" });
}

export async function callFixture(opts: { tenant?: string; staffed?: boolean } = {}) {
  await resetDb(); resetWebhookConnection();
  const worker = await workerFixture();
  const join = agentJoinService(worker.engine, worker.executor, { baseUrl: e.BASE_URL, accountSid: account, planSecret: e.APP_SECRET, twimlAppSid: app });
  const acceptOffer = acceptService(worker.engine);
  const tenantId = opts.tenant ?? "tnt_calls";
  await db.insert(tenants).values({ id: tenantId, name: "Calls" });
  await db.insert(clients).values({ id: "cli_calls", tenantId, name: "Calls client" });
  await db.insert(numbers).values({ id: "num_calls", e164: address, tenantId, clientId: "cli_calls", label: "Calls" });
  if (opts.staffed !== false) await staffTenant(tenantId);
  let sequence = 100;
  // One ConferenceSid per room, the first being `conferenceSid`.
  const rooms = new Map<string, string>();
  const sidFor = (room: string | undefined) => {
    if (!room) return conferenceSid;
    if (!rooms.has(room)) rooms.set(room, rooms.size === 0 ? conferenceSid : "CF" + String(rooms.size).padStart(32, "3"));
    return rooms.get(room)!;
  };

  async function incoming(callSid: string) {
    const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null, signatureVerified: true,
      verification: verified(), receivedAt: new Date(),
      rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: callSid, To: address, From: "+27820000001", Direction: "inbound" }).toString()),
      contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null });
    return worker.plan(r.inboxId);
  }
  async function conferenceEvent(fields: Record<string, string>) {
    const r = await persistDelivery({ driver: "twilio", eventType: "conference-status", stableKey: null, signatureVerified: true,
      verification: verified(), receivedAt: new Date(),
      rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, ConferenceSid: sidFor(fields.FriendlyName), SequenceNumber: String(sequence++), ...fields }).toString()),
      contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null });
    await normalizeConferenceReceipt(r.inboxId, account);
    await correlateInbox(worker.engine);
  }
  async function callStatus(callSid: string, status = "completed") {
    const r = await persistDelivery({ driver: "twilio", eventType: "call-status", stableKey: null, signatureVerified: true,
      verification: verified(), receivedAt: new Date(),
      rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: callSid, CallStatus: status, SequenceNumber: String(sequence++) }).toString()),
      contentType: "application/x-www-form-urlencoded", url: `${e.BASE_URL}/api/voice/call-status`, headers: {}, idempotencyToken: null });
    await normalizeCallStatusReceipt(r.inboxId, account);
    await correlateInbox(worker.engine);
  }
  /** A caller Twilio has confirmed in the room: offerable. */
  async function customerCall(callSid = "CA" + "1".repeat(32)) {
    const reply = await incoming(callSid);
    if (reply.status !== "planned") throw new Error(`fixture refused: ${reply.status}`);
    await conferenceEvent({ FriendlyName: reply.plan.mediaSessionId, CallSid: callSid, ParticipantLabel: reply.plan.legId, StatusCallbackEvent: "participant-join" });
    return { ...reply, callSid, room: { FriendlyName: reply.plan.mediaSessionId } };
  }
  async function user(email: string, name = email) {
    const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
    await db.insert(users).values({ id, email, name });
    return id;
  }
  async function agent(email: string, name?: string) {
    const userId = await user(email, name);
    const s = await claimSession(worker.engine, userId, null);
    return { userId, ...s };
  }
  async function connect(joinToken: string, identity: string, callSid: string) {
    const safe = redactAgentJoin(Buffer.from(new URLSearchParams({ AccountSid: account, ApplicationSid: app, CallSid: callSid,
      Direction: "inbound", From: `client:${identity}`, Caller: `client:${identity}`, joinToken }).toString()));
    const minted = safe.candidateTokenHash ? await db.select().from(joinTokens).where(eq(joinTokens.tokenHash, safe.candidateTokenHash)) : [];
    safe.redaction.tokenHashes = minted.map(m => m.tokenHash);
    const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:agent-join", stableKey: null, signatureVerified: true,
      verification: verified(), receivedAt: new Date(), rawBody: safe.rawBody, url: `${e.BASE_URL}/api/voice/agent-join`, redaction: safe.redaction,
      contentType: "application/x-www-form-urlencoded", headers: {}, idempotencyToken: null });
    return worker.gate.run(() => join(r.inboxId));
  }
  /** Accept, join and confirm: the agent is talking to the caller. */
  async function answer(call: Awaited<ReturnType<typeof customerCall>>, a: { userId: string; agentSessionId: string; generation: number }, agentCallSid: string) {
    const accepted = await acceptOffer({ ...a, interactionId: call.plan.interactionId });
    if (accepted.status !== "accepted") throw new Error(`accept refused: ${accepted.reason}`);
    const joined = await connect(accepted.joinToken, a.agentSessionId, agentCallSid);
    if (joined.status !== "planned") throw new Error(`join refused: ${joined.reason}`);
    await conferenceEvent({ ...call.room, CallSid: agentCallSid, ParticipantLabel: joined.plan.legId, StatusCallbackEvent: "participant-join" });
    return joined;
  }
  return { worker, acceptOffer, incoming, conferenceEvent, callStatus, customerCall, user, agent, connect, answer, tenantId };
}
