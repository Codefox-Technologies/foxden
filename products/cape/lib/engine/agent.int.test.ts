import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql as dsql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { admissions, callEvents, interactions, joinTokens, legs, mediaSessions } from "@/lib/db/schema/engine";
import { commands } from "@/lib/db/schema/executor";
import { observationInbox, observations } from "@/lib/db/schema/observations";
import { agentSessions, clients, numbers, tenants } from "@/lib/db/schema/scope";
import { listOffers } from "@/lib/agent/session";
import { claimSession, hangUp, wrapUp } from "./agent";
import { callDetail, listCalls, recordingFile } from "@/lib/calls/query";
import { persistDelivery, resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { workerFixture } from "@/lib/test/worker";
import { redactAgentJoin } from "@/lib/driver/twilio/agent-join-receipt";
import { normalizeConferenceReceipt } from "@/lib/driver/twilio/conference-observation";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { acceptService, agentJoinService, deviceTokenService } from "@/lib/worker/service";
import { dispatchCleanup, dispatchHolds, dispatchRedirects } from "@/lib/executor/cleanup";
import { configureVoicemail, sweepQueueVisits } from "./voicemail";
import { holdCall, sweepHoldCaps } from "./hold";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import * as submissionsModule from "@/lib/executor/submissions";
import { vi } from "vitest";
import { operations } from "@/lib/db/schema/executor";
import { dispatchRecordingStarts } from "@/lib/executor/cleanup";
import { recordingSegments, recordings } from "@/lib/db/schema/recordings";
import { importCompletedSegments } from "@/lib/recording/import";
import { synthWav } from "@/lib/recording/wav";
import { applyPendingRecordingStatuses, ensureProfileB } from "./recording";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { correlateInbox } from "./observe";
import { normalizeCallStatusReceipt } from "@/lib/driver/twilio/call-observation";
import { renderAgentDocument } from "@/lib/driver/twilio/render";
import { twilioImportConfig } from "@/lib/test/twilio";
import { twilioDeviceCredentials } from "@/lib/driver/twilio/device";

const e = env();
const account = e.TWILIO_ACCOUNT_SID!;
const app = "AP" + "7".repeat(32);
const address = "+27100000001";
let worker: Awaited<ReturnType<typeof workerFixture>>;
let join: ReturnType<typeof agentJoinService>;
let accept: ReturnType<typeof acceptService>;
const claim = (userId: string, _ua: null) => claimSession(worker.engine, userId, null);

async function customerCall(callSid = "CA" + "1".repeat(32), from?: string) {
  const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null,
    signatureVerified: true, verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"),
    receivedAt: new Date(), rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: callSid, To: address, Direction: "inbound", ...(from ? { From: from } : {}) }).toString()),
    contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null });
  const reply = await worker.plan(r.inboxId);
  if (reply.status !== "planned") throw new Error("fixture refused");
  // Twilio confirms the customer in the room; only then is the call offered.
  await conferenceEvent({ FriendlyName: reply.plan.mediaSessionId, CallSid: callSid, ParticipantLabel: reply.plan.legId,
    StatusCallbackEvent: "participant-join", SequenceNumber: "1" });
  await correlateInbox(worker.engine);
  return reply;
}
async function user(email: string) {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name: email });
  return id;
}
/** Exactly what the agent-join route persists: the redacted derivative, and a hash only once it matches a minted row. */
async function connect(joinToken: string, identity: string, callSid = "CA" + "9".repeat(32)) {
  const safe = redactAgentJoin(Buffer.from(new URLSearchParams({ AccountSid: account, ApplicationSid: app, CallSid: callSid,
    Direction: "inbound", From: `client:${identity}`, Caller: `client:${identity}`, joinToken }).toString()));
  const minted = safe.candidateTokenHash ? await db.select().from(joinTokens).where(eq(joinTokens.tokenHash, safe.candidateTokenHash)) : [];
  safe.redaction.tokenHashes = minted.map(m => m.tokenHash);
  const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:agent-join", stableKey: null, signatureVerified: true,
    verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
    rawBody: safe.rawBody, url: `${e.BASE_URL}/api/voice/agent-join`, redaction: safe.redaction,
    contentType: "application/x-www-form-urlencoded", headers: {}, idempotencyToken: null });
  return worker.gate.run(() => join(r.inboxId));
}
async function conferenceEvent(fields: Record<string, string>) {
  const r = await persistDelivery({ driver: "twilio", eventType: "conference-status", stableKey: null, signatureVerified: true,
    verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
    rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, ConferenceSid: "CF" + "2".repeat(32), ...fields }).toString()),
    contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null });
  await normalizeConferenceReceipt(r.inboxId, account);
  return r.inboxId;
}

