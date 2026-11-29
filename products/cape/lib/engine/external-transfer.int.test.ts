import { and, eq, sql as dsql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * M1 slice 3b: anchored external transfer (`05` v3 TR-1 … TR-4, QT-6/QT-7;
 * `02` v4 §4.12 TX-1, TX-2, TX-4 … TX-6, TX-8). Driven through the receipts
 * Twilio would send — the conference's participant events for the external
 * leg, its call status (`ringing`, the final status) — with the origination
 * sent through a fake Participants API. The agent and admin routes are called
 * as Next would call them, with a real session behind the cookie.
 */
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));
const engineRef = vi.hoisted(() => ({ engine: null as unknown }));
vi.mock("@/lib/voice/inbound", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/voice/inbound")>();
  const transfer = await import("@/lib/engine/transfer");
  type Lease = Parameters<typeof transfer.transferCall>[0];
  return { ...actual, transferCall: (args: Parameters<typeof transfer.transferCall>[1]) => transfer.transferCall(engineRef.engine as Lease, args) };
});

const { env } = await import("@/lib/config/env");
const { db, sql } = await import("@/lib/db/client");
const { users } = await import("@/lib/db/schema/auth");
const { admissions, callEvents, interactions, legs } = await import("@/lib/db/schema/engine");
const { commands, commandSubmissions } = await import("@/lib/db/schema/executor");
const { transferDestinations, transfers } = await import("@/lib/db/schema/hold-transfer");
const { queueVisits } = await import("@/lib/db/schema/never-stranded");
const { adapterBindings, observationInbox } = await import("@/lib/db/schema/observations");
const { clients } = await import("@/lib/db/schema/scope");
const { createSession } = await import("@/lib/auth/session");
const { listOffers } = await import("@/lib/agent/session");
const { callDetail } = await import("@/lib/calls/query");
const { dispatchCleanup, dispatchHolds, dispatchOriginations, dispatchRedirects } = await import("@/lib/executor/cleanup");
const { reconcileUncertain } = await import("@/lib/executor/reconcile");
const { callFixture } = await import("@/lib/test/calls");
const { correlateInbox } = await import("@/lib/engine/observe");
const { normalizePendingCallStatusReceipts } = await import("@/lib/driver/twilio/call-observation");
const { normalizePendingConferenceReceipts } = await import("@/lib/driver/twilio/conference-observation");
const { hangUp } = await import("./agent");
const { sweepTransfers, transferCall } = await import("./transfer");
const { configureVoicemail, sweepQueueVisits } = await import("./voicemail");
const { EXTERNAL_CONCURRENT_LEGS_PER_CLIENT } = await import("./external-transfer");
const transferRoute = await import("@/app/api/agent/transfer/route");
const targetsRoute = await import("@/app/api/agent/transfer-targets/route");
const destinationsRoute = await import("@/app/api/admin/destinations/route");
const destinationRoute = await import("@/app/api/admin/destinations/[id]/route");
type ProviderReads = import("@/lib/driver/types").ProviderReads;

const CUSTOMER = "CA" + "1".repeat(32), A_LEG = "CA" + "9".repeat(32), EXT = "CA" + "e".repeat(32);
const account = env().TWILIO_ACCOUNT_SID!;
const base = env().BASE_URL.replace(/\/$/, "");
let f: Awaited<ReturnType<typeof callFixture>>;
type Agent = Awaited<ReturnType<typeof f.agent>>;
type Call = Awaited<ReturnType<typeof f.customerCall>>;
type Originated = Parameters<Parameters<typeof dispatchOriginations>[2]>[0];
const ended: string[] = [], holds: Array<{ callSid: string; hold: boolean }> = [], originated: Originated[] = [];
let originate: (x: Originated) => Promise<{ callSid: string }>;
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(e => e.payload);
const transfer = async (id?: string) => (await db.select().from(transfers).where(id ? eq(transfers.id, id) : undefined))[0];
const ref = (a: Agent, interactionId: string) => ({ userId: a.userId, agentSessionId: a.agentSessionId, generation: a.generation, interactionId });
const age = (column: string, seconds: number, id?: string) =>
  sql`UPDATE transfers SET ${sql(column)} = ${sql(column)} - ${seconds} * interval '1 second' ${id ? sql`WHERE id = ${id}` : sql``}`;
const terminations = async (callSid: string) => {
  const [bound] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.providerId, callSid), eq(adapterBindings.ourKind, "leg")));
  return bound ? db.select().from(commands).where(and(dsql`desired_effect->>'kind' = 'leg.terminate-obsolete'`, dsql`desired_effect->>'legId' = ${bound.ourId}`)) : [];
};

async function dispatch() {
  await dispatchCleanup(f.worker.engine, f.worker.gate, async ({ callSid }) => { ended.push(callSid); });
  await dispatchHolds(f.worker.engine, f.worker.gate, async ({ callSid, hold }) => { holds.push({ callSid, hold }); });
  await dispatchOriginations(f.worker.engine, f.worker.gate, x => originate(x));
}
async function destination(label = "Billing partner", e164 = "+27215550100", clientId = "cli_calls", maxMinutes = 30) {
  const id = "xtd_" + label.replace(/[^A-Za-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(transferDestinations).values({ id, tenantId: f.tenantId, clientId, label, e164, maxMinutes });
  return id;
}
/** A talking to the caller. */
async function onCall(callSid = CUSTOMER, agentLeg = A_LEG, email = "ann@example.com", name = "Ann") {
  const call = await f.customerCall(callSid);
  const a = await f.agent(email, name);
  const joined = await f.answer(call, a, agentLeg);
  return { call, a, joined, id: call.plan.interactionId };
}
type OnCall = Awaited<ReturnType<typeof onCall>>;
/** A transfers the caller to the destination; the executor ends A's leg and Twilio confirms it left. */
async function toExternal(s: OnCall, destinationId: string, agentLeg = A_LEG) {
  const r = await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "external", destinationId }, note: "Refund query" });
  if (r.status !== "accepted") throw new Error(r.reason);
  await dispatch();
  await f.conferenceEvent({ ...s.call.room, CallSid: agentLeg, ParticipantLabel: s.joined.plan.legId, StatusCallbackEvent: "participant-leave" });
  return r.transferId;
}
const externalLeg = async (transferId: string) => (await transfer(transferId)).externalLegId!;
/** 5f review I2: with nothing from the room saying it is ending, the rescue waits ≈ 2 s for the sweep, which decides again. */
const graceOver = async () => { await sql`UPDATE transfers SET external_ended_at = external_ended_at - interval '3 seconds' WHERE external_ended_at IS NOT NULL`;
  await sweepTransfers(f.worker.engine); };
