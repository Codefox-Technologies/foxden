/**
 * Full review (engine-providers): Telnyx and Twilio each post a status callback ONCE, with no retry. These
 * are the paths where losing one (a proxy 502, a web restart, a worker outage) stranded a caller or hung up on one.
 * The three proofs are the reviewer's own (`EC-build/full-review/engine-providers.proof.int.test.ts`), on Twilio, the
 * suite's driver.
 *  - I-1: a caller's lost `participant-join` — Twilio now reads joins, and the max-wait redirect is no longer fenced
 *    by the caller's own uncertain join;
 *  - I-2: an agent's leg dies and its leave is lost — the admitted agent legs on live calls are read;
 *  - I-3: the worker is down past the caller's join deadline — the buffered join of the call's anchor is effected.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { callEvents } from "@/lib/db/schema/engine";
import { commands } from "@/lib/db/schema/executor";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { listOffers } from "@/lib/agent/session";
import { dispatchRedirects } from "@/lib/executor/cleanup";
import { reconcileUncertain } from "@/lib/executor/reconcile";
import type { ProviderReads } from "@/lib/driver/types";
import { persistDelivery, resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { workerFixture } from "@/lib/test/worker";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { configureVoicemail, sweepQueueVisits } from "@/lib/engine/voicemail";
import { sweepDeadlines } from "@/lib/engine/deadlines";
import { eq, sql as dsql } from "drizzle-orm";
import { users } from "@/lib/db/schema/auth";
import { joinTokens } from "@/lib/db/schema/engine";
import { normalizeConferenceReceipt } from "@/lib/driver/twilio/conference-observation";
import { redactAgentJoin } from "@/lib/driver/twilio/agent-join-receipt";
import { acceptService, agentJoinService } from "@/lib/worker/service";
import { claimSession } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { sweepHoldCaps } from "@/lib/engine/hold";
import { sweepTransfers } from "@/lib/engine/transfer";
import { sweepAssignments } from "@/lib/engine/assign";
import { readEarlyJoins, readUnobservedHolds } from "@/lib/executor/reconcile";
import { readSupervisorLegs } from "@/lib/engine/supervise";
import { dispatchHolds, dispatchPass } from "@/lib/executor/cleanup";
import { readAgentLegs } from "@/lib/engine/agent-legs";
import { departingAgentSql, sweepUnsentHolds, sweepUnsentTerminations } from "@/lib/engine/reattach";
import { admissions } from "@/lib/db/schema/engine";

const e = env();
const account = e.TWILIO_ACCOUNT_SID!;
const address = "+27100000001";
const CA = "CA" + "1".repeat(32);
let worker: Awaited<ReturnType<typeof workerFixture>>;
const verified = () => verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form");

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

describe("full review I-1: Twilio, the caller's participant-join callback is lost", () => {
  it("a read that cannot find the caller leaves the join uncertain, and max wait still redirects them to voicemail", async () => {
    const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null, signatureVerified: true,
      verification: verified(), receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
      rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: CA, To: address, From: "+27825550123", Direction: "inbound" }).toString()) });
    const reply = await worker.plan(r.inboxId);
    if (reply.status !== "planned") throw new Error(`expected the queue, got ${reply.status}`);
    // Twilio executed the document and the caller is in the room, but its participant-join webhook never reached us
    // (Twilio and Telnyx each try a status callback once). The join's effect deadline passes: uncertain.
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE kind = 'admit-customer-leg'`;
    await sweepDeadlines(worker.engine);
    const [join] = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "member.join");
    expect(join.state).toBe("uncertain");
    // RN-8 runs with a Twilio read that WOULD find the caller in the room — but no reader is registered for member.join on Twilio.
    const reads = { fetchParticipant: async () => ({ hold: false }), fetchCall: async () => ({ status: "in-progress" }),
      listCallRecordings: async () => [], listInProgress: async () => ({ sids: [], next: null }) } as unknown as ProviderReads;
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '2 minutes', dispatched_at = dispatched_at - interval '2 minutes'`;
    await reconcileUncertain(worker.engine, worker.executor, reads);
    expect((await db.select().from(commands)).find(c => c.id === join.id)!.state).toBe("uncertain");
    expect(await listOffers("tnt_vm")).toEqual([]); // never offered: only a confirmed join offers the caller
    // Max wait: the visit times out and the redirect is decided — and the fence refuses it behind the uncertain join, five times.
    await sql`UPDATE queue_visits SET entered_at = clock_timestamp() - interval '121 seconds'`;
    const sent: string[] = [];
    await sweepQueueVisits(worker.engine);
    for (let attempt = 1; attempt <= 6; attempt++) {
      await dispatchRedirects(worker.engine, worker.gate, async x => { sent.push(x.callSid); });
      await sql`UPDATE queue_visits SET last_redirect_at = clock_timestamp() - interval '1 minute'`;
      await sweepQueueVisits(worker.engine);
    }
    const stranded = (await db.select().from(callEvents)).filter(ev => ev.type === "alert.raised" && ev.payload.kind === "caller_stranded");
    const [visit] = await db.select().from(queueVisits);
    console.log("redirects sent:", sent.length, "visit:", visit.state, visit.exitReason, "attempts:", visit.redirectAttempts,
      "caller_stranded alerts:", stranded.length, "redirect commands:", (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect").map(c => `${c.state}/${c.failureReason}`).join(" "));
    expect(sent).toEqual([CA]);
  });

  it("Twilio now reads the join: the room is found by our name, the caller in it, and they are offered", async () => {
    const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null, signatureVerified: true,
      verification: verified(), receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
      rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: CA, To: address, From: "+27825550123", Direction: "inbound" }).toString()) });
    const reply = await worker.plan(r.inboxId);
    if (reply.status !== "planned") throw new Error(`expected the queue, got ${reply.status}`);
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE kind = 'admit-customer-leg'`;
    await sweepDeadlines(worker.engine);
    const [join] = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "member.join");
    expect(join.state).toBe("uncertain");
    const asked: string[] = [];
    const reads = { findConference: async (_a: string, name: string) => { asked.push(`room ${name}`); return "CF" + "2".repeat(32); },
      fetchParticipant: async (_a: string, conf: string, sid: string) => { asked.push(`participant ${conf} ${sid}`); return { hold: false }; },
      fetchCall: async () => ({ status: "in-progress" }), listCallRecordings: async () => [], listInProgress: async () => ({ sids: [], next: null }) } as unknown as ProviderReads;
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '2 minutes', dispatched_at = dispatched_at - interval '2 minutes'`;
    await reconcileUncertain(worker.engine, worker.executor, reads);
    expect(asked).toEqual([`room ${reply.plan.mediaSessionId}`, `participant ${"CF" + "2".repeat(32)} ${CA}`]);
    expect((await db.select().from(commands)).find(c => c.id === join.id)!.state).toBe("accepted");
    expect(await listOffers("tnt_vm")).toHaveLength(1);
  });
});

/** A Twilio caller in their room, an agent's join document served and (`callback`) her participant-join applied. */
const AGENT_CA = "CA" + "9".repeat(32);
async function answeredCall(agentJoin: "callback" | "none" = "callback") {
  const app = "AP" + "7".repeat(32);
  const conference = async (fields: Record<string, string>) => {
    const r = await persistDelivery({ driver: "twilio", eventType: "conference-status", stableKey: null, signatureVerified: true, verification: verified(),
      receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
      rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, ConferenceSid: "CF" + "2".repeat(32), ...fields }).toString()) });
    await normalizeConferenceReceipt(r.inboxId, account);
    await correlateInbox(worker.engine);
  };
  const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null, signatureVerified: true,
    verification: verified(), receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
    rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: CA, To: address, From: "+27825550123", Direction: "inbound" }).toString()) });
  const call = await worker.plan(r.inboxId);
  if (call.status !== "planned") throw new Error(call.status);
  await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: CA, ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-join", SequenceNumber: "1" });
  const uid = "usr_agentxxxxxxxxxxx";
  await db.insert(users).values({ id: uid, email: "agent@vm.test", name: "Agent" });
  const s = await claimSession(worker.engine, uid, null);
  const a = await acceptService(worker.engine)({ userId: uid, ...s, interactionId: call.plan.interactionId });
  if (a.status !== "accepted") throw new Error(a.reason);
  const safe = redactAgentJoin(Buffer.from(new URLSearchParams({ AccountSid: account, ApplicationSid: app, CallSid: AGENT_CA,
    Direction: "inbound", From: `client:${s.agentSessionId}`, Caller: `client:${s.agentSessionId}`, joinToken: a.joinToken }).toString()));
  const minted = safe.candidateTokenHash ? await db.select().from(joinTokens).where(eq(joinTokens.tokenHash, safe.candidateTokenHash)) : [];
  safe.redaction.tokenHashes = minted.map(m => m.tokenHash);
  const jr = await persistDelivery({ driver: "twilio", eventType: "instruction-request:agent-join", stableKey: null, signatureVerified: true,
    verification: verified(), receivedAt: new Date(), rawBody: safe.rawBody, url: `${e.BASE_URL}/api/voice/agent-join`, redaction: safe.redaction,
    contentType: "application/x-www-form-urlencoded", headers: {}, idempotencyToken: null });
  const joined = await worker.gate.run(() => agentJoinService(worker.engine, worker.executor, { baseUrl: e.BASE_URL, accountSid: account, planSecret: e.APP_SECRET, twimlAppSid: app })(jr.inboxId));
  if (joined.status !== "planned") throw new Error(joined.reason);
  if (agentJoin === "callback") await conference({ FriendlyName: call.plan.mediaSessionId, CallSid: AGENT_CA, ParticipantLabel: joined.plan.legId, StatusCallbackEvent: "participant-join", SequenceNumber: "2" });
  return { call, joined, session: s };
}