describe("OR-2 the agent leg", () => {
  beforeEach(async () => {
    await resetDb(); resetWebhookConnection(); worker = await workerFixture();
    join = agentJoinService(worker.engine, worker.executor, { baseUrl: e.BASE_URL, accountSid: account, planSecret: e.APP_SECRET, twimlAppSid: app });
    accept = acceptService(worker.engine);
    await db.insert(tenants).values({ id: "tnt_agent", name: "Agent" });
    await db.insert(clients).values({ id: "cli_agent", tenantId: "tnt_agent", name: "Agent client" });
    await db.insert(numbers).values({ id: "num_agent", e164: address, tenantId: "tnt_agent", clientId: "cli_agent", label: "Agent" });
    await staffTenant("tnt_agent");
  });

  it("offers only a confirmed call, admits the joining browser before its document is handed over, and renders the agent's terms", async () => {
    // A call Twilio has not yet confirmed in the room is not offered.
    await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null,
      signatureVerified: true, verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"),
      receivedAt: new Date(), rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: "CA" + "5".repeat(32), To: address, Direction: "inbound" }).toString()),
      contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null }).then(r => worker.plan(r.inboxId));
    const call = await customerCall();
    const uid = await user("ann@example.com");
    const s = await claim(uid, null);
    expect(await listOffers("tnt_agent")).toEqual([expect.objectContaining({ interactionId: call.plan.interactionId, label: "Agent client" })]);
    const a = await accept({ userId: uid, ...s, interactionId: call.plan.interactionId });
    if (a.status !== "accepted") throw new Error(a.reason);
    const joined = await connect(a.joinToken, s.agentSessionId);
    if (joined.status !== "planned") throw new Error(joined.reason);
    const [admission] = await db.select().from(admissions).where(eq(admissions.id, joined.plan.admissionId));
    expect(admission).toMatchObject({ role: "agent", state: "admitted", agentSessionGeneration: s.generation, mediaSessionId: call.plan.mediaSessionId });
    const [leg] = await db.select().from(legs).where(eq(legs.id, joined.plan.legId));
    expect(leg).toMatchObject({ role: "agent", agentSessionId: s.agentSessionId, agentSessionGeneration: s.generation });
    const [command] = await db.select().from(commands).where(eq(commands.id, joined.commandId));
    expect(command).toMatchObject({ state: "submitted", agentSessionGeneration: s.generation });
    if (joined.document !== "agent") throw new Error("expected an agent's join");
    const doc = renderAgentDocument(joined.plan);
    expect(doc).toContain(`>${call.plan.mediaSessionId}</Conference>`);
    expect(doc).toContain('endConferenceOnExit="false"');
    expect(doc).toContain('startConferenceOnEnter="false"');
    expect(doc).not.toContain("action=");
    // The receipt kept the hash, never the bearer.
    const [receipt] = await db.select().from(observationInbox).where(eq(observationInbox.eventType, "instruction-request:agent-join"));
    expect(receipt.state).toBe("applied");
    expect(JSON.stringify(await sql`SELECT body FROM raw_payloads`)).not.toContain(a.joinToken);
    expect(await listOffers("tnt_agent")).toEqual([]);
  });

  it("refuses a second presentation, a token from another console, and a superseded session — each spending the token", async () => {
    const call = await customerCall();
    const uid = await user("bob@example.com");
    const s1 = await claim(uid, null);
    const a1 = await accept({ userId: uid, ...s1, interactionId: call.plan.interactionId });
    if (a1.status !== "accepted") throw new Error(a1.reason);
    expect(await connect(a1.joinToken, "ses_" + "o".repeat(16))).toEqual({ status: "refused", reason: "identity_mismatch" });
    expect(await connect(a1.joinToken, s1.agentSessionId, "CA" + "8".repeat(32))).toEqual({ status: "refused", reason: "token_spent" });
    const a2 = await accept({ userId: uid, ...s1, interactionId: call.plan.interactionId });
    if (a2.status !== "accepted") throw new Error(a2.reason);
    const s2 = await claim(uid, null); // a reload: generation 2 supersedes 1
    expect(s2.generation).toBe(s1.generation + 1);
    expect(await connect(a2.joinToken, s1.agentSessionId, "CA" + "7".repeat(32))).toEqual({ status: "refused", reason: "stale_session" });
    expect(await accept({ userId: uid, ...s1, interactionId: call.plan.interactionId })).toEqual({ status: "refused", reason: "stale_session" });
    expect(await db.select().from(admissions).where(eq(admissions.role, "agent"))).toHaveLength(0);
    expect((await db.select().from(joinTokens)).every(t => t.usedAt)).toBe(true);
  });

  it("lets only the first of two agents into a call", async () => {
    const call = await customerCall();
    const [u1, u2] = [await user("cat@example.com"), await user("dan@example.com")];
    const [s1, s2] = [await claim(u1, null), await claim(u2, null)];
    const [a1, a2] = [await accept({ userId: u1, ...s1, interactionId: call.plan.interactionId }), await accept({ userId: u2, ...s2, interactionId: call.plan.interactionId })];
    if (a1.status !== "accepted" || a2.status !== "accepted") throw new Error("both accepts should mint");
    expect((await connect(a1.joinToken, s1.agentSessionId)).status).toBe("planned");
    expect(await connect(a2.joinToken, s2.agentSessionId, "CA" + "6".repeat(32))).toEqual({ status: "refused", reason: "agent_already_joined" });
    expect(await accept({ userId: u2, ...s2, interactionId: call.plan.interactionId })).toEqual({ status: "refused", reason: "offer_gone" });
  });

  it("confirms the agent's join, scopes room-level events to the anchor with two members, and closes the call when the room ends", async () => {
    const call = await customerCall();
    const uid = await user("eve@example.com");
    const s = await claim(uid, null);
    const a = await accept({ userId: uid, ...s, interactionId: call.plan.interactionId });
    if (a.status !== "accepted") throw new Error(a.reason);
    const joined = await connect(a.joinToken, s.agentSessionId);
    if (joined.status !== "planned") throw new Error(joined.reason);
    const room = { FriendlyName: call.plan.mediaSessionId };
    await conferenceEvent({ ...room, CallSid: "CA" + "9".repeat(32), ParticipantLabel: joined.plan.legId, StatusCallbackEvent: "participant-join", SequenceNumber: "2" });
    const start = await conferenceEvent({ ...room, StatusCallbackEvent: "conference-start", SequenceNumber: "3" });
    await correlateInbox(worker.engine);
    const events = (await db.select().from(callEvents)).map(ev => ev.type);
    expect(events.filter(t => t === "operation.effected")).toHaveLength(2);
    const [started] = await db.select().from(observations).where(eq(observations.inboxId, start));
    expect(started).toMatchObject({ type: "session.started", ownershipState: "attributed", interactionId: call.plan.interactionId });
    await conferenceEvent({ ...room, StatusCallbackEvent: "conference-end", SequenceNumber: "4" });
    await correlateInbox(worker.engine);
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed", closedAt: expect.any(Date) });
    expect((await db.select().from(mediaSessions))[0].state).toBe("ended");
  });

  it("treats a superseded agent's confirmed join as stale and queues its removal", async () => {
    const call = await customerCall();
    const uid = await user("fay@example.com");
    const s = await claim(uid, null);
    const a = await accept({ userId: uid, ...s, interactionId: call.plan.interactionId });
    if (a.status !== "accepted") throw new Error(a.reason);
    const joined = await connect(a.joinToken, s.agentSessionId);
    if (joined.status !== "planned") throw new Error(joined.reason);
    await claim(uid, null); // the console reloads before Twilio reports the join
    await conferenceEvent({ FriendlyName: call.plan.mediaSessionId, CallSid: "CA" + "9".repeat(32), ParticipantLabel: joined.plan.legId,
      StatusCallbackEvent: "participant-join", SequenceNumber: "1" });
    await correlateInbox(worker.engine);
    expect((await db.select().from(admissions).where(eq(admissions.id, joined.plan.admissionId)))[0].state).toBe("refused");
    // Exactly one termination of that leg (the claim queued it; the stale join
    // does not queue a second), and the customer is held for the re-attach.
    const pending = await db.select().from(commands).where(and(eq(commands.state, "pending")));
    expect(pending.map(c => c.desiredEffect)).toEqual(expect.arrayContaining([{ kind: "leg.terminate-obsolete", legId: joined.plan.legId },
      { kind: "member.hold", hold: true, legId: call.plan.legId, mediaSessionId: call.plan.mediaSessionId }]));
    expect(pending).toHaveLength(2);
    expect((await db.select().from(agentSessions).where(eq(agentSessions.id, s.agentSessionId)))[0].state).toBe("ended");
  });

  describe("SP-4 surviving an agent refresh (E6)", () => {
    async function onCall(email: string) {
      const call = await customerCall();
      const uid = await user(email);
      const s = await claim(uid, null);
      const a = await accept({ userId: uid, ...s, interactionId: call.plan.interactionId });
      if (a.status !== "accepted") throw new Error(a.reason);
      const joined = await connect(a.joinToken, s.agentSessionId);
      if (joined.status !== "planned") throw new Error(joined.reason);
      await conferenceEvent({ FriendlyName: call.plan.mediaSessionId, CallSid: "CA" + "9".repeat(32), ParticipantLabel: joined.plan.legId,
        StatusCallbackEvent: "participant-join", SequenceNumber: "2" });
      await correlateInbox(worker.engine);
      return { call, uid, s, joined };
    }
    const holds: Array<{ conferenceSid: string; callSid: string; hold: boolean }> = [];
    const send = async (h: { conferenceSid: string; callSid: string; hold: boolean }) => { holds.push(h); };
    beforeEach(() => { holds.length = 0; });

    it("holds the customer when the agent leaves, offers the call back to that agent, and unholds on the re-join", async () => {
      const { call, uid } = await onCall("gus@example.com");
      const room = { FriendlyName: call.plan.mediaSessionId };
      await conferenceEvent({ ...room, CallSid: "CA" + "9".repeat(32), StatusCallbackEvent: "participant-leave", SequenceNumber: "3" });
      await correlateInbox(worker.engine);
      const types = (await db.select().from(callEvents)).map(ev => ev.type);
      expect(types).toEqual(expect.arrayContaining(["customer.hold_requested", "interaction.orphaned"]));
      expect(await db.select().from(admissions).where(and(eq(admissions.role, "agent"), eq(admissions.state, "admitted")))).toHaveLength(0);
      await dispatchHolds(worker.engine, worker.gate, send);
      expect(holds).toEqual([{ accountSid: account, conferenceSid: "CF" + "2".repeat(32), callSid: "CA" + "1".repeat(32), hold: true }]);
      await conferenceEvent({ ...room, CallSid: "CA" + "1".repeat(32), ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-hold", SequenceNumber: "4" });
      await correlateInbox(worker.engine);
      expect((await db.select().from(operations).where(eq(operations.kind, "hold-customer")))[0].state).toBe("effected");

      // The console reloads: a new generation sees its own call flagged for re-attach.
      const s2 = await claim(uid, null);
      expect(await listOffers("tnt_agent", uid)).toEqual([expect.objectContaining({ interactionId: call.plan.interactionId, reattach: true })]);
      expect((await listOffers("tnt_agent", "usr_someoneelsexxxx"))[0].reattach).toBe(false);
      const a2 = await accept({ userId: uid, ...s2, interactionId: call.plan.interactionId });
      if (a2.status !== "accepted") throw new Error(a2.reason);
      const back = await connect(a2.joinToken, s2.agentSessionId, "CA" + "4".repeat(32));
      if (back.status !== "planned") throw new Error(back.reason);
      await conferenceEvent({ ...room, CallSid: "CA" + "4".repeat(32), ParticipantLabel: back.plan.legId, StatusCallbackEvent: "participant-join", SequenceNumber: "5" });
      await correlateInbox(worker.engine);
      await dispatchHolds(worker.engine, worker.gate, send);
      expect(holds.at(-1)).toEqual({ accountSid: account, conferenceSid: "CF" + "2".repeat(32), callSid: "CA" + "1".repeat(32), hold: false });
      await conferenceEvent({ ...room, CallSid: "CA" + "1".repeat(32), ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-unhold", SequenceNumber: "6" });
      await correlateInbox(worker.engine);
      expect((await db.select().from(operations).where(eq(operations.kind, "unhold-customer")))[0].state).toBe("effected");
    });

    it("B6 A1: a second device takes over a live call — the old leg is terminated and the customer held, without the old console's help", async () => {
      const { call, uid, joined } = await onCall("ivy@example.com");
      const s2 = await claim(uid, null); // device B goes available; device A is mid-call and not polling
      const ended: string[] = [];
      await dispatchCleanup(worker.engine, worker.gate, async ({ callSid }) => { ended.push(callSid); });
      await dispatchHolds(worker.engine, worker.gate, send);
      expect(ended).toEqual(["CA" + "9".repeat(32)]);
      expect(holds).toEqual([expect.objectContaining({ callSid: "CA" + "1".repeat(32), hold: true })]);
      expect((await db.select().from(admissions).where(eq(admissions.id, joined.plan.admissionId)))[0].state).toBe("refused");
      // C0 A1: until Twilio confirms device A has LEFT, device B is not let in.
      expect(await listOffers("tnt_agent", uid)).toEqual([]);
      expect(await accept({ userId: uid, ...s2, interactionId: call.plan.interactionId })).toEqual({ status: "refused", reason: "offer_gone" });
      await conferenceEvent({ FriendlyName: call.plan.mediaSessionId, CallSid: "CA" + "9".repeat(32), StatusCallbackEvent: "participant-leave", SequenceNumber: "3" });
      await correlateInbox(worker.engine);
      expect(await listOffers("tnt_agent", uid)).toEqual([expect.objectContaining({ interactionId: call.plan.interactionId, reattach: true })]);
      expect((await accept({ userId: uid, ...s2, interactionId: call.plan.interactionId })).status).toBe("accepted");
    });

    it("C0 A: a hold confirmed by Twilio after a REST timeout does not fence out the unhold", async () => {
      const { call, uid } = await onCall("lea@example.com");
      const room = { FriendlyName: call.plan.mediaSessionId };
      await conferenceEvent({ ...room, CallSid: "CA" + "9".repeat(32), StatusCallbackEvent: "participant-leave", SequenceNumber: "3" });
      await correlateInbox(worker.engine);
      await dispatchHolds(worker.engine, worker.gate, async () => { throw new Error("timeout"); }); // Twilio applied it; we never heard
      expect((await db.select().from(commands).where(dsql`desired_effect->>'kind' = 'member.hold'`))[0].state).toBe("uncertain");
      await conferenceEvent({ ...room, CallSid: "CA" + "1".repeat(32), ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-hold", SequenceNumber: "4" });
      await correlateInbox(worker.engine);
      const s2 = await claim(uid, null);
      const a2 = await accept({ userId: uid, ...s2, interactionId: call.plan.interactionId });
      if (a2.status !== "accepted") throw new Error(a2.reason);
      const back = await connect(a2.joinToken, s2.agentSessionId, "CA" + "4".repeat(32));
      if (back.status !== "planned") throw new Error(back.reason);
      await conferenceEvent({ ...room, CallSid: "CA" + "4".repeat(32), ParticipantLabel: back.plan.legId, StatusCallbackEvent: "participant-join", SequenceNumber: "5" });
      await correlateInbox(worker.engine);
      await dispatchHolds(worker.engine, worker.gate, send);
      expect(holds).toEqual([expect.objectContaining({ callSid: "CA" + "1".repeat(32), hold: false })]);
    });

    const redirects: string[] = [];
    const redirect = async (r: { callSid: string; twiml: string }) => { redirects.push(`${r.callSid} ${r.twiml}`); };
    const timeOutRescue = async () => {
      configureVoicemail(e.BASE_URL);
      await sql`UPDATE queue_visits SET entered_at = entered_at - interval '121 seconds' WHERE cause = 'rescue' AND state = 'waiting'`;
      await sweepQueueVisits(worker.engine);
      redirects.length = 0;
      await dispatchRedirects(worker.engine, worker.gate, redirect);
    };

    it("E3 A1 (Twilio): a lost agent's held caller is also re-queued — nobody returns, max wait redirects them to voicemail", async () => {
      const { call } = await onCall("ola@example.com");
      const room = { FriendlyName: call.plan.mediaSessionId };
      await conferenceEvent({ ...room, CallSid: "CA" + "9".repeat(32), StatusCallbackEvent: "participant-leave", SequenceNumber: "3" });
      await correlateInbox(worker.engine);
      await dispatchHolds(worker.engine, worker.gate, send);
      await conferenceEvent({ ...room, CallSid: "CA" + "1".repeat(32), ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-hold", SequenceNumber: "4" });
      await correlateInbox(worker.engine);
      expect((await db.select().from(operations).where(eq(operations.kind, "hold-customer")))[0].state).toBe("effected");
      expect((await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).map(v => [v.state, v.maxWaitSeconds])).toEqual([["waiting", 120]]);
      expect((await db.select().from(callEvents)).filter(ev => ev.type === "interaction.rescued").map(ev => ev.payload)).toEqual([expect.objectContaining({ cause: "agent-lost" })]);
      await timeOutRescue();
      expect(redirects).toEqual([expect.stringMatching(new RegExp(`^CA${"1".repeat(32)} .*<Record`))]);
    });

    it("E3 A1 (Twilio): a lost agent's hold that Twilio never confirmed does not fence the max-wait redirect out", async () => {
      const { call } = await onCall("pia@example.com");
      await conferenceEvent({ FriendlyName: call.plan.mediaSessionId, CallSid: "CA" + "9".repeat(32), StatusCallbackEvent: "participant-leave", SequenceNumber: "3" });
      await correlateInbox(worker.engine);
      await dispatchHolds(worker.engine, worker.gate, async () => { throw new Error("timeout"); });
      expect((await db.select().from(commands).where(dsql`desired_effect->>'kind' = 'member.hold'`))[0].state).toBe("uncertain");
      await timeOutRescue();
      expect(redirects).toHaveLength(1);
    });

    it("hold cap (Twilio): an agent's hold at 60 minutes takes the call from the agent and re-queues the held caller", async () => {
      const { call, uid, s, joined } = await onCall("quin@example.com");
      const room = { FriendlyName: call.plan.mediaSessionId };
      expect(await holdCall(worker.engine, { userId: uid, ...s, interactionId: call.plan.interactionId, hold: true })).toEqual({ status: "ok", held: true });
      await dispatchHolds(worker.engine, worker.gate, send);
      await conferenceEvent({ ...room, CallSid: "CA" + "1".repeat(32), ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-hold", SequenceNumber: "3" });
      await correlateInbox(worker.engine);
      await sql`UPDATE hold_spans SET requested_at = requested_at - interval '59 minutes 59 seconds'`;
      await sweepHoldCaps(worker.engine);
      expect((await db.select().from(callEvents)).filter(ev => ev.type === "hold.capped")).toEqual([]);
      await sql`UPDATE hold_spans SET requested_at = requested_at - interval '1 second'`;
      await sweepHoldCaps(worker.engine);
      expect((await db.select().from(callEvents)).filter(ev => ev.type === "hold.capped").map(ev => ev.payload))
        .toEqual([expect.objectContaining({ holdCapSeconds: 3600, agentLegIds: [joined.plan.legId] })]);
      expect((await db.select().from(admissions).where(eq(admissions.id, joined.plan.admissionId)))[0].state).toBe("refused");
      const ended: string[] = [];
      await dispatchCleanup(worker.engine, worker.gate, async ({ callSid }) => { ended.push(callSid); });
      expect(ended).toEqual(["CA" + "9".repeat(32)]); // the agent's leg, never the caller's
      expect((await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).map(v => v.state)).toEqual(["waiting"]);
      await conferenceEvent({ ...room, CallSid: "CA" + "9".repeat(32), StatusCallbackEvent: "participant-leave", SequenceNumber: "4" });
      await correlateInbox(worker.engine);
      expect((await listOffers("tnt_agent", uid))[0]).toMatchObject({ interactionId: call.plan.interactionId, reattach: false });
      expect(await hangUp(worker.engine, { userId: uid, ...s, interactionId: call.plan.interactionId })).toEqual({ status: "refused", reason: "not_on_call" });
      expect((await callDetail({ id: uid, role: "agent" }, call.plan.interactionId))?.takenAway).toBe("hold-cap");
      await timeOutRescue();
      expect(redirects).toEqual([expect.stringContaining("<Record")]);
    });

    it("C0 B: a hang-up that arrives after the agent's leg left still ends the call and cancels the hold", async () => {
      const { call, uid, s } = await onCall("max@example.com");
      await conferenceEvent({ FriendlyName: call.plan.mediaSessionId, CallSid: "CA" + "9".repeat(32), StatusCallbackEvent: "participant-leave", SequenceNumber: "3" });
      await correlateInbox(worker.engine); // looked like a drop: a hold is queued
      expect(await hangUp(worker.engine, { userId: uid, ...s, interactionId: call.plan.interactionId })).toEqual({ status: "ended" });
      const ended: string[] = [];
      await dispatchCleanup(worker.engine, worker.gate, async ({ callSid }) => { ended.push(callSid); });
      await dispatchHolds(worker.engine, worker.gate, send);
      expect(ended).toEqual(["CA" + "1".repeat(32)]);
      expect(holds).toEqual([]);
    });

    it("B6 B1: a join refused at the pre-send fence is unwound, so the caller is offered again", async () => {
      const call = await customerCall();
      const uid = await user("jon@example.com");
      const s = await claim(uid, null);
      const a = await accept({ userId: uid, ...s, interactionId: call.plan.interactionId });
      if (a.status !== "accepted") throw new Error(a.reason);
      vi.spyOn(submissionsModule, "prepareSubmission").mockRejectedValueOnce(new Error("agent_session_fence_refused"));
      await expect(connect(a.joinToken, s.agentSessionId)).rejects.toThrow("agent_session_fence_refused");
      vi.restoreAllMocks();
      expect((await db.select().from(admissions).where(eq(admissions.role, "agent")))[0].state).toBe("refused");
      expect((await db.select().from(commands).where(eq(commands.state, "failed")))).toHaveLength(1);
      expect(await listOffers("tnt_agent", uid)).toEqual([expect.objectContaining({ interactionId: call.plan.interactionId })]);
    });

    it("B8: the agent's Hang up ends the call for the caller, with no hold and no re-attach offer", async () => {
      const { call, uid, s } = await onCall("kim@example.com");
      expect(await hangUp(worker.engine, { userId: uid, ...s, interactionId: call.plan.interactionId })).toEqual({ status: "ended" });
      // The browser then disconnects: its leave must not look like a dropped leg.
      await conferenceEvent({ FriendlyName: call.plan.mediaSessionId, CallSid: "CA" + "9".repeat(32), StatusCallbackEvent: "participant-leave", SequenceNumber: "3" });
      await correlateInbox(worker.engine);
      const ended: string[] = [];
      await dispatchCleanup(worker.engine, worker.gate, async ({ callSid }) => { ended.push(callSid); });
      await dispatchHolds(worker.engine, worker.gate, send);
      expect(ended).toEqual(["CA" + "1".repeat(32)]);
      expect(holds).toEqual([]);
      expect((await db.select().from(callEvents)).map(ev => ev.type)).not.toContain("interaction.orphaned");
      expect(await listOffers("tnt_agent", uid)).toEqual([]);
      // Idempotent: a retried hang-up for the same call is accepted again.
      expect(await hangUp(worker.engine, { userId: uid, ...s, interactionId: call.plan.interactionId })).toEqual({ status: "ended" });
    });

    it("an agent call that dies before it joins does not hide the caller (found live)", async () => {
      const call = await customerCall();
      const uid = await user("ned@example.com");
      const s = await claim(uid, null);
      const a = await accept({ userId: uid, ...s, interactionId: call.plan.interactionId });
      if (a.status !== "accepted") throw new Error(a.reason);
      expect((await connect(a.joinToken, s.agentSessionId)).status).toBe("planned");
      expect(await listOffers("tnt_agent", uid)).toEqual([]);
      const r = await persistDelivery({ driver: "twilio", eventType: "call-status", stableKey: null, signatureVerified: true,
        verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
        rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: "CA" + "9".repeat(32), CallStatus: "no-answer", SequenceNumber: "1" }).toString()),
        contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null });
      await normalizeCallStatusReceipt(r.inboxId, account);
      await correlateInbox(worker.engine);
      expect((await db.select().from(callEvents)).map(ev => ev.type)).toContain("agent.lost_before_join");
      expect(await listOffers("tnt_agent", uid)).toEqual([expect.objectContaining({ interactionId: call.plan.interactionId })]);
      expect(holds).toEqual([]);
    });

    it("sends no hold when the customer's room has ended by dispatch time", async () => {
      const { call } = await onCall("hal@example.com");
      const room = { FriendlyName: call.plan.mediaSessionId };
      // The customer hangs up: Twilio reports the agent's leave first, then the room's end.
      await conferenceEvent({ ...room, CallSid: "CA" + "9".repeat(32), StatusCallbackEvent: "participant-leave", SequenceNumber: "3" });
      await conferenceEvent({ ...room, CallSid: "CA" + "1".repeat(32), StatusCallbackEvent: "participant-leave", SequenceNumber: "4" });
      await conferenceEvent({ ...room, StatusCallbackEvent: "conference-end", SequenceNumber: "5" });
      await correlateInbox(worker.engine);
      await dispatchHolds(worker.engine, worker.gate, send);
      expect(holds).toEqual([]);
      expect((await db.select().from(interactions))[0].state).toBe("closed");
    });
  });

  describe("E4 profile B recording", () => {
    const RE = "RE" + "3".repeat(32);
    async function recordingStatus(fields: Record<string, string>) {
      await persistDelivery({ driver: "twilio", eventType: "recording-status", stableKey: `recording-status|${account}|${fields.RecordingSid}|${fields.RecordingStatus}`,
        signatureVerified: true, verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
        rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: "CA" + "1".repeat(32), ...fields }).toString()),
        contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null });
      await applyPendingRecordingStatuses(worker.engine);
    }
    const beep = (t: number) => Math.floor(t * 2) % 2 === 0;
    const tone = (hz: number, on: (t: number) => boolean) => (t: number) => (on(t) ? 0.4 * Math.sin(2 * Math.PI * hz * t) : 0);

    it("plans before audio, starts once, follows Twilio's statuses, and imports a verified two-channel file with its E4 verdict", async () => {
      await ensureProfileB();
      {
        const call = await customerCall();
        const [rec] = await db.select().from(recordings);
        expect(rec).toMatchObject({ state: "planned", profileId: "twilio-b-customer-leg", interactionId: call.plan.interactionId });
        const starts: string[] = [];
        // The status callback can outrun the REST response that binds the SID: it waits, it is not quarantined.
        await recordingStatus({ RecordingSid: RE, RecordingStatus: "in-progress", RecordingStartTime: new Date().toUTCString() });
        expect((await db.select().from(observationInbox).where(eq(observationInbox.eventType, "recording-status")))[0].state).toBe("pending");
        await dispatchRecordingStarts(worker.engine, worker.gate, async ({ callSid, channels }) => { starts.push(`${callSid}/${channels}`); return { recordingSid: RE }; });
        await dispatchRecordingStarts(worker.engine, worker.gate, async () => { throw new Error("must never start twice"); });
        expect(starts).toEqual(["CA" + "1".repeat(32) + "/2"]);
        await applyPendingRecordingStatuses(worker.engine);
        expect((await db.select().from(recordings))[0].state).toBe("capturing");
        expect((await db.select().from(operations).where(eq(operations.kind, "start-recording")))[0].state).toBe("effected");
        await recordingStatus({ RecordingSid: RE, RecordingStatus: "completed", RecordingDuration: "4", RecordingChannels: "2" });
        expect((await db.select().from(recordings))[0].state).toBe("stopped");
        const dir = await mkdtemp(path.join(tmpdir(), "cape-rec-"));
        const wav = synthWav(4, [tone(1000, beep), tone(2000, t => !beep(t))]);
        const asked: string[] = [];
        await importCompletedSegments(worker.engine, twilioImportConfig({ apiKeySid: "SKtest", apiKeySecret: "secret", storageDir: dir,
          download: async (url) => { asked.push(url); return { status: 200, body: wav }; }  }));
        expect(asked).toEqual([`https://api.twilio.com/2010-04-01/Accounts/${account}/Recordings/${RE}.wav?RequestedChannels=2`]);
        const [seg] = await db.select().from(recordingSegments);
        expect(seg).toMatchObject({ importState: "imported", durationMs: 4000, storageKey: `recordings/${seg.id}.wav` });
        expect(await readFile(path.join(dir, seg.storageKey!))).toEqual(wav);
        const [imported] = (await db.select().from(callEvents)).filter(ev => ev.type === "recording.imported");
        expect(imported.payload).toMatchObject({ channels: 2, e4: expect.objectContaining({ verdict: "customer-on-channel-1" }) });
      }
    });

    it("fails an import whose two channels are identical (a duplicated mono download)", async () => {
      await ensureProfileB();
      {
        await customerCall();
        await dispatchRecordingStarts(worker.engine, worker.gate, async () => ({ recordingSid: RE }));
        await recordingStatus({ RecordingSid: RE, RecordingStatus: "completed", RecordingDuration: "2" });
        const same = synthWav(2, [tone(1000, beep), tone(1000, beep)]);
        await importCompletedSegments(worker.engine, { ...twilioImportConfig({ apiKeySid: "SK", apiKeySecret: "s", storageDir: await mkdtemp(path.join(tmpdir(), "cape-rec-")),
          download: async () => ({ status: 200, body: same })  }), attempts: 1 }); // final on the first refusal (the retries: slice5.int.test.ts)
        expect((await db.select().from(recordingSegments))[0]).toMatchObject({ importState: "failed", storageKey: null });
        expect((await db.select().from(recordings))[0].state).toBe("failed");
      }
    });

    it("records nothing under a profile with no evidence (RP-1): the call is not recorded, and says why", async () => {
      // No profile B declared: `unknown` behaves as `no`, whatever the policy says.
      await customerCall();
      expect(await db.select().from(recordings)).toHaveLength(0);
      const [why] = (await db.select().from(callEvents)).filter(ev => ev.type === "recording.not_planned");
      expect(why.payload).toEqual({ reason: "profile_unproven", profileId: "twilio-b-customer-leg", topology: "inbound-main-customer" });
    });
  });

  describe("M1 console backend: offer card, wrap-up, calls", () => {
    it("a pre-flight token reaches only the Echo App, briefly, and is refused while no Echo App is configured", async () => {
      const ann = await user("ann@example.com");
      const s = await claim(ann, null);
      const base = { accountSid: account, apiKeySid: "SK" + "1".repeat(32), apiKeySecret: "k", twimlAppSid: app, edge: null };
      const grant = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());
      const echo = "AP" + "e".repeat(32);
      const probe = await deviceTokenService(twilioDeviceCredentials({ ...base, preflightAppSid: echo }))({ userId: ann, ...s, purpose: "preflight" });
      if (probe.status !== "issued") throw new Error(probe.reason);
      const p = grant(probe.token);
      expect(p.grants.voice.outgoing.application_sid).toBe(echo);
      expect(p.exp - p.iat).toBe(120);
      const call = await deviceTokenService(twilioDeviceCredentials({ ...base, preflightAppSid: echo }))({ userId: ann, ...s });
      if (call.status !== "issued") throw new Error(call.reason);
      expect(grant(call.token).grants.voice.outgoing.application_sid).toBe(app);
      expect(await deviceTokenService(twilioDeviceCredentials({ ...base, preflightAppSid: null }))({ userId: ann, ...s, purpose: "preflight" }))
        .toEqual({ status: "refused", reason: "preflight_unavailable" });
    });
    it("offers carry the dialled number's label and greeting; wrap-up is recorded only by an agent who was on the call", async () => {
      await db.update(numbers).set({ greeting: "Good morning, Agent client support, this is…" }).where(eq(numbers.id, "num_agent"));
      const call = await customerCall();
      const [ann, bob] = [await user("oli@example.com"), await user("pat@example.com")];
      const s = await claim(ann, null), t = await claim(bob, null);
      expect((await listOffers("tnt_agent", ann))[0]).toMatchObject({ numberLabel: "Agent", greeting: "Good morning, Agent client support, this is…" });
      const a = await accept({ userId: ann, ...s, interactionId: call.plan.interactionId });
      if (a.status !== "accepted") throw new Error(a.reason);
      expect((await connect(a.joinToken, s.agentSessionId)).status).toBe("planned");
      expect(await wrapUp(worker.engine, { userId: bob, ...t, interactionId: call.plan.interactionId, outcome: "resolved", note: null }))
        .toEqual({ status: "refused", reason: "not_your_call" });
      expect(await wrapUp(worker.engine, { userId: ann, ...s, interactionId: call.plan.interactionId, outcome: "follow_up", note: "call back Tue" }))
        .toEqual({ status: "recorded" });
      // Scope: the agent on the call and an admin see it; another member does not.
      const mine = await listCalls({ id: ann, role: "member" });
      expect(mine).toEqual([expect.objectContaining({ interactionId: call.plan.interactionId, outcome: "follow_up", numberLabel: "Agent", agentName: "oli@example.com" })]);
      expect(await listCalls({ id: bob, role: "member" })).toEqual([]);
      expect(await listCalls({ id: bob, role: "admin" })).toHaveLength(1);
      expect(await callDetail({ id: bob, role: "member" }, call.plan.interactionId)).toBeNull();
      const detail = await callDetail({ id: ann, role: "member" }, call.plan.interactionId);
      expect(detail!.timeline.map(t => t.type)).toEqual(expect.arrayContaining(["member.joined", "wrapup.recorded"]));
      // Stage 8b-2: the timeline names the outcome in its set's words.
      expect(detail!.timeline.find(t => t.type === "wrapup.recorded")!.detail).toContain("Follow up");
    });

    it("serves a recording only to someone who may see its call", async () => {
      await ensureProfileB();
      {
        const call = await customerCall();
        const uid = await user("quin@example.com");
        const s = await claim(uid, null);
        const a = await accept({ userId: uid, ...s, interactionId: call.plan.interactionId });
        if (a.status !== "accepted") throw new Error(a.reason);
        await connect(a.joinToken, s.agentSessionId);
        await dispatchRecordingStarts(worker.engine, worker.gate, async () => ({ recordingSid: "RE" + "5".repeat(32) }));
        await persistDelivery({ driver: "twilio", eventType: "recording-status", stableKey: null, signatureVerified: true,
          verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
          rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, RecordingSid: "RE" + "5".repeat(32), RecordingStatus: "completed", RecordingDuration: "1" }).toString()),
          contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null });
        await applyPendingRecordingStatuses(worker.engine);
        await importCompletedSegments(worker.engine, twilioImportConfig({ apiKeySid: "SK", apiKeySecret: "s", storageDir: await mkdtemp(path.join(tmpdir(), "cape-rec-")),
          download: async () => ({ status: 200, body: synthWav(1, [t => 0.3 * Math.sin(2 * Math.PI * 1000 * t), t => 0.3 * Math.sin(2 * Math.PI * 2000 * t)]) })  }));
        const [seg] = await db.select().from(recordingSegments);
        expect(await recordingFile({ id: uid, role: "member" }, seg.id)).toBe(`recordings/${seg.id}.wav`);
        expect(await recordingFile({ id: "usr_nobodyxxxxxxxxxx", role: "member" }, seg.id)).toBeNull();
      }
    });
  });

  describe("review F4 M4: an inbound caller's \"stop calling me\" is the agent's to record", () => {
    it("the wrap-up's Do not call puts the caller's number on this client's do-not-call list, in the wrap-up's own decision", async () => {
      const call = await customerCall("CA" + "4".repeat(32), "+27825550144");
      const ann = await user("ria@example.com");
      const s = await claim(ann, null);
      const a = await accept({ userId: ann, ...s, interactionId: call.plan.interactionId });
      if (a.status !== "accepted") throw new Error(a.reason);
      expect((await connect(a.joinToken, s.agentSessionId)).status).toBe("planned");
      const r = await wrapUp(worker.engine, { userId: ann, ...s, interactionId: call.plan.interactionId, outcome: "resolved", note: null, optOut: true });
      expect(r).toMatchObject({ status: "recorded", suppressionId: expect.stringMatching(/^sup_/) });
      const entries = await sql`SELECT scope, scope_id, e164, source FROM suppression_entries`;
      expect(entries).toEqual([{ scope: "client", scope_id: expect.any(String), e164: "+27825550144", source: "objection" }]);
      expect((await sql`SELECT count(*)::int AS n FROM call_events WHERE type = 'suppression.added'`)[0].n).toBe(1);
    });

    it("without it, nothing is added; a withheld caller has no number to add, and says so", async () => {
      const call = await customerCall("CA" + "5".repeat(32));
      const ann = await user("sue@example.com");
      const s = await claim(ann, null);
      const a = await accept({ userId: ann, ...s, interactionId: call.plan.interactionId });
      if (a.status !== "accepted") throw new Error(a.reason);
      await connect(a.joinToken, s.agentSessionId);
      expect(await wrapUp(worker.engine, { userId: ann, ...s, interactionId: call.plan.interactionId, outcome: "resolved", note: null, optOut: true }))
        .toEqual({ status: "refused", reason: "no_number_to_block" });
      expect(await sql`SELECT 1 FROM suppression_entries`).toEqual([]);
    });
  });
});