/** The origination goes out and Twilio adds the participant (201). */
async function dialled(s: OnCall, transferId: string, callSid = EXT) {
  originate = async x => { originated.push(x); return { callSid }; };
  // One origination per second (a `cps-token` per UTC second): an earlier dial's second is made over first, so a second
  // transfer in the same test is sent now rather than on the next second's tick (a fast box dialled both inside one).
  await sql`UPDATE reservations SET window_start = window_start - interval '2 seconds' WHERE class = 'cps-token'`;
  await dispatch();
  return { legId: await externalLeg(transferId), room: s.call.room };
}
const extEvent = (room: Call["room"], legId: string, event: string, callSid = EXT, over: Record<string, string> = {}) =>
  f.conferenceEvent({ ...room, CallSid: callSid, ParticipantLabel: legId, StatusCallbackEvent: event, ...over });
async function answered(s: OnCall, destinationId: string) {
  const transferId = await toExternal(s, destinationId);
  const { legId, room } = await dialled(s, transferId);
  await f.callStatus(EXT, "ringing");
  await extEvent(room, legId, "participant-join");
  return { transferId, legId, room };
}

function reads(over: Partial<ProviderReads> = {}): ProviderReads {
  return { fetchCall: async () => ({ status: "in-progress" }), listCallRecordings: async () => [], fetchParticipant: async () => null,
    listInProgress: async () => ({ sids: [], next: null }), listParticipants: async () => [], listCalls: async () => [], ...over };
}
const get = (url: string) => new Request(`${base}${url}`, { headers: { origin: base } });
const send = (method: string, url: string, body?: unknown) => new Request(`${base}${url}`, { method,
  headers: { origin: base, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const reply = async (res: Response | Promise<Response>) => { const r = await res; return [r.status, await r.json()] as const; };
const params = (id: string) => ({ params: Promise.resolve({ id }) });
async function signIn(userId: string | null) { auth.token = userId ? (await createSession(db, userId, {})).token : undefined; }

beforeEach(async () => {
  f = await callFixture();
  engineRef.engine = f.worker.engine;
  auth.token = undefined;
  ended.length = 0; holds.length = 0; originated.length = 0;
  originate = async x => { originated.push(x); return { callSid: EXT }; };
  configureVoicemail("https://calls.test.invalid");
});

describe("M1 slice 3b: anchored external transfer (TX-8, TR-1 … TR-4)", () => {
  it("answered: the caller is held while it rings, the external party is added to the caller's conference, and the agent is out", async () => {
    const s = await onCall();
    const dest = await destination();
    const r = await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "external", destinationId: dest }, note: "Refund query" });
    expect(r).toEqual({ status: "accepted", transferId: expect.stringMatching(/^trf_/) });
    const t = await transfer();
    expect(t).toMatchObject({ kind: "external-anchored", state: "offered", destinationId: dest, maxSeconds: 1800, reservationUntil: expect.any(Date),
      externalLegId: expect.stringMatching(/^leg_/), originateCommandId: expect.stringMatching(/^cmd_/), targetUserId: null });
    expect((await db.select().from(admissions).where(eq(admissions.id, s.joined.plan.admissionId)))[0].state).toBe("refused");
    const [command] = await db.select().from(commands).where(eq(commands.id, t.originateCommandId!));
    expect(command).toMatchObject({ state: "pending", effectClass: "generative-chargeable", policyRef: dest, attemptId: null, routingGeneration: 2,
      affectedResources: [t.externalLegId] });
    expect(command.desiredEffect).toMatchObject({ kind: "participant.originate", to: "+27215550100", from: "+27100000001", maxSeconds: 1800, ringTimeoutSeconds: 30 });
    // C0 A1: nobody is dialled while the sender is still confirmed in the room.
    await dispatch();
    expect(ended).toEqual([A_LEG]);
    expect(holds).toEqual([{ callSid: CUSTOMER, hold: true }]);
    expect(originated).toEqual([]);
    await f.conferenceEvent({ ...s.call.room, CallSid: A_LEG, ParticipantLabel: s.joined.plan.legId, StatusCallbackEvent: "participant-leave" });
    const { legId, room } = await dialled(s, t.id);
    expect(originated).toEqual([{ accountSid: account, conferenceSid: "CF" + "2".repeat(32), to: "+27215550100", from: "+27100000001", label: legId,
      ringTimeoutSeconds: 30, maxSeconds: 1800 }]);
    expect((await db.select().from(commands).where(eq(commands.id, t.originateCommandId!)))[0].state).toBe("accepted");
    expect((await db.select().from(adapterBindings).where(eq(adapterBindings.ourId, legId)))[0]).toMatchObject({ providerId: EXT, ourKind: "leg" });
    // Sent once: another pass finds nothing pending.
    await dispatch();
    expect(originated).toHaveLength(1);
    // While it rings the call is nobody's offer — not the sender's (TX-5), not anyone else's.
    expect(await listOffers(f.tenantId, s.a.userId)).toEqual([]);
    expect(await listOffers(f.tenantId, "usr_staff0xxxxxxxxxx")).toEqual([]);
    await f.callStatus(EXT, "ringing");
    expect((await transfer()).alertedAt).toBeInstanceOf(Date);
    expect(await events("transfer.alerting")).toEqual([expect.objectContaining({ alertingPointBy: "external-ringing", setupSeconds: expect.any(Number) })]);
    expect((await db.select().from(legs).where(eq(legs.id, legId)))[0].state).toBe("ringing");
    await extEvent(room, legId, "participant-join");
    expect(await transfer()).toMatchObject({ state: "completed", acceptedAt: expect.any(Date), resolvedAt: expect.any(Date) });
    expect(await events("transfer.completed")).toEqual([expect.objectContaining({ kind: "external-anchored", destinationId: dest,
      setupSeconds: expect.any(Number), alertingSeconds: expect.any(Number), alertingPointBy: "external-ringing", maxSeconds: 1800 })]);
    await dispatch();
    expect(holds.at(-1)).toEqual({ callSid: CUSTOMER, hold: false });
    // Anchored: the call stays ours and live, and is still nobody's offer.
    expect((await db.select().from(interactions))[0].state).toBe("live");
    expect(await listOffers(f.tenantId, "usr_staff0xxxxxxxxxx")).toEqual([]);
    expect(await f.acceptOffer({ userId: "usr_staff0xxxxxxxxxx", agentSessionId: "ses_staff0xxxxxxxxxx", generation: 1, interactionId: s.id }))
      .toEqual({ status: "refused", reason: "offer_gone" });
    expect(await hangUp(f.worker.engine, ref(s.a, s.id))).toEqual({ status: "refused", reason: "not_on_call" });
    // The timeline shows the external leg.
    const detail = await callDetail({ id: s.a.userId, role: "member" }, s.id);
    const types = detail!.timeline.map(e => `${e.type}:${e.legRole ?? ""}`);
    expect(types).toEqual(expect.arrayContaining(["transfer.initiated:external", "transfer.alerting:external", "member.joined:external", "transfer.completed:external"]));
    expect(detail!.timeline.find(e => e.type === "transfer.initiated")!.detail).toContain("Billing partner");
    // TX-1: the customer leaves; the conference ends; the external leg is ended with the call.
    await f.conferenceEvent({ ...room, CallSid: CUSTOMER, ParticipantLabel: s.call.plan.legId, StatusCallbackEvent: "participant-leave" });
    await f.conferenceEvent({ ...room, StatusCallbackEvent: "conference-end" });
    expect((await db.select().from(interactions))[0].state).toBe("closed");
    expect(await terminations(EXT)).toHaveLength(1);
    await dispatch();
    expect(ended).toContain(EXT);
    await extEvent(room, legId, "participant-leave");
    await f.callStatus(EXT, "completed");
    expect((await db.select().from(legs).where(eq(legs.id, legId)))[0].state).toBe("ended");
    expect(await events("interaction.rescued")).toEqual([]);
    expect(await events("transfer.external_ended")).toHaveLength(1);
  });

  it("REVIEW-2 IA/m6: on Twilio a destination with no rate is refused rate_unavailable at once (the agent is told so), looked up in the background, and the next try goes", async () => {
    const { ratesFor } = await import("@/lib/outbound/billing");
    const { configureTerminationLookup, settleRateWarmups } = await import("@/lib/outbound/rate-warm");
    const { onePrice } = await import("@/lib/test/outbound");
    await sql`DELETE FROM call_rates WHERE driver = 'twilio' AND component = 'termination'`;
    const s = await onCall();
    const dest = await destination("London office", "+442071838750");
    try {
      const asked: string[] = [];
      // The look-up starts after the refusal returns (the destination's country is read first, unawaited), so
      // `settleRateWarmups()` alone may find nothing in flight yet: wait for it to be asked first (review F1b).
      let called!: () => void;
      const looked = new Promise<void>(resolve => { called = resolve; });
      configureTerminationLookup(async country => { asked.push(country); called(); return onePrice(country, 0.3); });
      expect(await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "external", destinationId: dest }, note: null }))
        .toEqual({ status: "refused", reason: "rate_unavailable" });
      expect((await events("transfer.external_refused")).map(p => p.reason)).toEqual(["rate_unavailable"]);
      expect(await db.select().from(transfers)).toEqual([]);
      await looked;
      await settleRateWarmups();
      expect(asked).toEqual(["GB"]);
      // 0081: kept as the country's price list, and the destination priced at its own entry.
      expect(await ratesFor(db, "twilio", "GB", "landline", "*", { to: "+442071838750", from: null }))
        .toMatchObject({ termination: { usdPerMin: 0.3, source: "looked-up" } });
      expect(await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "external", destinationId: dest }, note: null }))
        .toMatchObject({ status: "accepted" });
      // The route says it in words the console shows.
      const words = (await import("@/lib/outbound/rule-words")).RULE_WORDS;
      expect(words.rate_unavailable).toMatch(/couldn’t find out what a call to that country costs/);
    } finally { configureTerminationLookup(null); }
  });

  it("no answer after it rang: fails no-answer and the caller comes back to the sender, who takes it", async () => {
    const s = await onCall();
    const t = await toExternal(s, await destination());
    await dialled(s, t);
    await f.callStatus(EXT, "ringing");
    await f.callStatus(EXT, "no-answer");
    expect(await transfer()).toMatchObject({ state: "failed", failureCause: "no-answer", returnTarget: "originator", returnState: "offered" });
    expect(await events("transfer.failed")).toEqual([expect.objectContaining({ kind: "external-anchored", cause: "no-answer", providerStatus: "no-answer",
      returnTarget: "originator", alertingSeconds: expect.any(Number) })]);
    // The leg had already ended at the provider: nothing to terminate.
    expect(await terminations(EXT)).toEqual([]);
    expect(await listOffers(f.tenantId, s.a.userId)).toEqual([expect.objectContaining({ interactionId: s.id, returned: { cause: "no-answer" }, transfer: null })]);
    await f.answer(s.call, s.a, "CA" + "6".repeat(32));
    expect(await transfer()).toMatchObject({ returnState: "connected" });
    await dispatch();
    expect(holds.at(-1)).toEqual({ callSid: CUSTOMER, hold: false });
  });

  it("the alerting timer: 20 s of ringing without an answer fails no-answer and ends the ringing leg", async () => {
    const s = await onCall();
    const t = await toExternal(s, await destination());
    await dialled(s, t);
    await f.callStatus(EXT, "ringing");
    await age("alerted_at", 19);
    await sweepTransfers(f.worker.engine);
    expect((await transfer()).state).toBe("offered");
    await age("alerted_at", 1.1);
    await sweepTransfers(f.worker.engine);
    expect(await transfer()).toMatchObject({ state: "failed", failureCause: "no-answer", returnTarget: "originator" });
    expect(await terminations(EXT)).toHaveLength(1);
    await dispatch();
    expect(ended).toContain(EXT);
    // A late answer after the failure is an obsolete member, never the caller's new party.
    const legId = await externalLeg(t);
    await extEvent(s.call.room, legId, "participant-join");
    expect((await transfer()).state).toBe("failed");
    expect((await db.select().from(admissions).where(eq(admissions.legId, legId)))[0].state).toBe("refused");
  });

  it("busy is the endpoint refusing: failed refused, back to the sender; tw-callee (real Twilio, int_ecy2LsFRUvnLPgJB): even when its participant-leave lands BEFORE its busy status, refused, not setup", async () => {
    const s = await onCall();
    const t = await toExternal(s, await destination());
    await dialled(s, t);
    const legId = await externalLeg(t);
    // Twilio posted the never-joined participant's leave 75 ms before the call's `busy`.
    await extEvent(s.call.room, legId, "participant-leave");
    await f.callStatus(EXT, "busy");
    expect(await transfer()).toMatchObject({ state: "failed", failureCause: "refused", returnTarget: "originator" });
    expect((await events("transfer.failed"))[0]).toMatchObject({ cause: "refused", providerStatus: "busy", alertingSeconds: null });
  });

  it("…and a leave with no final status after it still fails at the setup timer (the backstop for a status that never comes)", async () => {
    const s = await onCall();
    const t = await toExternal(s, await destination());
    await dialled(s, t);
    await extEvent(s.call.room, await externalLeg(t), "participant-leave");
    expect((await transfer()).state).toBe("offered");
    await age("initiated_at", 10.5);
    await sweepTransfers(f.worker.engine);
    expect(await transfer()).toMatchObject({ state: "failed", failureCause: "setup", returnTarget: "originator" });
  });

  it("a call that fails before it rings is setup; so is a setup timer that runs out, which also ends the leg", async () => {
    const s = await onCall();
    const t = await toExternal(s, await destination());
    await dialled(s, t);
    await f.callStatus(EXT, "failed");
    expect(await transfer()).toMatchObject({ state: "failed", failureCause: "setup" });

    await f.callStatus(CUSTOMER, "completed");
    const s2 = await onCall("CA" + "2".repeat(32), "CA" + "8".repeat(32), "bob@example.com", "Bob");
    const t2 = await toExternal(s2, (await db.select().from(transferDestinations))[0].id, "CA" + "8".repeat(32));
    await dialled(s2, t2, "CA" + "f".repeat(32));
    await age("initiated_at", 10.5, t2);
    await sweepTransfers(f.worker.engine);
    expect(await transfer(t2)).toMatchObject({ state: "failed", failureCause: "setup", alertedAt: null });
    expect(await terminations("CA" + "f".repeat(32))).toHaveLength(1);
  });

  /**
   * Twilio refuses an outside number whose country the account's geo permissions block (21215) — the same
   * originate path as an outbound call's customer. Named, with the country, so the sender's console says why the caller
   * came back (never "not answered"), and the engine's reading of that country is blocked at once.
   */
  it("the provider refuses the outside number's country (Twilio's geo permissions): named, and the caller comes back saying so", async () => {
    const s = await onCall();
    await toExternal(s, await destination());
    originate = async x => { originated.push(x); throw Object.assign(new Error("Account not authorized to call +27…"), { status: 400, code: 21215, refusal: "provider_country_blocked" }); };
    await dispatch();
    const row = await transfer();
    const [command] = await db.select().from(commands).where(eq(commands.id, row.originateCommandId!));
    expect(command).toMatchObject({ state: "failed", failureReason: "provider_country_blocked:ZA" });
    await sweepTransfers(f.worker.engine);
    expect(await transfer()).toMatchObject({ state: "failed", failureCause: "setup", returnTarget: "originator" });
    expect(await events("transfer.failed")).toEqual([expect.objectContaining({ cause: "setup", originateRefused: "provider_country_blocked:ZA" })]);
    expect(await listOffers(f.tenantId, s.a.userId)).toEqual([expect.objectContaining({ interactionId: s.id,
      returned: { cause: "setup", refused: "provider_country_blocked:ZA" } })]);
  });

  it("the caller hangs up while the external number rings: cancelled, not failed, and the ringing leg is ended", async () => {
    const s = await onCall();
    const t = await toExternal(s, await destination());
    await dialled(s, t);
    await f.callStatus(EXT, "ringing");
    await f.callStatus(CUSTOMER, "completed");
    expect((await db.select().from(interactions))[0].state).toBe("closed");
    expect(await transfer()).toMatchObject({ state: "cancelled", returnTarget: null });
    expect(await events("transfer.cancelled")).toEqual([expect.objectContaining({ reason: "call-ended", phase: "target" })]);
    expect(await events("transfer.failed")).toEqual([]);
    expect(await terminations(EXT)).toHaveLength(1);
    await dispatch();
    expect(ended).toContain(EXT);
    // Its end arriving afterwards changes nothing.
    await f.callStatus(EXT, "completed");
    expect(await events("transfer.failed")).toEqual([]);
    expect(await listOffers(f.tenantId, s.a.userId)).toEqual([]);
  });

  it("the sender has gone when it fails: the caller goes to the originating queue as a new visit, age kept", async () => {
    const s = await onCall();
    const t = await toExternal(s, await destination());
    await dialled(s, t);
    await sql`UPDATE agent_sessions SET state = 'ended', ended_at = clock_timestamp() WHERE id = ${s.a.agentSessionId}`;
    await f.callStatus(EXT, "no-answer");
    expect(await transfer()).toMatchObject({ state: "failed", returnTarget: "queue", returnVisitId: expect.stringMatching(/^qvs_/) });
    const visits = await db.select().from(queueVisits).orderBy(queueVisits.createdAt);
    expect(visits[1]).toMatchObject({ cause: "transfer-return", state: "waiting", transferId: t });
    expect(visits[1].orderingAt?.getTime()).toBe(visits[0].enteredAt.getTime());
    expect(await listOffers(f.tenantId, "usr_staff0xxxxxxxxxx")).toEqual([expect.objectContaining({ interactionId: s.id, transfer: null, returned: null })]);
  });

  it("max wait: no queue clock runs while it rings; after a return to the queue, max wait protects the caller", async () => {
    const s = await onCall();
    const t = await toExternal(s, await destination());
    await dialled(s, t);
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '1 hour'`;
    await sweepQueueVisits(f.worker.engine);
    expect(await db.select().from(queueVisits).where(eq(queueVisits.exitReason, "timed-out"))).toEqual([]);
    await sql`UPDATE agent_sessions SET state = 'ended', ended_at = clock_timestamp() WHERE id = ${s.a.agentSessionId}`;
    await f.callStatus(EXT, "busy");
    const [visit] = await db.select().from(queueVisits).where(eq(queueVisits.state, "waiting"));
    expect(visit).toMatchObject({ cause: "transfer-return" });
    await sql`UPDATE queue_visits SET entered_at = clock_timestamp() - interval '121 seconds' WHERE id = ${visit.id}`;
    await sweepQueueVisits(f.worker.engine);
    expect((await db.select().from(queueVisits).where(eq(queueVisits.id, visit.id)))[0]).toMatchObject({ exitReason: "timed-out", next: "voicemail" });
    const sent: string[] = [];
    await dispatchRedirects(f.worker.engine, f.worker.gate, async ({ callSid }) => { sent.push(callSid); });
    expect(sent).toEqual([CUSTOMER]);
    void t;
  });

  it("the duration cap: the engine ends the external leg at its cap, and the caller is rescued back to the queue (TX-2)", async () => {
    const s = await onCall();
    const { transferId, legId, room } = await answered(s, await destination("Short partner", "+27215550199", "cli_calls", 5));
    expect((await transfer()).maxSeconds).toBe(300);
    await age("accepted_at", 299);
    await sweepTransfers(f.worker.engine);
    expect((await transfer()).cappedAt).toBeNull();
    await age("accepted_at", 2);
    await sweepTransfers(f.worker.engine);
    expect((await transfer()).cappedAt).toBeInstanceOf(Date);
    expect(await events("transfer.external_capped")).toEqual([expect.objectContaining({ transferId, maxSeconds: 300 })]);
    await dispatch();
    expect(ended).toContain(EXT);
    // Twilio: the participant leaves and its call completes, in either order.
    await extEvent(room, legId, "participant-leave");
    await f.callStatus(EXT, "completed");
    // 5f review I2: nothing from the room says it is ending, so the rescue waits ≈ 2 s for the sweep to decide again.
    expect(await transfer()).toMatchObject({ externalEndedAt: expect.any(Date), rescueVisitId: null });
    expect(await events("interaction.rescued")).toEqual([]);
    await graceOver();
    expect(await transfer()).toMatchObject({ externalEndedAt: expect.any(Date), rescueVisitId: expect.stringMatching(/^qvs_/) });
    expect(await events("interaction.rescued")).toEqual([expect.objectContaining({ cause: "transferee-departed", ageKept: true })]);
    expect((await events("transfer.external_ended"))[0]).toMatchObject({ capped: true });
    await dispatch();
    expect(holds.at(-1)).toEqual({ callSid: CUSTOMER, hold: true });
    const [visit] = await db.select().from(queueVisits).where(eq(queueVisits.state, "waiting"));
    expect(visit).toMatchObject({ cause: "rescue", transferId });
    expect(await listOffers(f.tenantId, "usr_staff0xxxxxxxxxx")).toEqual([expect.objectContaining({ interactionId: s.id })]);
    // A new agent takes the rescued caller and the hold lifts.
    const c = await f.agent("cat@example.com", "Cat");
    await f.answer(s.call, c, "CA" + "7".repeat(32));
    await dispatch();
    expect(holds.at(-1)).toEqual({ callSid: CUSTOMER, hold: false });
  });

  it("the external party hangs up first: the caller is never stranded (TX-2), once", async () => {
    const s = await onCall();
    const { legId, room } = await answered(s, await destination());
    await f.callStatus(EXT, "completed");
    await extEvent(room, legId, "participant-leave", EXT, { ReasonParticipantLeft: "participant_hung_up" });
    expect((await db.select().from(interactions))[0].state).toBe("live");
    // 5f review I2: deferred ≈ 2 s — the room has said nothing of ending — then rescued once by the sweep.
    expect(await events("interaction.rescued")).toEqual([]);
    await graceOver();
    await graceOver();
    expect(await events("interaction.rescued")).toHaveLength(1);
    expect(await db.select().from(queueVisits).where(eq(queueVisits.state, "waiting"))).toHaveLength(1);
    expect(await listOffers(f.tenantId, "usr_staff0xxxxxxxxxx")).toEqual([expect.objectContaining({ interactionId: s.id })]);
  });

  it("the customer hangs up and the external party's leave is applied before the room's end: no rescue, and the leg ends with the call", async () => {
    const s = await onCall();
    const { legId, room } = await answered(s, await destination());
    await f.conferenceEvent({ ...room, CallSid: CUSTOMER, ParticipantLabel: s.call.plan.legId, StatusCallbackEvent: "participant-leave" });
    await extEvent(room, legId, "participant-leave");
    await f.conferenceEvent({ ...room, StatusCallbackEvent: "conference-end" });
    expect(await events("interaction.rescued")).toEqual([]);
    expect(await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).toEqual([]);
    expect((await db.select().from(interactions))[0].state).toBe("closed");
    expect(await terminations(EXT)).toHaveLength(1);
  });

  it("5f real Twilio (int_HKdpAF1F3dQhRF4A): the caller hangs up and the outside party's leave — the room ended by the caller's exit — is applied BEFORE the caller's: no rescue", async () => {
    const s = await onCall();
    const { legId, room } = await answered(s, await destination());
    // As Twilio posted it: the outside party's leave (seq after the caller's, applied first) says the conference was
    // ended by its moderator — the caller, whose exit ends the room — not that the outside party hung up.
    await extEvent(room, legId, "participant-leave", EXT, { ReasonParticipantLeft: "moderator_ended_conference" });
    expect(await events("interaction.rescued")).toEqual([]);
    await f.conferenceEvent({ ...room, CallSid: CUSTOMER, ParticipantLabel: s.call.plan.legId, StatusCallbackEvent: "participant-leave", ReasonParticipantLeft: "participant_hung_up" });
    await f.conferenceEvent({ ...room, StatusCallbackEvent: "conference-end" });
    expect(await events("interaction.rescued")).toEqual([]);
    expect(await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).toEqual([]);
    expect((await db.select().from(interactions))[0].state).toBe("closed");
  });

  it("5f review I2: the outside leg's call status `completed` applied before any leave, then the caller's leave and the room's end — never rescued", async () => {
    const s = await onCall();
    const { legId, room } = await answered(s, await destination());
    await f.callStatus(EXT, "completed");
    expect(await events("interaction.rescued")).toEqual([]);
    await f.conferenceEvent({ ...room, CallSid: CUSTOMER, ParticipantLabel: s.call.plan.legId, StatusCallbackEvent: "participant-leave", ReasonParticipantLeft: "participant_hung_up" });
    await extEvent(room, legId, "participant-leave", EXT, { ReasonParticipantLeft: "moderator_ended_conference" });
    await f.conferenceEvent({ ...room, StatusCallbackEvent: "conference-end" });
    await graceOver();
    expect(await events("interaction.rescued")).toEqual([]);
    expect(await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).toEqual([]);
    expect((await db.select().from(interactions))[0].state).toBe("closed");
  });

  it("5f review I2: the status first and the caller's leave already received but not yet applied — decided TX-1 at the sweep, no rescue", async () => {
    const s = await onCall();
    await answered(s, await destination());
    await f.callStatus(EXT, "completed");
    // The caller's leave is in (received), not yet applied — as when two webhooks land in one batch.
    const [made] = await sql`INSERT INTO observations SELECT (jsonb_populate_record(NULL::observations, to_jsonb(o) || jsonb_build_object('id', 'obs_receivedcallerleave',
        'type', 'member.left', 'applied_at', NULL, 'inbox_id', NULL, 'sequence_in_scope', NULL, 'received_at', clock_timestamp(),
        'payload', '{"providerReason":"participant_hung_up","reasonClass":"hung-up"}'::jsonb))).*
      FROM observations o JOIN legs l ON l.id = o.leg_id WHERE l.role = 'customer' AND o.type = 'member.joined' LIMIT 1 RETURNING id`;
    expect(made).toBeTruthy();
    await graceOver();
    expect(await events("interaction.rescued")).toEqual([]);
  });

  it("allowlist: the route refuses a typed number, and only this client's live destinations are dialled — re-checked at the fence", async () => {
    const s = await onCall();
    const dest = await destination();
    await db.insert(clients).values({ id: "cli_other", tenantId: f.tenantId, name: "Other" });
    const foreign = await destination("Other client line", "+27215550111", "cli_other");
    await signIn(s.a.userId);
    const body = (target: unknown) => ({ agentSessionId: s.a.agentSessionId, generation: s.a.generation, interactionId: s.id, target });
    expect((await reply(transferRoute.POST(send("POST", "/api/agent/transfer", body({ kind: "external", e164: "+27215550100" })))))[0]).toBe(400);
    expect((await reply(transferRoute.POST(send("POST", "/api/agent/transfer", body({ kind: "external", destinationId: dest, e164: "+27829999999" })))))[0]).toBe(400);
    expect(await reply(transferRoute.POST(send("POST", "/api/agent/transfer", body({ kind: "external", destinationId: foreign })))))
      .toEqual([409, { code: "target_unavailable" }]);
    await sql`UPDATE transfer_destinations SET archived_at = clock_timestamp(), archived_by = ${s.a.userId} WHERE id = ${dest}`;
    expect(await reply(transferRoute.POST(send("POST", "/api/agent/transfer", body({ kind: "external", destinationId: dest })))))
      .toEqual([409, { code: "target_unavailable" }]);
    expect(await events("transfer.external_refused")).toHaveLength(2);
    expect(await transfer()).toBeUndefined();
    // The picker lists the tenant's live destinations only.
    // Stage 1e: each with its own time limit, which the picker shows ("up to 45 min").
    const live = await destination("Legal desk", "+27215550122", "cli_calls", 45);
    const [, targets] = await reply(targetsRoute.GET(get(`/api/agent/transfer-targets?agentSessionId=${s.a.agentSessionId}&generation=${s.a.generation}`)));
    expect(targets.external).toEqual([{ id: live, label: "Legal desk", e164: "+27215550122", maxMinutes: 45, display: "+27 21 555 0122" },
      { id: foreign, label: "Other client line", e164: "+27215550111", maxMinutes: 30, display: "+27 21 555 0111" }]);
    // Accepted by the decision, then removed before dispatch: the fence refuses, nothing is dialled, and it fails at once.
    const [status, accepted] = await reply(transferRoute.POST(send("POST", "/api/agent/transfer", body({ kind: "external", destinationId: live }))));
    expect(status).toBe(202);
    await sql`UPDATE transfer_destinations SET archived_at = clock_timestamp(), archived_by = ${s.a.userId} WHERE id = ${live}`;
    await dispatch();
    await f.conferenceEvent({ ...s.call.room, CallSid: A_LEG, ParticipantLabel: s.joined.plan.legId, StatusCallbackEvent: "participant-leave" });
    await dispatch();
    expect(originated).toEqual([]);
    const row = await transfer(accepted.transferId);
    expect((await db.select().from(commands).where(eq(commands.id, row.originateCommandId!)))[0])
      .toMatchObject({ state: "failed", failureReason: "origination_fence_refused:destination" });
    expect(await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, row.originateCommandId!))).toEqual([]);
    await sweepTransfers(f.worker.engine);
    expect(await transfer(accepted.transferId)).toMatchObject({ state: "failed", failureCause: "setup", returnTarget: "originator" });
    expect((await db.select().from(legs).where(eq(legs.id, row.externalLegId!)))[0]).toMatchObject({ state: "ended", endCause: "not-originated" });
  });

  it("bounds: a client's external legs that may still be live are capped, and a leg that ended frees its slot", async () => {
    const dest = await destination();
    const sids: string[] = [];
    for (let i = 0; i < EXTERNAL_CONCURRENT_LEGS_PER_CLIENT; i++) {
      const s = await onCall("CA" + String(i + 2).repeat(32), "CA" + String.fromCharCode(97 + i).repeat(32), `a${"abc"[i]}@example.com`, `Agent ${i}`);
      const t = await toExternal(s, dest, "CA" + String.fromCharCode(97 + i).repeat(32));
      const sid = "CA" + "d".repeat(31) + String(i);
      await dialled(s, t, sid);
      sids.push(sid);
    }
    const s = await onCall("CA" + "5".repeat(32), "CA" + "0".repeat(32), "dee@example.com", "Dee");
    // 0081: on Twilio there is no outbound profile capping live legs at 3 (that is Telnyx's), so the client's own limit is the
    // bound: two live calls at once is three originations, outbound and outside transfers together (`originationsCap`).
    await sql`INSERT INTO outbound_limits (client_id, tenant_id, live_calls, dials_per_day, budget_usd_per_day, updated_by)
      SELECT id, tenant_id, 2, 1000, 50, ${s.a.userId} FROM clients`;
    // Its own reason, not "that target is unavailable": another outside number would be refused the same way.
    expect(await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "external", destinationId: dest }, note: null }))
      .toEqual({ status: "refused", reason: "outside_limit" });
    expect((await events("transfer.external_refused")).at(-1)).toMatchObject({ reason: "concurrency" });
    await f.callStatus(sids[0], "busy");
    expect((await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "external", destinationId: dest }, note: null })).status).toBe("accepted");
  });

  it("a lost origination response: callbacks wait, the reconciler binds the call by its label, and the transfer completes", async () => {
    const s = await onCall();
    const t = await toExternal(s, await destination());
    originate = async x => { originated.push(x); throw new Error("socket hang up"); };
    await dispatch();
    const row = await transfer();
    expect((await db.select().from(commands).where(eq(commands.id, row.originateCommandId!)))[0].state).toBe("uncertain");
    expect(await db.select().from(adapterBindings).where(eq(adapterBindings.ourId, row.externalLegId!))).toEqual([]);
    // Never re-sent.
    await dispatch();
    expect(originated).toHaveLength(1);
    // Twilio's callbacks for the unbound CallSid are held, not quarantined.
    await f.callStatus(EXT, "ringing");
    await extEvent(s.call.room, row.externalLegId!, "participant-join");
    expect((await db.select().from(observationInbox).where(eq(observationInbox.state, "quarantined")))).toEqual([]);
    expect((await transfer()).state).toBe("offered");
    // RN-8 step 1: the room's participants carry our leg id as the label.
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'`;
    await reconcileUncertain(f.worker.engine, f.worker.gate.owner, reads({ listParticipants: async () => [{ callSid: "CA" + "3".repeat(32), label: "leg_other" },
      { callSid: EXT, label: row.externalLegId }] }));
    expect((await db.select().from(commands).where(eq(commands.id, row.originateCommandId!)))[0].state).toBe("accepted");
    expect(await events("origination.correlated")).toEqual([expect.objectContaining({ by: "participant-label" })]);
    await normalizePendingCallStatusReceipts(account);
    await normalizePendingConferenceReceipts(account);
    await correlateInbox(f.worker.engine);
    expect(await transfer()).toMatchObject({ state: "completed", alertedAt: expect.any(Date) });
    void t;
  });

  it("a lost response after the transfer failed: the reconciler finds the leg by the call list and ends it", async () => {
    const s = await onCall();
    await toExternal(s, await destination());
    originate = async x => { originated.push(x); throw new Error("timeout"); };
    await dispatch();
    await age("initiated_at", 11);
    await sweepTransfers(f.worker.engine);
    const row = await transfer();
    expect(row).toMatchObject({ state: "failed", failureCause: "setup" });
    // The termination queued without a binding cannot be sent.
    await dispatch();
    expect(ended).not.toContain(EXT);
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'
      WHERE command_id = ${row.originateCommandId}`;
    // Two unbound calls would be ambiguous: nothing is bound.
    const two = reads({ listCalls: async () => [{ sid: EXT, status: "ringing" }, { sid: "CA" + "c".repeat(32), status: "ringing" }] });
    await reconcileUncertain(f.worker.engine, f.worker.gate.owner, two);
    expect(await db.select().from(adapterBindings).where(eq(adapterBindings.ourId, row.externalLegId!))).toEqual([]);
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '60 seconds', dispatched_at = dispatched_at - interval '60 seconds'
      WHERE command_id = ${row.originateCommandId}`;
    // By then the unsendable termination has missed its deadline (the deadline sweep failed it, unsent).
    await sql`UPDATE commands SET state = 'failed', failure_reason = 'effect_deadline_exceeded'
      WHERE desired_effect->>'kind' = 'leg.terminate-obsolete' AND desired_effect->>'legId' = ${row.externalLegId}`;
    await reconcileUncertain(f.worker.engine, f.worker.gate.owner, reads({ listCalls: async () => [{ sid: EXT, status: "ringing" }] }));
    expect(await events("origination.correlated")).toEqual([expect.objectContaining({ by: "call-list" })]);
    expect(await events("origination.late_leg_ended")).toHaveLength(1);
    await dispatch();
    expect(ended).toContain(EXT);
  });

  it("review DQ A1: a termination still pending but past its deadline does not stop the late leg being ended", async () => {
    const s = await onCall();
    await toExternal(s, await destination());
    originate = async x => { originated.push(x); throw new Error("timeout"); };
    await dispatch();
    await age("initiated_at", 11);
    await sweepTransfers(f.worker.engine);
    const row = await transfer();
    expect(row).toMatchObject({ state: "failed", failureCause: "setup" });
    // The termination queued without a binding cannot be sent.
    await dispatch();
    expect(ended).not.toContain(EXT);
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'
      WHERE command_id = ${row.originateCommandId}`;
    // Two unbound calls would be ambiguous: nothing is bound.
    const two = reads({ listCalls: async () => [{ sid: EXT, status: "ringing" }, { sid: "CA" + "c".repeat(32), status: "ringing" }] });
    await reconcileUncertain(f.worker.engine, f.worker.gate.owner, two);
    expect(await db.select().from(adapterBindings).where(eq(adapterBindings.ourId, row.externalLegId!))).toEqual([]);
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '60 seconds', dispatched_at = dispatched_at - interval '60 seconds'
      WHERE command_id = ${row.originateCommandId}`;
    // By then the unsendable termination has missed its deadline (the deadline sweep failed it, unsent).
    // The dead window: the unsendable termination is past its deadline but the sweep has not failed it yet.
    await sql`UPDATE commands SET deadline = clock_timestamp() - interval '1 second'
      WHERE desired_effect->>'kind' = 'leg.terminate-obsolete' AND desired_effect->>'legId' = ${row.externalLegId} AND state = 'pending'`;
    await reconcileUncertain(f.worker.engine, f.worker.gate.owner, reads({ listCalls: async () => [{ sid: EXT, status: "ringing" }] }));
    expect(await events("origination.correlated")).toEqual([expect.objectContaining({ by: "call-list" })]);
    expect(await events("origination.late_leg_ended")).toHaveLength(1);
    await dispatch();
    expect(ended).toContain(EXT);
  });
});