describe("full review I-2: the agent's leg dies and its single leave webhook is lost", () => {
  it("the agent-leg read finds her gone and rescues the caller", async () => {
    await answeredCall();
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "answered" });
    // The agent's browser dies. The provider ends her leg and posts participant-leave (and, Twilio only, her call-status) ONCE;
    // both are lost (a 502 at the proxy, a web restart). The provider now reads her participant as gone and her call as completed.
    const asked: string[] = [];
    const reads = {
      fetchParticipant: async (_a: string, _c: string, sid: string) => { asked.push(`participant ${sid}`); return sid === AGENT_CA ? null : { hold: false }; },
      fetchCall: async (_a: string, sid: string) => { asked.push(`call ${sid}`); return { status: sid === AGENT_CA ? "completed" : "in-progress" }; },
      listCallRecordings: async () => [], listInProgress: async () => ({ sids: [], next: null }),
    } as unknown as ProviderReads;
    const noop = async () => {};
    const mutations = { terminate: noop, hold: noop, redirect: noop, setMember: noop, setRecordingPaused: async () => undefined,
      startRecording: async () => ({ recordingSid: "RE" + "4".repeat(32) }), originateIntoSession: async () => ({ callSid: "CA" + "c".repeat(32) }) };
    // Every pass of the worker, many times over, minutes later.
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '40 minutes', dispatched_at = dispatched_at - interval '40 minutes'`;
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '40 minutes'`;
    for (let i = 0; i < 3; i++) {
      await correlateInbox(worker.engine); await sweepDeadlines(worker.engine); await sweepQueueVisits(worker.engine); await sweepHoldCaps(worker.engine);
      await sweepTransfers(worker.engine); await sweepAssignments(worker.engine);
      await reconcileUncertain(worker.engine, worker.executor, reads); await readEarlyJoins(worker.engine, worker.executor, reads);
      await readSupervisorLegs(worker.engine, worker.executor, reads); await readAgentLegs(worker.engine, worker.executor, reads, { everyTime: true });
      await dispatchPass(worker.engine, worker.gate, mutations as never, reads);
    }
    const visits = await db.select().from(queueVisits);
    const rescued = (await db.select().from(callEvents)).filter(ev => ev.type === "interaction.rescued");
    console.log("provider reads made:", JSON.stringify(asked), "visits:", visits.map(v => `${v.cause}/${v.state}/${v.exitReason}`).join(" "), "rescues:", rescued.length);
    expect(asked).toContain(`participant ${AGENT_CA}`);
    expect(rescued.length).toBe(1);
  });
});