describe("M1 slice 3b: the manager allowlist", () => {
  it("a manager adds, renames and removes destinations; duplicates, our own numbers and agents are refused", async () => {
    const admin = "usr_adminxxxxxxxxxxx";
    await db.insert(users).values({ id: admin, email: "admin@cape.test", name: "Ada Admin", role: "admin" });
    const agent = await f.agent("ann@example.com", "Ann");
    await signIn(agent.userId);
    expect((await reply(destinationsRoute.GET(get("/api/admin/destinations"))))[0]).toBe(403);
    expect((await reply(destinationsRoute.POST(send("POST", "/api/admin/destinations", { label: "X", e164: "+27215550100" }))))[0]).toBe(403);
    await signIn(admin);
    const [created, { destination }] = await reply(destinationsRoute.POST(send("POST", "/api/admin/destinations", { label: "Billing partner", e164: "+27 21 555 0100", maxMinutes: 45 })));
    expect(created).toBe(201);
    expect(destination).toMatchObject({ id: expect.stringMatching(/^xtd_/), label: "Billing partner", e164: "+27215550100", maxMinutes: 45 });
    expect(await reply(destinationsRoute.POST(send("POST", "/api/admin/destinations", { label: "Again", e164: "+27215550100" })))).toEqual([409, { code: "destination_exists" }]);
    expect(await reply(destinationsRoute.POST(send("POST", "/api/admin/destinations", { label: "Loop", e164: "+27100000001" })))).toEqual([409, { code: "own_number" }]);
    expect(await reply(destinationsRoute.POST(send("POST", "/api/admin/destinations", { label: "National", e164: "021 555 0100" })))).toEqual([409, { code: "destination_exists" }]);
    expect((await reply(destinationsRoute.POST(send("POST", "/api/admin/destinations", { label: "Bad", e164: "hello" }))))[0]).toBe(400);
    expect((await reply(destinationsRoute.POST(send("POST", "/api/admin/destinations", { label: "Long", e164: "+27215550101", maxMinutes: 121 }))))[0]).toBe(400);
    expect(await reply(destinationRoute.PATCH(send("PATCH", `/api/admin/destinations/${destination.id}`, { label: "Billing (partner)", maxMinutes: 20 }), params(destination.id))))
      .toEqual([200, { destination: expect.objectContaining({ label: "Billing (partner)", maxMinutes: 20, e164: "+27215550100" }) }]);
    expect((await reply(destinationRoute.PATCH(send("PATCH", `/api/admin/destinations/${destination.id}`, { e164: "+27829999999" }), params(destination.id))))[0]).toBe(400);
    expect(await reply(destinationsRoute.GET(get("/api/admin/destinations")))).toEqual([200, { destinations: [expect.objectContaining({ id: destination.id })], homeCountry: "ZA" }]);
    expect(await reply(destinationRoute.DELETE(send("DELETE", `/api/admin/destinations/${destination.id}`), params(destination.id)))).toEqual([200, { ok: true }]);
    expect(await reply(destinationsRoute.GET(get("/api/admin/destinations")))).toEqual([200, { destinations: [], homeCountry: "ZA" }]);
    expect(await reply(destinationRoute.DELETE(send("DELETE", `/api/admin/destinations/${destination.id}`), params(destination.id)))).toEqual([404, { code: "not_found" }]);
    // The number can be listed again once removed; the archived row is kept.
    expect((await reply(destinationsRoute.POST(send("POST", "/api/admin/destinations", { label: "Billing partner", e164: "+27215550100" }))))[0]).toBe(201);
    expect(await db.select().from(transferDestinations)).toHaveLength(2);
    const actions = (await sql`SELECT action FROM access_log ORDER BY id`).map(r => r.action);
    expect(actions).toEqual(["admin.transfer_destination.add", "admin.transfer_destination.update", "admin.transfer_destination.remove", "admin.transfer_destination.add"]);
  });
});