describe("full review I-2 / m3: the agent-leg read, and an agent confirmed in by a read", () => {
  afterEach(() => { vi.useRealTimers(); });
  const departing = async (mediaSessionId: string) =>
    (await db.execute<{ busy: boolean }>(dsql`SELECT ${departingAgentSql(mediaSessionId)} AS busy`))[0].busy;
  const present = (asked: string[]) => ({ fetchParticipant: async (_a: string, _c: string, sid: string) => { asked.push(sid); return { hold: false }; } });
  const gone = (asked: string[]) => ({ fetchParticipant: async (_a: string, _c: string, sid: string) => { asked.push(sid); return sid === AGENT_CA ? null : { hold: false }; } });
  const events = async (type: string) => (await db.select().from(callEvents)).filter(ev => ev.type === type);

  it("a read that finds her changes nothing; a console still polling is read every 30 s, a quiet one every 5 s", async () => {
    await answeredCall();
    vi.useFakeTimers({ toFake: ["Date"] });
    const asked: string[] = [];
    await readAgentLegs(worker.engine, worker.executor, present(asked));
    expect(asked).toEqual([AGENT_CA]);
    vi.setSystemTime(Date.now() + 6_000);
    await readAgentLegs(worker.engine, worker.executor, present(asked));
    expect(asked).toHaveLength(1);
    vi.setSystemTime(Date.now() + 25_000);
    await readAgentLegs(worker.engine, worker.executor, present(asked));
    expect(asked).toHaveLength(2);
    await sql`UPDATE agent_sessions SET last_heartbeat_at = NULL`; // her console said its line is down, or stopped polling
    vi.setSystemTime(Date.now() + 6_000);
    await readAgentLegs(worker.engine, worker.executor, present(asked));
    expect(asked).toHaveLength(3);
    expect(await events("agent.left_by_read")).toEqual([]);
    expect((await db.select().from(admissions)).filter(a => a.role === "agent").map(a => a.state)).toEqual(["admitted"]);
  });

  it("a withdrawn agent whose leave was lost stops keeping the room shut once a read finds her gone", async () => {
    const { call } = await answeredCall();
    // Superseded (a reload): her admission is withdrawn and her leg's end queued; its participant-leave never arrives.
    await sql`UPDATE admissions SET state = 'refused' WHERE role = 'agent'`;
    expect(await departing(call.plan.mediaSessionId)).toBe(true);
    const asked: string[] = [];
    await readAgentLegs(worker.engine, worker.executor, gone(asked), { everyTime: true });
    expect(asked).toEqual([AGENT_CA]);
    expect(await departing(call.plan.mediaSessionId)).toBe(false);
    expect((await events("agent.left_by_read")).map(ev => ev.payload)).toEqual([expect.objectContaining({ admitted: false, read: "participant_absent" })]);
    expect(await events("interaction.rescued")).toEqual([]); // not hers to rescue: the withdrawal decided what follows
    await readAgentLegs(worker.engine, worker.executor, gone(asked), { everyTime: true });
    expect(asked).toHaveLength(1); // read out once, never again
  });

  it("m3 (and the Twilio early read): a join confirmed by a read writes no member.joined, and still counts as in the room", async () => {
    const { call, joined } = await answeredCall("none");
    const [join] = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "member.join" && c.desiredEffect.legId === joined.plan.legId);
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '1 second', dispatched_at = dispatched_at - interval '1 second' WHERE command_id = ${join.id}`;
    const reads = { findConference: async () => "CF" + "2".repeat(32), fetchParticipant: async () => ({ hold: false }), fetchCall: async () => ({ status: "in-progress" }) } as unknown as ProviderReads;
    expect(await readEarlyJoins(worker.engine, worker.executor, reads)).toBe(1);
    expect((await db.select().from(commands)).find(c => c.id === join.id)!.state).toBe("accepted");
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "answered" });
    await sql`UPDATE admissions SET state = 'refused' WHERE role = 'agent'`;
    expect(await departing(call.plan.mediaSessionId)).toBe(true);
  });
});

describe("full review m2: Twilio, the caller's hold was taken but its participant-hold event was lost", () => {
  for (const held of [true, false]) {
    it(held ? "one read after 3 s shows them held: the hold is effected as the event would have" : "one read that does not show the hold changes nothing, and is not made again", async () => {
      await answeredCall();
      // Her leg is read gone (I-2): the caller is held and re-queued. The hold is sent and Twilio answers 2xx — accepted, not yet effected.
      await readAgentLegs(worker.engine, worker.executor, { fetchParticipant: async (_a: string, _c: string, sid: string) => sid === AGENT_CA ? null : { hold: false } }, { everyTime: true });
      await dispatchHolds(worker.engine, worker.gate, async () => {});
      const [hold] = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "member.hold");
      expect(hold.state).toBe("accepted");
      const reads = (asked: string[]) => ({ fetchParticipant: async (_a: string, _c: string, sid: string) => { asked.push(sid); return { hold: held }; } }) as unknown as ProviderReads;
      const asked: string[] = [];
      expect(await readUnobservedHolds(worker.engine, worker.executor, reads(asked))).toBe(0); // the event may still come
      await sql`UPDATE command_submissions SET responded_at = responded_at - interval '4 seconds' WHERE command_id = ${hold.id}`;
      expect(await readUnobservedHolds(worker.engine, worker.executor, reads(asked))).toBe(1);
      expect(await readUnobservedHolds(worker.engine, worker.executor, reads(asked))).toBe(0);
      expect(asked).toEqual([CA]);
      const [operation] = await sql<{ state: string }[]>`SELECT state FROM operations WHERE id = ${hold.operationId}`;
      expect(operation.state).toBe(held ? "effected" : "in_flight");
      const evs = await db.select().from(callEvents);
      expect(evs.filter(ev => ev.type === "member.held").map(ev => ev.payload.source)).toEqual(held ? ["hold-event-missing-read"] : []);
      expect(evs.filter(ev => ev.type === "hold.read_back").map(ev => ev.payload.settled)).toEqual([held]);
    });
  }
});

describe("full review m1: a superseded agent's termination lapses unsent while dispatch is closed", () => {
  it("is queued again until her leg is confirmed out of the room", async () => {
    const { joined } = await answeredCall();
    await claimSession(worker.engine, "usr_agentxxxxxxxxxxx", null); // a reload: her old console's leg is withdrawn and its end queued
    const terminates = async () => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "leg.terminate-obsolete" && c.desiredEffect.legId === joined.plan.legId);
    expect((await terminates()).map(c => c.state)).toEqual(["pending"]);
    // Takeover recovery keeps dispatch closed past the termination's deadlines: it fails, never sent.
    const lapse = async () => {
      await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE kind = 'terminate-obsolete-leg' AND state IN ('planned', 'in_flight')`;
      await sweepDeadlines(worker.engine);
    };
    await lapse();
    expect((await terminates()).map(c => c.state)).toEqual(["failed"]);
    await sweepUnsentTerminations(worker.engine);
    await sweepUnsentTerminations(worker.engine); // one at a time
    expect((await terminates()).map(c => c.state).sort()).toEqual(["failed", "pending"]);
    expect((await db.select().from(callEvents)).filter(ev => ev.type === "agent.terminate_resent")).toHaveLength(1);
    // Read out of the room (her leave lost): nothing more to end.
    await lapse();
    await readAgentLegs(worker.engine, worker.executor, { fetchParticipant: async (_a: string, _c: string, sid: string) => sid === AGENT_CA ? null : { hold: false } }, { everyTime: true });
    await sweepUnsentTerminations(worker.engine);
    expect((await terminates()).map(c => c.state)).toEqual(["failed", "failed"]);
  });
});

describe("review F1b, the m1 remainder: a lost agent's hold lapses unsent while dispatch is closed", () => {
  const holds = async () => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "member.hold")
    .sort((x, y) => Number(x.decisionSeq - y.decisionSeq)).map(c => `${c.desiredEffect.hold ? "hold" : "unhold"}/${c.state}`);
  const lapse = async () => {
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE kind IN ('hold-customer', 'unhold-customer') AND state IN ('planned', 'in_flight')`;
    await sweepDeadlines(worker.engine);
  };
  const lose = () => readAgentLegs(worker.engine, worker.executor, { fetchParticipant: async (_a: string, _c: string, sid: string) => sid === AGENT_CA ? null : { hold: false } }, { everyTime: true });
  const resent = async () => (await db.select().from(callEvents)).filter(ev => ev.type === "customer.hold_resent").map(ev => ev.payload.hold);

  it("the hold is decided again, once per lapse, until it is sent — the caller hears hold music, not silence", async () => {
    await answeredCall();
    await lose(); // her leg read gone: the caller is held and re-queued — and the takeover's inventory keeps dispatch closed
    expect(await holds()).toEqual(["hold/pending"]);
    await lapse();
    expect(await holds()).toEqual(["hold/failed"]);
    await sweepUnsentHolds(worker.engine);
    await sweepUnsentHolds(worker.engine); // one at a time
    expect(await holds()).toEqual(["hold/failed", "hold/pending"]);
    expect(await resent()).toEqual([true]);
    expect((await db.select().from(callEvents)).filter(ev => ev.type === "hold.requested").map(ev => ev.payload.repeated ?? false)).toEqual([false, true]);
    await lapse();
    await sweepUnsentHolds(worker.engine);
    expect(await holds()).toEqual(["hold/failed", "hold/failed", "hold/pending"]);
    // Dispatch reopens: it is sent. A sent hold that fails its deadline is RN-8's to settle, never sent again from here.
    await dispatchHolds(worker.engine, worker.gate, async () => {});
    expect(await holds()).toEqual(["hold/failed", "hold/failed", "hold/accepted"]);
    await lapse();
    await sweepUnsentHolds(worker.engine);
    expect(await resent()).toEqual([true, true]);
  });

  it("not once a later intent stands, nor once the call is over", async () => {
    const { call } = await answeredCall();
    await lose();
    await lapse();
    await sql`UPDATE interactions SET state = 'closed', closed_at = clock_timestamp()`;
    await sweepUnsentHolds(worker.engine);
    expect(await resent()).toEqual([]);
    await sql`UPDATE interactions SET state = 'live', closed_at = NULL`;
    // Her colleague answers the rescue visit and her join is confirmed: the caller is unheld — that is the latest intent now.
    await decideUnhold(call.plan.interactionId);
    await sweepUnsentHolds(worker.engine);
    expect(await resent()).toEqual([]);
    // That unhold lapses unsent in turn: it is the one decided again, never the stale hold.
    await lapse();
    await sweepUnsentHolds(worker.engine);
    expect(await resent()).toEqual([false]);
    expect((await holds()).at(-1)).toBe("unhold/pending");
  });
});

/** The re-attach's unhold, as a confirmed agent join decides it (`onAgentJoined`). */
async function decideUnhold(interactionId: string) {
  const { decide } = await import("@/lib/engine/decide");
  const { onAgentJoined } = await import("@/lib/engine/reattach");
  const [room] = await sql<{ id: string; tenant_id: string; client_id: string }[]>`SELECT m.id, i.tenant_id, i.client_id FROM media_sessions m
    JOIN interactions i ON i.id = m.interaction_id WHERE i.id = ${interactionId}`;
  await decide(worker.engine, d => onAgentJoined(d, room.id, { tenantId: room.tenant_id, clientId: room.client_id, interactionId }, null));
}

describe("full review I-3: the engine is down past the caller's join deadline; their join callback was buffered", () => {
  for (const order of ["the first tick applies the callback before the deadline sweep", "the deadline sweep ran first"] as const) {
    it(`the caller who is in the room is not hung up on when the worker comes back: ${order}`, async () => {
      const r = await persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null, signatureVerified: true,
        verification: verified(), receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
        rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, CallSid: CA, To: address, From: "+27825550123", Direction: "inbound" }).toString()) });
      const call = await worker.plan(r.inboxId);
      if (call.status !== "planned") throw new Error(call.status);
      // The caller joins and Next stores the participant-join (verified, durable) — but the worker has just died, and is back ~70 s later.
      const c = await persistDelivery({ driver: "twilio", eventType: "conference-status", stableKey: null, signatureVerified: true, verification: verified(),
        receivedAt: new Date(), contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null,
        rawBody: Buffer.from(new URLSearchParams({ AccountSid: account, ConferenceSid: "CF" + "2".repeat(32), FriendlyName: call.plan.mediaSessionId, CallSid: CA,
          ParticipantLabel: call.plan.legId, StatusCallbackEvent: "participant-join", SequenceNumber: "1" }).toString()) });
      await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '5 seconds' WHERE kind = 'admit-customer-leg'`;
      // The restarted worker's first tick: normalizePending, correlateInbox (before sweepDeadlines), as lib/engine/main.ts orders it.
      if (order === "the deadline sweep ran first") await sweepDeadlines(worker.engine);
      await normalizeConferenceReceipt(c.inboxId, account);
      await correlateInbox(worker.engine);
      const terminations = (await db.select().from(commands)).filter(x => x.desiredEffect.kind === "leg.terminate-obsolete" && x.desiredEffect.legId === call.plan.legId);
      const quarantined = (await db.select().from(callEvents)).filter(ev => ev.type === "late_join.cleanup_requested");
      console.log("terminations of the caller's own leg:", terminations.length, "late_join.cleanup_requested:", quarantined.length);
      expect(terminations).toEqual([]);
      expect(quarantined).toEqual([]);
      // The join is effected on the callback, marked as late, and the caller is offered as on a timely join.
      expect((await db.select().from(commands)).find(x => x.desiredEffect.kind === "member.join")!.state).toBe("accepted");
      expect((await db.select().from(callEvents)).find(ev => ev.type === "operation.effected")!.payload)
        .toMatchObject({ evidence: "member.joined", afterDeadline: true, ruling: "2026-10-16 caller's buffered join after deadline" });
      expect(await listOffers("tnt_vm")).toHaveLength(1);
    });
  }
});