/**
 * Plan 03 P4 (stage 3d): the external leg on the `06` §11 cost ledger (RSV-13/RSV-14), on Twilio — the outbound kind
 * is `app/api/voice/telnyx/reservations.int.test.ts`. Held in the transfer decision, converted with `submitted`,
 * released only on never-executed proof, kept on unknown, settled when the leg ends.
 */
describe("stage 3d: an external transfer's reservations (06 §11)", () => {
  const ledger = async () => (await sql<{ id: string; class: string; state: string; amount: string; scope_keys: string[]; command_id: string | null;
    subject_class: string; subject_ref: string; released_reason: string | null; settle_source: string | null }[]>`SELECT id, class, state, amount::text, scope_keys,
    command_id, subject_class, subject_ref, released_reason, settle_source FROM reservations ORDER BY class, held_at`);
  const ledgerEvents = async () => (await sql<{ type: string; class: string }[]>`SELECT type, class FROM reservation_events ORDER BY id`).map(r => `${r.type}:${r.class}`);
  const tenantKey = () => `tenant:${f.tenantId}`;
  const accountKey = `account:twilio:${account}`, profileKey = `profile:twilio:${account}:outbound`;

  it("RSV-1/4/13/14: the transfer decision holds the leg and its bounded maximum on every scope; the command declares both, and the fence commits them with `submitted`", async () => {
    const s = await onCall();
    const transferId = await toExternal(s, await destination());
    const legId = await externalLeg(transferId);
    const [cmd] = await db.select().from(commands).where(eq(commands.id, (await transfer(transferId)).originateCommandId!));
    const held = await ledger();
    expect(held.map(r => [r.class, r.state, r.subject_class, r.subject_ref, r.command_id])).toEqual([
      ["leg-concurrency", "held", "external-transfer", legId, cmd.id], ["spend", "held", "external-transfer", legId, cmd.id]]);
    expect(held[0].scope_keys).toEqual([tenantKey(), "client:cli_calls", accountKey, profileKey]);
    expect(held[1].scope_keys).toEqual([tenantKey(), "client:cli_calls", accountKey]);
    // RSV-14 / RSV-5: the transferee's minutes and their conference seat for the 30-minute cap, its dispatch and ring
    // (1 840 s = 31 billed minutes) at the test world's Twilio rates — termination 0.05, the leg fee and the seat 0.004 each.
    expect(held[1].amount).toBe("1.798000");
    expect(cmd.reservationRefs.map(r => [r.reservationId, r.class])).toEqual(held.map(r => [r.id, r.class]));
    await dialled(s, transferId);
    expect((await ledger()).map(r => [r.class, r.state])).toEqual([["cps-token", "committed"], ["leg-concurrency", "committed"], ["spend", "committed"]]);
    expect(await ledgerEvents()).toEqual(["held:leg-concurrency", "held:spend", "committed:cps-token", "committed:leg-concurrency", "committed:spend"]);
  });

  it("RSV-8: a provider's 4xx is never-executed proof — the committed leg and spend are released; the rate token is not (RSV-12)", async () => {
    const s = await onCall();
    const transferId = await toExternal(s, await destination());
    originate = async x => { originated.push(x); throw Object.assign(new Error("refused"), { status: 403 }); };
    await dispatch();
    expect(originated).toHaveLength(1);
    expect((await ledger()).map(r => [r.class, r.state, r.released_reason])).toEqual([["cps-token", "committed", null],
      ["leg-concurrency", "released", "provider_rejected:403"], ["spend", "released", "provider_rejected:403"]]);
    expect((await transfer(transferId)).externalLegId).toBeTruthy();
  });

  it("RSV-8: cancelled before it was sent (the caller hung up) releases what was held; RSV-10: a lost response keeps it all committed", async () => {
    const s = await onCall();
    await toExternal(s, await destination());
    await f.callStatus(CUSTOMER, "completed");
    await dispatch();
    expect(originated).toEqual([]);
    expect((await ledger()).map(r => [r.class, r.state])).toEqual([["leg-concurrency", "released"], ["spend", "released"]]);

    const t = await onCall("CA" + "2".repeat(32), "CA" + "8".repeat(32), "bea@example.com", "Bea");
    await toExternal(t, await destination("Second partner", "+27215550101"), "CA" + "8".repeat(32));
    originate = async x => { originated.push(x); throw new Error("socket hang up"); };
    await dispatch();
    const open = (await ledger()).filter(r => r.state !== "released");
    expect(open.map(r => [r.class, r.state])).toEqual([["cps-token", "committed"], ["leg-concurrency", "committed"], ["spend", "committed"]]);
  });

  it("D11 / RSV-4: a transfer whose maximum does not fit the client's day — or the provider account's — is refused before anything is written, and says why", async () => {
    const s = await onCall();
    const dest = await destination();
    await sql`INSERT INTO reservation_scopes (class, scope_key, cap) VALUES ('spend', 'client:cli_calls', 1.5)`;
    expect(await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "external", destinationId: dest }, note: null }))
      .toEqual({ status: "refused", reason: "outside_budget" });
    expect((await events("transfer.external_refused")).at(-1)).toMatchObject({ reason: "budget" });
    expect(await ledger()).toEqual([]);
    expect(await db.select().from(transfers)).toEqual([]);
    await sql`UPDATE reservation_scopes SET cap = 25 WHERE scope_key = 'client:cli_calls'`;
    await sql`INSERT INTO reservation_scopes (class, scope_key, cap) VALUES ('spend', ${accountKey}, 1) ON CONFLICT (class, scope_key) DO UPDATE SET cap = 1`;
    expect((await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "external", destinationId: dest }, note: null })).status).toBe("refused");
    await sql`UPDATE reservation_scopes SET cap = 25 WHERE scope_key = ${accountKey}`;
    expect((await transferCall(f.worker.engine, { ...ref(s.a, s.id), target: { kind: "external", destinationId: dest }, note: null })).status).toBe("accepted");
  });

  it("RSV-10: the leg's slot is free once the leg is over, and the settle pass records it settled; the spend waits for its bill", async () => {
    const { settleReservations } = await import("@/lib/executor/reservations");
    const s = await onCall();
    const { transferId } = await answered(s, await destination());
    await f.callStatus(EXT, "completed");
    expect((await transfer(transferId)).state).not.toBe("offered");
    await sql`UPDATE reservations SET window_start = window_start - interval '2 seconds' WHERE class = 'cps-token'`; // its second is over
    await settleReservations(f.worker.engine, {});
    expect((await ledger()).map(r => [r.class, r.state, r.settle_source])).toEqual([["cps-token", "settled", "window"],
      ["leg-concurrency", "settled", "leg-ended"], ["spend", "committed", null]]);
  });
});
