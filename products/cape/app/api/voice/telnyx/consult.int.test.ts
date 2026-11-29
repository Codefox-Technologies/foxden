import { after } from "next/server";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { admissions, callEvents, interactions, legs } from "@/lib/db/schema/engine";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { commands, commandSubmissions, operations, unresolvedExecutions } from "@/lib/db/schema/executor";
import { consults, holdSpans, transfers } from "@/lib/db/schema/hold-transfer";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { executorInventories } from "@/lib/db/schema/reconciliation";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { unprovenTelnyx } from "@/lib/test/unproven";
import { staffTenant } from "@/lib/test/staff";
import { startTelnyxWorld, type Callback, type EffectKind, type EffectMode, type TelnyxWorld } from "@/lib/test/telnyx-world";
import { telnyxRequest } from "@/lib/test/telnyx";
import { agentLegInstruction, callCompletedByCaller, conferenceEvent, inboundInstruction, TX, TX_AGENT } from "@/lib/test/telnyx-fixtures";
import { acquireEngineLease, heartbeatEngine } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate, heartbeatExecutor, type ExecutorLease } from "@/lib/executor/lease";
import { testIdentity } from "@/lib/test/worker";
import { acceptService, agentJoinService, decisionService, deviceTokenService } from "@/lib/worker/service";
import { consultAction, consultColleague, leaveCall as leaveRelay, planAgentJoin, planInboundCall } from "@/lib/voice/inbound";
import { createSession } from "@/lib/auth/session";
import * as consultRoute from "@/app/api/agent/consult/route";
import * as consultActionRoute from "@/app/api/agent/consult/[id]/[action]/route";
import * as leaveRoute from "@/app/api/agent/leave/route";
import * as statusRoute from "@/app/api/agent/status/route";
import * as offersRoute from "@/app/api/agent/offers/route";
import { configureVoicemail, sweepQueueVisits } from "@/lib/engine/voicemail";
import { agentToday } from "@/lib/agent/today";
import { callerHistory } from "@/lib/calls/caller-history";
import { callDetail, listCalls } from "@/lib/calls/query";
import { claimSession, hangUp, wrapUp } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { capHold, holdCall } from "@/lib/engine/hold";
import { declineOffer, transferCall, transferTargets } from "@/lib/engine/transfer";
import { sweepDeadlines } from "@/lib/engine/deadlines";
import { cancelConsult, completeConsult, conferenceConsult, configureConsult, consultCall, leaveCall, noteConsultAlerting,
  readConsultView, sweepConsults, takeCaller } from "@/lib/engine/consult";
import { agentHold, agentLeg, listOffers } from "@/lib/agent/session";
import { dispatchCleanup, dispatchHolds } from "@/lib/executor/cleanup";
import { readEarlyJoins, reconcileUncertain } from "@/lib/executor/reconcile";
import { projectReports, rebuildReports } from "@/lib/reports/project";
import { takeoverRecovery } from "@/lib/executor/inventory";
import { normalizePendingCallStatus } from "@/lib/driver/intake/call-status";
import { normalizePendingConference } from "@/lib/driver/intake/conference";
import { telnyxApi, type TelnyxApi } from "@/lib/driver/telnyx/api";
import { telnyxDeviceCredentials } from "@/lib/driver/telnyx/device";
import { telnyxDriver } from "@/lib/driver/telnyx";
import { telnyxMutations } from "@/lib/driver/telnyx/executor";
import { telnyxCallStatusReader, telnyxConferenceReader } from "@/lib/driver/telnyx/fields";
import { telnyxReads } from "@/lib/driver/telnyx/reads";
import type { ProviderMutations, ProviderReads } from "@/lib/driver/types";
import * as incoming from "./incoming/route";
import * as agentJoin from "./agent-join/route";
import * as conferenceStatus from "./conference-status/route";
import * as callStatusRoute from "./call-status/route";

/**
 * Stage 5c (plan 04 Phase 2, `02` TX-9 … TX-12): consult a colleague, hand over, three-way — reproduce-first, on the
 * stateful Telnyx fake (`lib/test/telnyx-world.ts`), every callback through the real signed routes.
 *
 * Same room (founder decision D1): the colleague joins the caller's own conference while the caller is on participant
 * hold; if the caller hangs up, the consult ends with the room. Two agents admitted to one call is what every rule
 * below had assumed could not happen (plan 04 §5 risk 1): `listOffers`' "no admitted agent", `hangUp`, `onAgentLeft`'s
 * rescue, the hold cap and transfer exclusivity. The first four `describe` blocks are the red tests the plan asks for
 * first — A reloads mid-consult, B drops, the caller hangs up, the owner leaves a three-way.
 *
 * Consult ships refused on Telnyx (`isolatesHeldMember` has no evidenceRef until the spike's real call); these tests
 * force it on with the test-only switch, and one test checks the refusal itself.
 */
const saved = vi.hoisted(() => {
  const keep = { CAPE_VOICE_DRIVER: process.env.CAPE_VOICE_DRIVER, TELNYX_ACCOUNT_SID: process.env.TELNYX_ACCOUNT_SID };
  process.env.CAPE_VOICE_DRIVER = "telnyx";
  process.env.TELNYX_ACCOUNT_SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"; // = TX.account
  return keep;
});
vi.mock("@/lib/voice/inbound", () => ({ planInboundCall: vi.fn(), planAgentJoin: vi.fn(), planMenuChoice: vi.fn(), reportInboundDelivery: vi.fn(),
  consultColleague: vi.fn(), consultAction: vi.fn(), leaveCall: vi.fn() }));
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));

const e = env();
const KEY = "cape-integration-test-telnyx-key";
const T = `/v2/texml/Accounts/${TX.account}`;
const PARTICIPANT = (sid: string) => `${T}/Conferences/${TX.conference}/Participants/${sid}`;
const A_CALL = TX_AGENT.call, B_CALL = "v3:BeaLegBeaLegBeaLegBeaLeg_0123456789", A2_CALL = "v3:AnnAgainAnnAgainAnnAgain_012345678";
let world: TelnyxWorld;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: ExecutorLease; gate: ExecutorGate };
let credentials: ReturnType<typeof telnyxDeviceCredentials>;
const AGENT_JOIN_URL = `${e.BASE_URL}/api/voice/telnyx/agent-join`;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let seq = 100;
const nextSeq = () => String(++seq);

beforeAll(async () => { world = await startTelnyxWorld(); });
afterAll(async () => {
  await world.close();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); world.reset();
  configureConsult({ assumeIsolation: true });
  const engine = await acquireEngineLease(testIdentity());
  const executor = await acquireExecutorLease(testIdentity(), engine, async () => false);
  const gate = new ExecutorGate(executor);
  worker = { engine, executor, gate };
  credentials = telnyxDeviceCredentials(api(), TX_AGENT.connection, AGENT_JOIN_URL);
  const config = { baseUrl: e.BASE_URL, accountSid: TX.account, planSecret: e.APP_SECRET };
  const plan = decisionService(engine, executor, config);
  const join = agentJoinService(engine, executor, { ...config, twimlAppSid: TX_AGENT.connection });
  vi.mocked(planInboundCall).mockImplementation(ctx => gate.run(() => plan(ctx.inboxId)));
  vi.mocked(planAgentJoin).mockImplementation(inboxId => gate.run(() => join(inboxId)));
  vi.mocked(after).mockImplementation(() => {});
  vi.mocked(consultColleague).mockImplementation(args => consultCall(engine, args));
  vi.mocked(consultAction).mockImplementation(({ action, ...args }) =>
    action === "complete" ? completeConsult(engine, args) : action === "conference" ? conferenceConsult(engine, args) : cancelConsult(engine, args));
  vi.mocked(leaveRelay).mockImplementation(args => leaveCall(engine, args));
  auth.token = undefined;
  configureVoicemail(e.BASE_URL);
  await db.insert(tenants).values({ id: "tnt_tx", name: "Codefox" });
  await db.insert(clients).values({ id: "cli_tx", tenantId: "tnt_tx", name: "Codefox" });
  await db.insert(numbers).values({ id: "num_tx", e164: TX.number, tenantId: "tnt_tx", clientId: "cli_tx", label: "Telnyx line", driver: "telnyx" });
  await db.insert(calendars).values({ id: "cal_tx", tenantId: "tnt_tx", name: "Codefox", timeZone: "Africa/Johannesburg",
    weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" });
  const [today] = await sql<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS d`;
  await db.insert(calendarDays).values({ id: "cdy_force", calendarId: "cal_tx", date: today.d, kind: "open", reason: "test" });
});
afterEach(() => { configureConsult({ assumeIsolation: false }); world.release(); });

// A 429 is asked again at once: the client's back-off between attempts is `lib/driver/telnyx/api.test.ts`'s, and no test
// here is about it (the `rejected` mode answers 429 to every attempt).
const api = () => telnyxApi({ apiKey: KEY, base: world.url, sleep: async () => {}, jitterMs: () => 0 });
const mutationsOf = (a: TelnyxApi) => telnyxMutations(a, TX.account, e.BASE_URL);
const readsOf = (a: TelnyxApi) => telnyxReads(a, TX.account, TX.app, TX_AGENT.connection);
const reads = () => readsOf(api());
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(x => x.payload);
const consult = async () => (await db.select().from(consults))[0];
const interaction = async () => (await db.select().from(interactions))[0];
const rescueVisits = async () => (await db.select().from(queueVisits)).filter(v => v.cause === "rescue");
const caller = () => world.participants.get(TX.call)!;
const effects = (kind: EffectKind) => world.effects.filter(x => x.kind === kind);
const holdsSentTo = (sid: string) => effects("hold").filter(x => x.callSid === sid).map(x => x.form.get("Hold"));
const terminated = () => effects("terminate").map(x => x.callSid);
const admitted = async (legId: string) => (await db.select().from(admissions).where(eq(admissions.legId, legId)))[0]?.state;

/** The worker's buffered-callback pass. */
async function applyBuffered() {
  await normalizePendingConference(telnyxConferenceReader([TX.app, TX_AGENT.connection]));
  await normalizePendingCallStatus(telnyxCallStatusReader([TX.app, TX_AGENT.connection]));
  await correlateInbox(worker.engine);
}
/** The callbacks Telnyx sent for what it applied, through the real signed routes. */
async function deliver(callbacks: Callback[] = world.drainCallbacks()) {
  for (const cb of callbacks) {
    const route = cb.route === "call-status" ? callStatusRoute : conferenceStatus;
    if (cb.route === "recording-status") continue;
    const res = await route.POST(telnyxRequest(`/api/voice/telnyx/${cb.route}`, cb.fields));
    expect(res.status).toBe(204);
  }
  await correlateInbox(worker.engine);
}
/** The executor's passes this stage uses, then whatever Telnyx says back. */
async function settle(gate = worker.gate) {
  const m = mutationsOf(api());
  await dispatchCleanup(worker.engine, gate, m.terminate);
  await dispatchHolds(worker.engine, gate, m.hold, reads());
  await deliver();
}
const conference = async (event: string, over: Record<string, string>) => {
  expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status",
    conferenceEvent(event, { SequenceNumber: nextSeq(), CallSidLegacy: over.CallSid ?? TX.call, ...over })))).status).toBe(204);
  await correlateInbox(worker.engine);
};

// ------------------------------------------------------------------ calls

async function agent(email = "ann@example.com") {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name: email.split("@")[0] });
  return { userId: id, ...await claimSession(worker.engine, id, null) };
}
type Agent = Awaited<ReturnType<typeof agent>>;
async function waitingCaller() {
  await staffTenant("tnt_tx");
  world.addCall(TX.call);
  const res = await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()));
  expect(res.status).toBe(200);
  const doc = await res.text();
  const mediaSessionId = /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(doc)![1];
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)![1];
  world.setFriendly(mediaSessionId);
  world.join(TX.call, legId);
  await conference("participant-join", { FriendlyName: mediaSessionId, ParticipantLabel: legId });
  const [offer] = await listOffers("tnt_tx");
  return { mediaSessionId, legId, interactionId: offer.interactionId };
}
type Caller = Awaited<ReturnType<typeof waitingCaller>>;
/** `who` accepts the offer for them and their browser leg joins (its participant-join reported unless `report` is false). */
async function joins(who: Agent, call: Caller, callSid: string, report = true) {
  const token = await deviceTokenService(credentials)({ ...who });
  if (token.status !== "issued") throw new Error(token.reason);
  const accepted = await acceptService(worker.engine)({ ...who, interactionId: call.interactionId });
  if (accepted.status !== "accepted") throw new Error(`accept refused: ${accepted.reason}`);
  world.addCall(callSid, { connection: TX_AGENT.connection, to: "cape-agent-join", from: token.identity });
  const res = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(token.identity, accepted.joinToken,
    { CallSid: callSid, CallSidLegacy: callSid })));
  expect(res.status).toBe(200);
  const doc = await res.text();
  const leg = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)?.[1];
  if (!leg) throw new Error(`join refused: ${doc}`);
  world.join(callSid, leg);
  if (report) await conference("participant-join", { CallSid: callSid, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId, ParticipantLabel: leg });
  return leg;
}
/** An agent's browser leg dies: Telnyx reports her participant left (no reason, G3) and her call ended. */
async function drops(callSid: string, legId: string, call: Caller) {
  world.participants.get(callSid)!.status = "completed";
  world.calls.get(callSid)!.status = "completed";
  await conference("participant-leave", { CallSid: callSid, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId, ParticipantLabel: legId });
}
/** Ann talking to the caller. */
async function onCall() {
  const call = await waitingCaller();
  const a = await agent();
  const leg = await joins(a, call, A_CALL);
  return { call, a, leg };
}
const ask = (s: { call: Caller; a: Agent }, userId: string, note: string | null = "Refund over R5k") =>
  consultCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "agent", userId }, note });
/** Ann consults Bea: the caller is held (read-proven), Bea's console is handed the ask, she accepts and joins. */
async function consulting() {
  const s = await onCall();
  const b = await agent("bea@example.com");
  const r = await ask(s, b.userId);
  if (r.status !== "accepted") throw new Error(`consult refused: ${r.reason}`);
  await settle();
  const offers = await listOffers("tnt_tx", b.userId);
  await noteConsultAlerting(b.userId, offers.filter(o => o.consult).map(o => o.interactionId));
  const bLeg = await joins(b, s.call, B_CALL);
  return { ...s, b, bLeg, consultId: r.consultId };
}
type Consulting = Awaited<ReturnType<typeof consulting>>;
const act = (who: Agent, consultId: string) => ({ ...who, consultId });

// ------------------------------------------------------------------ the four red tests (plan 04 §5 risk 1)

describe("red 1: A reloads mid-consult", () => {
  it("the caller stays held and is never re-queued; Bea stays; only Ann's new console is offered the re-attach, and her join does not unhold", async () => {
    const s = await consulting();
    const c = await agent("cal@example.com");
    // Ann reloads: her new console claims a new session, which supersedes the old one and its leg.
    const a2 = { userId: s.a.userId, ...await claimSession(worker.engine, s.a.userId, null, true) };
    await settle();
    expect(terminated()).toEqual([A_CALL]);
    expect(await rescueVisits()).toEqual([]);
    expect(await events("interaction.rescued")).toEqual([]);
    expect(caller().hold).toBe(true);
    expect(await admitted(s.bLeg)).toBe("admitted");
    expect(await consult()).toMatchObject({ state: "connected", ownerLostAt: expect.any(Date) });
    // Her re-attach is hers alone: nobody else is offered a call two agents are on.
    expect(await listOffers("tnt_tx", a2.userId)).toEqual([expect.objectContaining({ interactionId: s.call.interactionId, reattach: true })]);
    expect(await listOffers("tnt_tx", c.userId)).toEqual([]);
    const aLeg2 = await joins(a2, s.call, A2_CALL);
    await settle();
    expect(holdsSentTo(TX.call)).toEqual(["true"]);
    expect(caller().hold).toBe(true);
    expect(await consult()).toMatchObject({ state: "connected", fromLegId: aLeg2, fromAgentSessionId: a2.agentSessionId, ownerLostAt: null });
    // The consult goes on from her new console: she hands the caller over.
    expect(await completeConsult(worker.engine, act(a2, s.consultId))).toEqual({ status: "ok" });
    await settle();
    expect(caller().hold).toBe(false);
    expect((await interaction()).ownerUserId).toBe(s.b.userId);
  });

  it("past the owner's 45 s window the call passes to Bea, who is told; the caller is still held, and her Resume unholds them", async () => {
    const s = await consulting();
    await claimSession(worker.engine, s.a.userId, null, true);
    await settle();
    await sql`UPDATE consults SET owner_lost_at = owner_lost_at - interval '46 seconds'`;
    await sweepConsults(worker.engine);
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "originator-lost" });
    expect((await interaction()).ownerUserId).toBe(s.b.userId);
    expect(await events("consult.owner_passed")).toEqual([expect.objectContaining({ toUserId: s.b.userId, reason: "originator-lost" })]);
    expect(await readConsultView(s.b.userId)).toMatchObject({ role: "target", state: "completed", closeReason: "originator-lost", owner: "me" });
    expect(await rescueVisits()).toEqual([]);
    expect(caller().hold).toBe(true);
    expect(await holdCall(worker.engine, { ...s.b, interactionId: s.call.interactionId, hold: false })).toEqual({ status: "ok", held: false });
    await settle();
    expect(caller().hold).toBe(false);
  });

  it("before Bea has joined (the ask still ringing), Ann's drop cancels the ask and the caller takes the lost-agent path as before", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    expect(await ask(s, b.userId)).toMatchObject({ status: "accepted" });
    await settle();
    await drops(A_CALL, s.leg, s.call);
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "originator-lost" });
    expect(await listOffers("tnt_tx", b.userId)).toEqual([expect.objectContaining({ consult: null })]);
    expect(await rescueVisits()).toHaveLength(1);
  });
});

describe("red 2: Bea drops mid-consult", () => {
  it("the consult fails (target-left), the caller stays on hold with Ann — not re-queued — and Ann's Resume unholds them", async () => {
    const s = await consulting();
    await drops(B_CALL, s.bLeg, s.call);
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "target-left" });
    expect(await admitted(s.bLeg)).toBe("refused");
    expect(await admitted(s.leg)).toBe("admitted");
    expect(await rescueVisits()).toEqual([]);
    expect(await events("interaction.orphaned")).toEqual([]);
    await settle();
    expect(caller().hold).toBe(true);
    expect(await readConsultView(s.a.userId)).toMatchObject({ role: "originator", state: "failed", failureCause: "target-left", owner: "me" });
    // Nobody is offered the call: Ann still has it. Bea is not offered a re-attach to a consult she left.
    expect(await listOffers("tnt_tx", s.b.userId)).toEqual([]);
    expect(await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: false })).toEqual({ status: "ok", held: false });
    await settle();
    expect(caller().hold).toBe(false);
  });

  it("in a three-way, Bea dropping leaves Ann with the caller, unheld", async () => {
    const s = await consulting();
    expect(await conferenceConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
    await settle();
    await drops(B_CALL, s.bLeg, s.call);
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "three-way-ended", leftByUserId: s.b.userId });
    expect(await rescueVisits()).toEqual([]);
    await settle();
    expect(caller().hold).toBe(false);
    expect(holdsSentTo(TX.call)).toEqual(["true", "false"]);
  });
});

describe("red 3: the caller hangs up mid-consult (decision D1)", () => {
  it("the room ends, the consult is cancelled with it, both agents go to wrap-up, and nothing is re-queued", async () => {
    const s = await consulting();
    expect((await (await import("./call-status/route")).POST(telnyxRequest("/api/voice/telnyx/call-status", callCompletedByCaller()))).status).toBe(204);
    await conference("participant-leave", { FriendlyName: s.call.mediaSessionId, ParticipantLabel: s.call.legId });
    await conference("conference-end", { FriendlyName: s.call.mediaSessionId, ParticipantLabel: s.call.legId });
    expect((await interaction()).state).toBe("closed");
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "caller-hung-up" });
    // Telnyx ends both agents' legs with the room: neither is a lost agent.
    await drops(A_CALL, s.leg, s.call);
    await drops(B_CALL, s.bLeg, s.call);
    expect(await rescueVisits()).toEqual([]);
    expect(await events("interaction.orphaned")).toEqual([]);
    expect((await interaction()).outcome).toBe("handled");
    expect(await readConsultView(s.a.userId)).toMatchObject({ state: "cancelled", closeReason: "caller-hung-up" });
    expect(await readConsultView(s.b.userId)).toMatchObject({ state: "cancelled", closeReason: "caller-hung-up" });
    // Ann wraps up; Bea, who only consulted (ruling I2), has no call to wrap up.
    expect(await wrapUp(worker.engine, { ...s.a, interactionId: s.call.interactionId, outcome: "resolved", note: null })).toMatchObject({ status: "recorded" });
    expect(await wrapUp(worker.engine, { ...s.b, interactionId: s.call.interactionId, outcome: "resolved", note: null })).toEqual({ status: "refused", reason: "not_your_call" });
  });

  it("an ask still ringing is withdrawn when the call ends: Bea's offer goes and her late accept is refused", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    await ask(s, b.userId);
    expect(await hangUp(worker.engine, { ...s.a, interactionId: s.call.interactionId })).toEqual({ status: "ended" });
    await settle();
    await conference("conference-end", { FriendlyName: s.call.mediaSessionId, ParticipantLabel: s.call.legId });
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "call-ended" });
    expect(await listOffers("tnt_tx", b.userId)).toEqual([]);
    expect(await acceptService(worker.engine)({ ...b, interactionId: s.call.interactionId })).toEqual({ status: "refused", reason: "offer_gone" });
  });
});

describe("the originator hangs up while the colleague is still joining", () => {
  it("Hang up ends the call for the caller (it is not a Leave: nobody is in the room to take it), and withdraws Bea with the ask", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    await ask(s, b.userId);
    await settle();
    const bLeg = await joins(b, s.call, B_CALL, false);
    expect(await hangUp(worker.engine, { ...s.a, interactionId: s.call.interactionId })).toEqual({ status: "ended" });
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "call-ended" });
    expect(await admitted(bLeg)).toBe("refused");
    await settle();
    expect(terminated().sort()).toEqual([B_CALL, TX.call].sort());
  });
});

describe("red 4: the owner leaves a three-way", () => {
  it("Ann leaves: Bea owns the call, which stays live with the caller unheld; nobody is re-queued; Ann goes to wrap-up", async () => {
    const s = await consulting();
    expect(await conferenceConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
    await settle();
    expect(caller().hold).toBe(false);
    expect(await leaveCall(worker.engine, { ...s.a, interactionId: s.call.interactionId })).toEqual({ status: "left" });
    await settle();
    expect(terminated()).toEqual([A_CALL]);
    expect((await interaction())).toMatchObject({ state: "live", ownerUserId: s.b.userId });
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "three-way-ended", leftByUserId: s.a.userId });
    expect(await rescueVisits()).toEqual([]);
    expect(caller().hold).toBe(false);
    expect(holdsSentTo(TX.call)).toEqual(["true", "false"]);
    expect(await admitted(s.bLeg)).toBe("admitted");
    expect(await listOffers("tnt_tx", s.a.userId)).toEqual([]);
    expect(await readConsultView(s.b.userId)).toMatchObject({ state: "completed", leftBy: "other", owner: "me" });
    // Ann's late Hang up (a console that had not noticed) cannot end the call Bea now owns.
    expect(await hangUp(worker.engine, { ...s.a, interactionId: s.call.interactionId })).toEqual({ status: "refused", reason: "not_on_call" });
    expect(await wrapUp(worker.engine, { ...s.a, interactionId: s.call.interactionId, outcome: "resolved", note: null })).toMatchObject({ status: "recorded" });
    // And Bea's own Hang up now ends the call for the caller, as any lone agent's does.
    expect(await hangUp(worker.engine, { ...s.b, interactionId: s.call.interactionId })).toEqual({ status: "ended" });
  });

  it("Bea leaves: Ann keeps it, still the owner; a Hang up in a three-way is a Leave", async () => {
    const s = await consulting();
    await conferenceConsult(worker.engine, act(s.a, s.consultId));
    await settle();
    expect(await hangUp(worker.engine, { ...s.b, interactionId: s.call.interactionId })).toEqual({ status: "ended" });
    await settle();
    expect(terminated()).toEqual([B_CALL]);
    expect(await interaction()).toMatchObject({ state: "live", ownerUserId: s.a.userId });
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "three-way-ended", leftByUserId: s.b.userId });
    expect(caller().hold).toBe(false);
    expect(world.calls.get(TX.call)!.status).toBe("in-progress");
  });

  it("Ann's line drops in a three-way: Bea keeps talking to the caller; Ann has 45 s to come back, then the call is Bea's", async () => {
    const s = await consulting();
    await conferenceConsult(worker.engine, act(s.a, s.consultId));
    await settle();
    await drops(A_CALL, s.leg, s.call);
    expect(await rescueVisits()).toEqual([]);
    expect(await consult()).toMatchObject({ state: "conferenced", ownerLostAt: expect.any(Date) });
    expect(caller().hold).toBe(false);
    await sql`UPDATE consults SET owner_lost_at = owner_lost_at - interval '46 seconds'`;
    await sweepConsults(worker.engine);
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "originator-lost" });
    expect((await interaction()).ownerUserId).toBe(s.b.userId);
  });
});

// ------------------------------------------------------------------ every other branch

describe("consult: the ask, the hold, and who is offered what", () => {
  it("the caller is held for the consult (span cause consult), Bea alone is offered it — marked consult, with the note — and her join connects without unholding", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    const c = await agent("cal@example.com");
    const r = await ask(s, b.userId);
    expect(r).toMatchObject({ status: "accepted", consultId: expect.stringMatching(/^csl_/) });
    await settle();
    expect(caller().hold).toBe(true);
    expect((await db.select().from(holdSpans))[0]).toMatchObject({ cause: "consult", requestedBySessionId: null });
    expect(await interaction()).toMatchObject({ ownerUserId: s.a.userId });
    expect(await listOffers("tnt_tx", b.userId)).toEqual([expect.objectContaining({ interactionId: s.call.interactionId,
      consult: { fromName: "ann", note: "Refund over R5k" }, reattach: false })]);
    expect(await listOffers("tnt_tx", c.userId)).toEqual([]);
    expect(await listOffers("tnt_tx", s.a.userId)).toEqual([]);
    // Bea is busy to everyone else's picker while she is being asked.
    expect((await transferTargets(db, "tnt_tx", c.userId)).find(x => x.userId === b.userId)?.state).toBe("busy");
    await noteConsultAlerting(b.userId, [s.call.interactionId]);
    expect((await consult()).alertedAt).toBeInstanceOf(Date);
    const bLeg = await joins(b, s.call, B_CALL);
    await settle();
    expect(await consult()).toMatchObject({ state: "connected", targetLegId: bLeg, targetAgentSessionId: b.agentSessionId });
    expect(holdsSentTo(TX.call)).toEqual(["true"]);
    expect(caller().hold).toBe(true);
    expect(await agentLeg(b.agentSessionId, s.call.interactionId)).toBe("joined");
    expect(await readConsultView(s.a.userId)).toMatchObject({ role: "originator", state: "connected", withName: "bea", owner: "me",
      endsAt: expect.any(String), initiatedAt: expect.any(String) });
    expect(await readConsultView(b.userId)).toMatchObject({ role: "target", state: "connected", withName: "ann", owner: "other" });
    // Both see the caller on hold (the console's hold dial).
    expect(await agentHold(b.agentSessionId)).toMatchObject({ state: "confirmed" });
  });

  it("a caller already on Ann's hold is not held twice", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: true });
    await settle();
    await ask(s, b.userId);
    await settle();
    expect(holdsSentTo(TX.call)).toEqual(["true"]);
    // Review C2: the confirmed hold is the one the consult relies on — asked at once, no "holding" in between.
    const [held] = (await db.select().from(operations)).filter(o => o.kind === "hold-customer");
    expect(await consult()).toMatchObject({ state: "offered", holdOperationId: held.id });
  });

  it("refusals: a busy or offline colleague, herself, a second ask, a call in transfer, and Telnyx without the spike's evidence", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    const c = await agent("cal@example.com");
    expect(await ask(s, s.a.userId)).toEqual({ status: "refused", reason: "target_unavailable" });
    await sql`UPDATE agent_sessions SET last_heartbeat_at = clock_timestamp() - interval '5 minutes' WHERE user_id = ${c.userId}`;
    expect(await ask(s, c.userId)).toEqual({ status: "refused", reason: "target_unavailable" });
    expect(await ask(s, b.userId)).toMatchObject({ status: "accepted" });
    expect(await ask(s, b.userId)).toEqual({ status: "refused", reason: "consult_open" });
    // Blind transfer is refused while a consult is open, and Hold too (the consult holds the caller).
    expect(await transferCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "queue", queueId: "que_x" }, note: null }))
      .toEqual({ status: "refused", reason: "consult_open" });
    expect(await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: false })).toEqual({ status: "refused", reason: "consult_open" });
    // The shipped default: no evidence that a held caller is cut off, so no consult (refused before anything is decided).
    onTestFinished(unprovenTelnyx()); // telnyx-recheck: Telnyx as it was before its evidence
    configureConsult({ assumeIsolation: false });
    const before = (await db.select().from(commands)).length;
    expect(await consultCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "agent", userId: c.userId }, note: null }))
      .toEqual({ status: "refused", reason: "consult_unproven" });
    expect((await db.select().from(commands)).length).toBe(before);
    const token = await deviceTokenService(credentials)({ ...s.a });
    expect(token).toMatchObject({ status: "issued", consult: "unproven" });
  });

  it("a consult is refused while a blind transfer is open", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    const c = await agent("cal@example.com");
    await transferCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "agent", userId: c.userId }, note: null });
    expect(await ask(s, b.userId)).toMatchObject({ status: "refused" });
    expect(await consult()).toBeUndefined();
    expect(await db.select().from(transfers)).toHaveLength(1);
  });

  it("the evidenceRef flip alone turns it on, and the spike's mute fallback is one field: the consult hold then sends Muted=true, proven by the read", async () => {
    configureConsult({ assumeIsolation: false });
    const saved = telnyxDriver.isolatesHeldMember;
    try {
      Object.assign(telnyxDriver, { isolatesHeldMember: { evidenceRef: "test: hold-isolation int_x", consultHoldMutes: false } });
      const s = await onCall();
      const b = await agent("bea@example.com");
      expect(await ask(s, b.userId)).toMatchObject({ status: "accepted" });
      await settle();
      expect(effects("hold").map(x => x.form.get("Muted"))).toEqual([null]);
      expect((await deviceTokenService(credentials)({ ...s.a }) as { consult?: string }).consult).toBeUndefined();
      expect(await cancelConsult(worker.engine, act(s.a, (await consult()).id))).toEqual({ status: "ok" });
      await settle();
      Object.assign(telnyxDriver, { isolatesHeldMember: { evidenceRef: "test: hold+mute int_y", consultHoldMutes: true } });
      expect(await ask(s, b.userId)).toMatchObject({ status: "accepted" });
      await settle();
      expect(effects("hold").map(x => [x.form.get("Hold"), x.form.get("Muted")])).toEqual([["true", null], ["false", null], ["true", "true"]]);
      expect(caller()).toMatchObject({ hold: true, muted: true });
      const last = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "member.hold").at(-1)!;
      expect(last.state).toBe("accepted");
      const [open] = await db.select().from(consults).where(eq(consults.state, "offered"));
      expect(await cancelConsult(worker.engine, act(s.a, open.id))).toEqual({ status: "ok" });
      await settle();
      expect(caller()).toMatchObject({ hold: false, muted: false });
    } finally { Object.assign(telnyxDriver, { isolatesHeldMember: saved }); }
  });
});

describe("consult: Bea doesn't come on (TX-11) — the caller stays held and Ann resumes", () => {
  it("she declines: failed (refused), not a miss; the caller is still held", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    await ask(s, b.userId);
    await settle();
    await noteConsultAlerting(b.userId, [s.call.interactionId]);
    expect(await declineOffer(worker.engine, { ...b, interactionId: s.call.interactionId })).toEqual({ status: "ok" });
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "refused" });
    expect(await events("agent.miss_counted")).toEqual([]);
    expect(caller().hold).toBe(true);
    expect(await readConsultView(s.a.userId)).toMatchObject({ state: "failed", failureCause: "refused" });
    expect(await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: false })).toEqual({ status: "ok", held: false });
  });

  it("she never answers: after its 20 s alerting the ask fails (no-answer) and counts as her miss; never delivered = setup, no miss", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    await ask(s, b.userId);
    await settle();
    await noteConsultAlerting(b.userId, [s.call.interactionId]);
    await sql`UPDATE consults SET alerted_at = alerted_at - interval '21 seconds'`;
    await sweepConsults(worker.engine);
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "no-answer" });
    expect(await events("agent.miss_counted")).toHaveLength(1);
    const c = await agent("cal@example.com");
    await ask(s, c.userId);
    await sql`UPDATE consults SET initiated_at = initiated_at - interval '11 seconds' WHERE state = 'offered'`;
    await sweepConsults(worker.engine);
    expect((await db.select().from(consults)).map(x => [x.state, x.failureCause])).toEqual(expect.arrayContaining([["failed", "setup"]]));
    expect(await events("agent.miss_counted")).toHaveLength(1);
  });

  it("she accepts but her leg never joins in 10 s: failed (connect) — her admission withdrawn, her leg ended, her late token refused", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    await ask(s, b.userId);
    await settle();
    const bLeg = await joins(b, s.call, B_CALL, false);
    await sql`UPDATE consults SET accepted_at = accepted_at - interval '11 seconds'`;
    await sweepConsults(worker.engine);
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "connect" });
    expect(await admitted(bLeg)).toBe("refused");
    await settle();
    expect(terminated()).toEqual([B_CALL]);
    expect(caller().hold).toBe(true);
  });

  it("Bea's own Leave while consulting ends the consult (target-left); the caller stays held with Ann", async () => {
    const s = await consulting();
    expect(await leaveCall(worker.engine, { ...s.b, interactionId: s.call.interactionId })).toEqual({ status: "left" });
    await settle();
    expect(terminated()).toEqual([B_CALL]);
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "target-left" });
    expect(caller().hold).toBe(true);
    expect(await admitted(s.leg)).toBe("admitted");
  });
});

describe("consult: Hand over, Three-way, Back to caller", () => {
  it("Hand over: Ann's leg ends, the caller is unheld with Bea, who owns the call; transfer.completed{warm}; a second Hand over is refused", async () => {
    const s = await consulting();
    expect(await completeConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
    await settle();
    expect(terminated()).toEqual([A_CALL]);
    expect(caller().hold).toBe(false);
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "handed-over" });
    expect(await interaction()).toMatchObject({ state: "live", ownerUserId: s.b.userId });
    expect(await events("transfer.completed")).toEqual([expect.objectContaining({ kind: "warm", consultId: s.consultId, fromUserId: s.a.userId,
      targetUserId: s.b.userId })]);
    expect(await rescueVisits()).toEqual([]);
    expect(await completeConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "refused", reason: "consult_closed" });
    // Ann is in wrap-up (busy to pickers) until she records it; Bea is on the call.
    const c = await agent("cal@example.com");
    const states = Object.fromEntries((await transferTargets(db, "tnt_tx", c.userId)).map(x => [x.userId, x.state]));
    expect(states).toMatchObject({ [s.a.userId]: "busy", [s.b.userId]: "busy" });
    await wrapUp(worker.engine, { ...s.a, interactionId: s.call.interactionId, outcome: "resolved", note: "to Bea" });
    expect(Object.fromEntries((await transferTargets(db, "tnt_tx", c.userId)).map(x => [x.userId, x.state]))[s.a.userId]).toBe("available");
    // Bea now has a normal call: Hold, Transfer, Hang up are hers.
    expect(await holdCall(worker.engine, { ...s.b, interactionId: s.call.interactionId, hold: true })).toEqual({ status: "ok", held: true });
  });

  it("Hand over and Three-way need Bea in the room; only the originator may act; Back to caller works while she still rings", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    const r = await ask(s, b.userId);
    if (r.status !== "accepted") throw new Error(r.reason);
    await settle();
    expect(await completeConsult(worker.engine, act(s.a, r.consultId))).toEqual({ status: "refused", reason: "not_connected" });
    expect(await conferenceConsult(worker.engine, act(s.a, r.consultId))).toEqual({ status: "refused", reason: "not_connected" });
    expect(await cancelConsult(worker.engine, act(b, r.consultId))).toEqual({ status: "refused", reason: "not_your_consult" });
    expect(await cancelConsult(worker.engine, act(s.a, r.consultId))).toEqual({ status: "ok" });
    await settle();
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "back-to-caller" });
    expect(caller().hold).toBe(false);
    expect(await listOffers("tnt_tx", b.userId)).toEqual([]);
  });

  it("Back to caller after Bea joined: her leg ends, the caller is unheld with Ann; Bea goes to wrap-up", async () => {
    const s = await consulting();
    expect(await cancelConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
    await settle();
    expect(terminated()).toEqual([B_CALL]);
    expect(caller().hold).toBe(false);
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "back-to-caller" });
    expect(await interaction()).toMatchObject({ ownerUserId: s.a.userId });
    expect(await readConsultView(s.b.userId)).toMatchObject({ state: "cancelled", closeReason: "back-to-caller", tookCall: false });
    // Ruling I2: she only consulted — no call taken, so no wrap-up (the console sends her straight back to Available).
    expect(await wrapUp(worker.engine, { ...s.b, interactionId: s.call.interactionId, outcome: "resolved", note: null })).toEqual({ status: "refused", reason: "not_your_call" });
    // And Ann may consult again.
    expect(await ask(s, s.b.userId)).toMatchObject({ status: "accepted" });
  });

  it("Three-way: the caller is unheld and three talk; Hold and Transfer stay refused; Ann's Leave while only consulting is a Hand over", async () => {
    const s = await consulting();
    expect(await conferenceConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
    await settle();
    expect(await consult()).toMatchObject({ state: "conferenced", conferencedAt: expect.any(Date) });
    expect(caller().hold).toBe(false);
    expect(await holdCall(worker.engine, { ...s.b, interactionId: s.call.interactionId, hold: true })).toEqual({ status: "refused", reason: "consult_open" });
    expect(await cancelConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "refused", reason: "consult_closed" });
    const t = await consulting2(s);
    expect(t).toBe("consult_open");
  });

  it("Ann's Leave (or Hang up) while consulting is a Hand over — the caller is never left on hold with nobody to resume", async () => {
    const s = await consulting();
    expect(await hangUp(worker.engine, { ...s.a, interactionId: s.call.interactionId })).toEqual({ status: "ended" });
    await settle();
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "handed-over" });
    expect(caller().hold).toBe(false);
    expect(world.calls.get(TX.call)!.status).toBe("in-progress");
  });

  it("Leave with nobody else on the call is refused (use Hang up)", async () => {
    const s = await onCall();
    expect(await leaveCall(worker.engine, { ...s.a, interactionId: s.call.interactionId })).toEqual({ status: "refused", reason: "not_shared" });
  });
});

describe("consult: the console's routes", () => {
  const base = e.BASE_URL;
  const post = (path: string, body: unknown, origin = base) => new Request(`${base}${path}`, { method: "POST",
    headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
  const signIn = async (who: { userId: string }) => { auth.token = (await createSession(db, who.userId, {})).token; };
  const ref = (who: Agent) => ({ agentSessionId: who.agentSessionId, generation: who.generation });
  const params = (id: string, action: string) => ({ params: Promise.resolve({ id, action }) });

  it("Consult → 202 with its id; the colleague's offers carry it and stamp its alerting; both status reads carry the consult; Hand over → 200", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    await signIn(s.a);
    const res = await consultRoute.POST(post("/api/agent/consult", { ...ref(s.a), interactionId: s.call.interactionId,
      target: { kind: "agent", userId: b.userId }, note: " Refund " }));
    expect(res.status).toBe(202);
    const { consultId } = await res.json() as { consultId: string };
    expect(consultId).toMatch(/^csl_/);
    expect(await consult()).toMatchObject({ note: "Refund", state: "holding" });
    await settle();
    expect(await consult()).toMatchObject({ state: "offered" });
    expect((await consultRoute.POST(post("/api/agent/consult", { ...ref(s.a), interactionId: s.call.interactionId,
      target: { kind: "agent", userId: b.userId } }))).status).toBe(409);
    await signIn(b);
    const offers = await (await offersRoute.GET(new Request(`${base}/api/agent/offers?agentSessionId=${b.agentSessionId}&generation=${b.generation}`))).json() as
      { offers: Array<{ consult: unknown }> };
    expect(offers.offers).toEqual([expect.objectContaining({ consult: { fromName: "ann", note: "Refund" } })]);
    expect((await consult()).alertedAt).toBeInstanceOf(Date);
    await joins(b, s.call, B_CALL);
    const status = await (await statusRoute.GET(new Request(`${base}/api/agent/status?agentSessionId=${b.agentSessionId}&generation=${b.generation}`))).json();
    expect(status.consult).toMatchObject({ id: consultId, role: "target", state: "connected", withName: "ann", owner: "other" });
    await signIn(s.a);
    const mine = await (await statusRoute.GET(new Request(`${base}/api/agent/status?agentSessionId=${s.a.agentSessionId}&generation=${s.a.generation}`))).json();
    expect(mine.consult).toMatchObject({ id: consultId, role: "originator", state: "connected", withName: "bea", owner: "me" });
    expect(mine.hold).toMatchObject({ state: "confirmed" });
    expect((await consultActionRoute.POST(post(`/api/agent/consult/${consultId}/transfer`, ref(s.a)), params(consultId, "transfer"))).status).toBe(404);
    expect((await consultActionRoute.POST(post(`/api/agent/consult/${consultId}/complete`, ref(s.a), "https://evil.test"), params(consultId, "complete"))).status).toBe(403);
    const done = await consultActionRoute.POST(post(`/api/agent/consult/${consultId}/complete`, ref(s.a)), params(consultId, "complete"));
    expect(done.status).toBe(200);
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "handed-over" });
    const again = await consultActionRoute.POST(post(`/api/agent/consult/${consultId}/complete`, ref(s.a)), params(consultId, "complete"));
    expect([again.status, await again.json()]).toEqual([409, { code: "consult_closed" }]);
  });

  it("Leave call: 409 not_shared alone, 200 in a three-way; a refused consult says why", async () => {
    const s = await consulting();
    await signIn(s.a);
    expect((await consultActionRoute.POST(post(`/api/agent/consult/${s.consultId}/conference`, ref(s.a)), params(s.consultId, "conference"))).status).toBe(200);
    await signIn(s.b);
    expect((await leaveRoute.POST(post("/api/agent/leave", { ...ref(s.b), interactionId: s.call.interactionId }))).status).toBe(200);
    await signIn(s.a);
    const alone = await leaveRoute.POST(post("/api/agent/leave", { ...ref(s.a), interactionId: s.call.interactionId }));
    expect([alone.status, await alone.json()]).toEqual([409, { code: "not_shared" }]);
    onTestFinished(unprovenTelnyx()); // telnyx-recheck: Telnyx as it was before its evidence
    configureConsult({ assumeIsolation: false });
    const c = await agent("cal@example.com");
    const off = await consultRoute.POST(post("/api/agent/consult", { ...ref(s.a), interactionId: s.call.interactionId, target: { kind: "agent", userId: c.userId } }));
    expect([off.status, await off.json()]).toEqual([409, { code: "consult_unproven" }]);
  });
});

/** A second consult while one is open — a three-way counts — is refused. */
async function consulting2(s: Consulting): Promise<string | null> {
  const c = await agent("cal@example.com");
  const r = await ask(s, c.userId);
  return r.status === "refused" ? r.reason : null;
}

describe("consult: the engine's bounds", () => {
  it("a consult not conferenced within 300 s ends on the engine clock: Bea's leg ends, the caller is back with Ann", async () => {
    const s = await consulting();
    await sql`UPDATE consults SET initiated_at = initiated_at - interval '301 seconds'`;
    await sweepConsults(worker.engine);
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "max-seconds" });
    await settle();
    expect(terminated()).toEqual([B_CALL]);
    expect(caller().hold).toBe(false);
  });

  it("a three-way has no such bound", async () => {
    const s = await consulting();
    await conferenceConsult(worker.engine, act(s.a, s.consultId));
    await sql`UPDATE consults SET initiated_at = initiated_at - interval '301 seconds'`;
    await sweepConsults(worker.engine);
    expect(await consult()).toMatchObject({ state: "conferenced" });
  });

  it("the hold cap cancels an open consult as it takes the call", async () => {
    const s = await consulting();
    const [span] = await db.select().from(holdSpans);
    await sql`UPDATE hold_spans SET requested_at = requested_at - interval '3601 seconds'`;
    await sweepConsults(worker.engine);
    const { decide } = await import("@/lib/engine/decide");
    await decide(worker.engine, d => capHold(d, span.id));
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "hold-cap" });
    expect(await rescueVisits()).toHaveLength(1);
    expect(await admitted(s.leg)).toBe("refused");
    expect(await admitted(s.bLeg)).toBe("refused");
  });
});

// ------------------------------------------------------------------ crash cells (plan 04 Phase 2: three, as slice 7's)

type Match = (method: string, path: string, form?: Record<string, string>) => boolean;
/** The dying executor's HTTP client (`slice7.int.test.ts`'s): stops at the matched request once the provider has it, then
 * never resolves anything. */
function dyingApi(real: TelnyxApi, at: Match) {
  let dead = false;
  const died = Promise.withResolvers<void>();
  const forever = () => new Promise<never>(() => {});
  function wrap<A extends unknown[], R>(method: string, fn: (path: string, ...rest: A) => Promise<R>) {
    return async (path: string, ...rest: A): Promise<R> => {
      if (dead) return forever();
      const form = method === "POST" && rest[0] && typeof rest[0] === "object" ? rest[0] as Record<string, string> : undefined;
      if (!at(method, decodeURIComponent(path.split("?")[0]), form)) return fn(path, ...rest);
      dead = true;
      const before = world.effects.length + world.reads.length;
      void fn(path, ...rest).catch(() => {});
      for (let i = 0; i < 500 && world.effects.length + world.reads.length === before; i++) await sleep(5);
      died.resolve();
      return forever();
    };
  }
  const dying = { get: wrap("GET", real.get), postForm: wrap("POST", real.postForm), getUri: wrap("GET", real.getUri),
    postJson: wrap("POST", real.postJson), patchJson: wrap("PATCH", real.patchJson), delete: wrap("DELETE", real.delete),
    postText: wrap("POST", real.postText) } as unknown as TelnyxApi;
  return { api: dying, died: died.promise };
}
async function takeover() {
  const next = await acquireExecutorLease(testIdentity(2), worker.engine, async id => id === testIdentity());
  expect(next.recoveryRequired).toBe(true);
  const recovery = takeoverRecovery(worker.engine, next, reads(), { retryMs: 0, applyBuffered });
  const until = Date.now() + 8000;
  while (next.recoveryRequired && Date.now() < until) {
    await heartbeatEngine(worker.engine); await heartbeatExecutor(next);
    await recovery.step();
    if (next.recoveryRequired) await sleep(5);
  }
  if (next.recoveryRequired) throw new Error("recovery did not complete");
  return { next, gate: new ExecutorGate(next) };
}
async function lastStep(next: ExecutorLease) {
  await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE state IN ('planned', 'in_flight')`;
  await sweepDeadlines(worker.engine);
  await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '31 minutes', dispatched_at = dispatched_at - interval '31 minutes'`;
  await reconcileUncertain(worker.engine, next, reads());
}
const byKind = async (kind: string) => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === kind)
  .sort((a, b) => Number(a.decisionSeq - b.decisionSeq) || a.decisionOrdinal - b.decisionOrdinal);

interface Cell {
  kind: "member.hold" | "leg.terminate-obsolete"; effect: EffectKind;
  /** Commits the decision under test; leaves its command pending. */
  arrange(): Promise<Consulting | Awaited<ReturnType<typeof onCall>> & { b: Agent }>;
  dispatch(gate: ExecutorGate, m: ProviderMutations, r: ProviderReads): Promise<void>;
  at: Match;
  /** After recovery: the caller is not stranded, and the consult says what happened. */
  check(ctx: Record<string, unknown>, applied: boolean, gate: ExecutorGate): Promise<void>;
}
const CELLS: Record<string, Cell> = {
  /** After the consult decision, before the caller's hold is sent. */
  "consult-hold": {
    kind: "member.hold", effect: "hold",
    async arrange() {
      const s = await onCall();
      const b = await agent("bea@example.com");
      expect(await ask(s, b.userId)).toMatchObject({ status: "accepted" });
      return { ...s, b };
    },
    dispatch: (gate, m, r) => dispatchHolds(worker.engine, gate, m.hold, r),
    at: (method, path) => method === "POST" && path === PARTICIPANT(TX.call),
    async check(ctx, applied, gate) {
      const s = ctx as Consulting;
      // Review C2: Bea is asked only on a confirmed hold. A hold Telnyx took is found by the takeover inventory's read,
      // inside its deadline, and the ask goes out; one it never applied is never confirmed — the ask fails `hold-failed`
      // and Bea is never asked.
      await sweepConsults(worker.engine);
      expect(caller().hold).toBe(applied);
      if (applied) {
        expect(await consult()).toMatchObject({ state: "offered" });
        expect(await listOffers("tnt_tx", s.b.userId)).toEqual([expect.objectContaining({ consult: expect.objectContaining({ fromName: "ann" }) })]);
        // Back to caller is never dead after a crash: its unhold is sent by the successor and proven by its read.
        expect(await cancelConsult(worker.engine, act(s.a, (await consult()).id))).toEqual({ status: "ok" });
        await dispatchHolds(worker.engine, gate, mutationsOf(api()).hold, reads());
        expect((await byKind("member.hold")).at(-1)).toMatchObject({ state: "accepted" });
        expect(caller().hold).toBe(false);
      } else {
        expect(await consult()).toMatchObject({ state: "failed", failureCause: "hold-failed" });
        expect(await listOffers("tnt_tx", s.b.userId)).toEqual([]);
        expect(await readConsultView(s.a.userId)).toMatchObject({ state: "failed", failureCause: "hold-failed" });
      }
    },
  },
  /** Between Hand over and Ann's termination. */
  "hand-over": {
    kind: "leg.terminate-obsolete", effect: "terminate",
    async arrange() {
      const s = await consulting();
      expect(await completeConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
      // The unhold goes first (healthy executor); then the termination is due.
      await dispatchHolds(worker.engine, worker.gate, mutationsOf(api()).hold, reads());
      return s;
    },
    dispatch: (gate, m) => dispatchCleanup(worker.engine, gate, m.terminate),
    at: (method, path, form) => method === "POST" && path === `${T}/Calls/${A_CALL}` && form?.Status === "completed",
    async check(ctx, applied) {
      const s = ctx as Consulting;
      // Decided before the crash: Bea owns the call and the caller is with her, whether or not Ann's leg was ended.
      expect(await consult()).toMatchObject({ state: "completed", closeReason: "handed-over" });
      expect(await interaction()).toMatchObject({ state: "live", ownerUserId: s.b.userId });
      expect(caller().hold).toBe(false);
      expect(world.calls.get(A_CALL)!.status).toBe(applied ? "completed" : "in-progress");
      expect(await rescueVisits()).toEqual([]);
    },
  },
  /** Between Three-way and the unhold. */
  "three-way": {
    kind: "member.hold", effect: "hold",
    async arrange() {
      const s = await consulting();
      expect(await conferenceConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
      return s;
    },
    dispatch: (gate, m, r) => dispatchHolds(worker.engine, gate, m.hold, r),
    at: (method, path, form) => method === "POST" && path === PARTICIPANT(TX.call) && form?.Hold === "false",
    async check(_ctx, applied) {
      expect(await consult()).toMatchObject({ state: "conferenced" });
      expect(caller().hold).toBe(!applied);
    },
  },
};
// The executor dies once Telnyx has the request, and Telnyx did or did not apply it: each cell's `check` turns only on
// that. Where else it can die is the executor's, not the consult's: slice 7's crash cells run every point for a hold and
// a termination (before the send, which the successor sees as this unapplied cell, and after Telnyx's answer, which a
// client that never returns makes this applied one).
const POINTS: Array<{ mode: EffectMode; applied: boolean; callbacks: "delivered" | "lost" | "none" }> = [
  { mode: "stall", applied: false, callbacks: "none" },
  { mode: "applied-stall", applied: true, callbacks: "delivered" },
  { mode: "applied-stall", applied: true, callbacks: "lost" },
];
// A hold has no callback (G2): "delivered" and "lost" are the same cell for it.
const RUNS = Object.keys(CELLS).flatMap(name => POINTS.map(p => ({ name, ...p }))).filter(c => !(CELLS[c.name].effect === "hold" && c.callbacks === "delivered"));

describe.sequential("consult crash cells — the executor dies mid-dispatch after each consult decision", () => {
  it.each(RUNS)("$name: dies at the provider (provider: $mode; callbacks $callbacks)", async ({ name, mode, applied, callbacks }) => {
    const c = CELLS[name];
    const ctx = await c.arrange();
    const pending = (await byKind(c.kind)).filter(x => x.state === "pending").at(-1)!;
    expect(pending).toBeTruthy();
    const sentBefore = effects(c.effect).length;
    world.mode[c.effect] = mode;
    const dying = dyingApi(api(), c.at);
    void c.dispatch(worker.gate, mutationsOf(dying.api), readsOf(dying.api));
    await dying.died;
    const sentAtCrash = effects(c.effect).length - sentBefore;
    expect(sentAtCrash).toBe(1);
    if (callbacks === "delivered") await deliver(); else world.drainCallbacks();
    const successor = await takeover();
    expect((await db.select().from(executorInventories).where(eq(executorInventories.outcome, "completed")))[0]).toBeTruthy();
    world.mode = {};
    await c.dispatch(successor.gate, mutationsOf(api()), reads());
    await lastStep(successor.next);
    // Nothing sent twice; nothing claimed or lost.
    expect(effects(c.effect).length - sentBefore).toBe(sentAtCrash);
    const final = (await db.select().from(commands).where(eq(commands.id, pending.id)))[0];
    const subs = await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, pending.id));
    expect(subs).toHaveLength(1);
    expect(subs[0].knowledgeState).not.toBe("never-executed");
    if (applied) expect(final.state).toBe("accepted");
    else {
      expect(final.state).toBe("unresolved");
      expect((await db.select().from(unresolvedExecutions).where(eq(unresolvedExecutions.commandId, pending.id)))[0].disposition).toBe("open");
    }
    await c.check(ctx as Record<string, unknown>, applied, successor.gate);
  });
});

// ------------------------------------------------------------------ review 5c (EC-build/5c-warm-transfer/REVIEW.md): its proofs, as red tests

const agentsAdmitted = async () => (await db.select().from(admissions)).filter(x => x.role === "agent" && x.state === "admitted").length;
/** C1: the caller is back on the lost-agent rails — held, one waiting rescue visit with its place kept, orphaned, nobody owns the call. */
async function fellBack(at: { call: Caller }, held = true) {
  expect(await agentsAdmitted()).toBe(0);
  expect((await rescueVisits()).map(v => v.state)).toEqual(["waiting"]);
  expect(await events("interaction.orphaned")).toEqual(expect.arrayContaining([expect.objectContaining({ cause: "consult-agents-lost" })]));
  expect((await interaction())).toMatchObject({ state: "live", ownerUserId: null });
  await settle();
  expect(caller().hold).toBe(held);
  // Max wait runs: past it, the caller goes to voicemail like any caller nobody answered.
  await sql`UPDATE queue_visits SET entered_at = entered_at - interval '121 seconds' WHERE cause = 'rescue'`;
  await sweepQueueVisits(worker.engine);
  expect((await rescueVisits())[0]).toMatchObject({ state: "left", exitReason: "timed-out", next: "voicemail" });
  expect((await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect" && c.interactionId === at.call.interactionId)).toHaveLength(1);
}

describe("review 5c C1: the last agent leaves — the caller falls back exactly as a single agent's does", () => {
  it("R1 consult: Ann's line drops (her window open), then Bea's — held, re-queued with max wait, orphaned, owner cleared; Ann alone offered the re-attach", async () => {
    const s = await consulting();
    const c = await agent("cal@example.com");
    await drops(A_CALL, s.leg, s.call);
    await drops(B_CALL, s.bLeg, s.call);
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "target-left" });
    expect(await listOffers("tnt_tx", s.a.userId)).toEqual([expect.objectContaining({ interactionId: s.call.interactionId, reattach: true })]);
    expect(await listOffers("tnt_tx", c.userId)).toEqual([expect.objectContaining({ interactionId: s.call.interactionId, reattach: false })]);
    await fellBack(s);
  });

  it("R2 three-way: Ann drops, then Bea — the caller is held again (never left unheld in an empty room) and re-queued; the lost Ann does not own it", async () => {
    const s = await consulting();
    await conferenceConsult(worker.engine, act(s.a, s.consultId));
    await settle();
    expect(caller().hold).toBe(false);
    await drops(A_CALL, s.leg, s.call);
    await drops(B_CALL, s.bLeg, s.call);
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "three-way-ended", leftByUserId: s.b.userId });
    expect(await events("consult.owner_passed")).toEqual([]);
    await fellBack(s);
    expect(holdsSentTo(TX.call)).toEqual(["true", "false", "true"]);
  });

  it("R3 consult: Ann's line drops and the 300 s bound passes inside her window — nothing is released or unheld while she may come back", async () => {
    const s = await consulting();
    await drops(A_CALL, s.leg, s.call);
    await sql`UPDATE consults SET initiated_at = initiated_at - interval '301 seconds'`;
    await sweepConsults(worker.engine);
    await settle();
    expect(await consult()).toMatchObject({ state: "connected", ownerLostAt: expect.any(Date) });
    expect(await admitted(s.bLeg)).toBe("admitted");
    expect(caller().hold).toBe(true);
    expect(terminated()).toEqual([]);
    // Her window runs out: the call is Bea's, the caller still held; Bea resumes.
    await sql`UPDATE consults SET owner_lost_at = owner_lost_at - interval '46 seconds'`;
    await sweepConsults(worker.engine);
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "originator-lost" });
    expect((await interaction()).ownerUserId).toBe(s.b.userId);
    expect(await rescueVisits()).toEqual([]);
  });

  it("both drop at once (their leaves in one batch, either order): the caller falls back once", async () => {
    for (const order of ["a-first", "b-first"] as const) {
      await resetDb(); resetWebhookConnection(); world.reset();
      await db.insert(tenants).values({ id: "tnt_tx", name: "Codefox" });
      await db.insert(clients).values({ id: "cli_tx", tenantId: "tnt_tx", name: "Codefox" });
      await db.insert(numbers).values({ id: "num_tx", e164: TX.number, tenantId: "tnt_tx", clientId: "cli_tx", label: "Telnyx line", driver: "telnyx" });
      await db.insert(calendars).values({ id: "cal_tx", tenantId: "tnt_tx", name: "Codefox", timeZone: "Africa/Johannesburg",
        weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" });
      const [today] = await sql<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS d`;
      await db.insert(calendarDays).values({ id: "cdy_force", calendarId: "cal_tx", date: today.d, kind: "open", reason: "test" });
      worker.engine = await acquireEngineLease(testIdentity());
      worker.executor = await acquireExecutorLease(testIdentity(), worker.engine, async () => false);
      worker.gate = new ExecutorGate(worker.executor);
      const s = await consulting();
      const legs = order === "a-first" ? [[A_CALL, s.leg], [B_CALL, s.bLeg]] : [[B_CALL, s.bLeg], [A_CALL, s.leg]];
      for (const [sid, leg] of legs) {
        world.participants.get(sid)!.status = "completed"; world.calls.get(sid)!.status = "completed";
        expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status", conferenceEvent("participant-leave",
          { SequenceNumber: nextSeq(), CallSid: sid, CallSidLegacy: sid, ConnectionId: TX_AGENT.connection, FriendlyName: s.call.mediaSessionId, ParticipantLabel: leg })))).status).toBe(204);
      }
      await correlateInbox(worker.engine);
      expect(await agentsAdmitted()).toBe(0);
      expect((await rescueVisits()).map(v => v.state)).toEqual(["waiting"]);
      expect((await interaction()).ownerUserId).toBeNull();
      await settle();
      expect(caller().hold).toBe(true);
    }
  });
});

describe("review 5c I1: Bea while Ann's line is down — Take the caller, or Leave; her Hang up is a Leave", () => {
  it("R5 consult: Bea's Leave is a Leave (not not_shared): her leg ends, the caller stays held and falls back under Ann's window", async () => {
    const s = await consulting();
    await drops(A_CALL, s.leg, s.call);
    expect(await readConsultView(s.b.userId)).toMatchObject({ state: "connected", ownerLostUntil: expect.any(String), tookCall: false });
    expect(await leaveCall(worker.engine, { ...s.b, interactionId: s.call.interactionId })).toEqual({ status: "left" });
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "target-left" });
    await fellBack(s);
    expect(terminated()).toEqual([B_CALL]);
    expect(world.calls.get(TX.call)!.status).toBe("in-progress");
    expect(await listOffers("tnt_tx", s.a.userId)).toEqual([]); // the rescue visit timed out above; nothing left to offer
  });

  it("R5 consult: Bea's Hang up in that state never ends the caller's call — it is her Leave", async () => {
    const s = await consulting();
    await drops(A_CALL, s.leg, s.call);
    expect(await hangUp(worker.engine, { ...s.b, interactionId: s.call.interactionId })).toEqual({ status: "ended" });
    await settle();
    expect(terminated()).toEqual([B_CALL]);
    expect(world.calls.get(TX.call)!.status).toBe("in-progress");
    expect(await consult()).not.toMatchObject({ closeReason: "call-ended" });
    expect((await rescueVisits()).map(v => v.state)).toEqual(["waiting"]);
    // Ann comes back to her caller: the re-attach answers the rescue visit and unholds them.
    expect(await listOffers("tnt_tx", s.a.userId)).toEqual([expect.objectContaining({ reattach: true })]);
  });

  it("R2b three-way: Ann drops; Bea's Leave → the caller is held again and re-queued", async () => {
    const s = await consulting();
    await conferenceConsult(worker.engine, act(s.a, s.consultId));
    await settle();
    await drops(A_CALL, s.leg, s.call);
    expect(await leaveCall(worker.engine, { ...s.b, interactionId: s.call.interactionId })).toEqual({ status: "left" });
    await fellBack(s);
  });

  it("Take the caller: Bea owns the call, the caller is unheld with her; Ann's dropped leg can no longer come back; she now has a call to wrap up", async () => {
    const s = await consulting();
    await drops(A_CALL, s.leg, s.call);
    expect(await takeCaller(worker.engine, act(s.a, s.consultId))).toEqual({ status: "refused", reason: "not_your_consult" });
    expect(await takeCaller(worker.engine, act(s.b, s.consultId))).toEqual({ status: "ok" });
    await settle();
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "taken-over", targetTookAt: expect.any(Date) });
    expect((await interaction()).ownerUserId).toBe(s.b.userId);
    expect(caller().hold).toBe(false);
    expect(await rescueVisits()).toEqual([]);
    expect(await listOffers("tnt_tx", s.a.userId)).toEqual([]);
    expect(await readConsultView(s.b.userId)).toMatchObject({ closeReason: "taken-over", owner: "me", tookCall: true });
    expect(await takeCaller(worker.engine, act(s.b, s.consultId))).toEqual({ status: "refused", reason: "consult_closed" });
    expect(await hangUp(worker.engine, { ...s.b, interactionId: s.call.interactionId })).toEqual({ status: "ended" });
    expect(await wrapUp(worker.engine, { ...s.b, interactionId: s.call.interactionId, outcome: "resolved", note: null })).toMatchObject({ status: "recorded" });
  });

  it("Take is only while Ann's line is down", async () => {
    const s = await consulting();
    expect(await takeCaller(worker.engine, act(s.b, s.consultId))).toEqual({ status: "refused", reason: "consult_closed" });
  });
});

describe("review 5c C2: a consult starts only on a confirmed hold", () => {
  async function rejectedHold() {
    const s = await onCall();
    const b = await agent("bea@example.com");
    world.mode = { hold: "rejected" };
    expect(await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: true })).toEqual({ status: "ok", held: true });
    await settle(); await settle();
    world.mode = {};
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE kind = 'hold-customer'`;
    await sql`UPDATE commands SET deadline = clock_timestamp() - interval '1 second' WHERE desired_effect->>'kind' = 'member.hold'`;
    for (let i = 0; i < 3; i++) { await reconcileUncertain(worker.engine, worker.executor, reads()); await sweepDeadlines(worker.engine); }
    expect((await db.select().from(operations)).filter(o => o.kind === "hold-customer").map(o => o.state)).toEqual(["failed"]);
    expect(caller().hold).toBe(false);
    return { ...s, b };
  }

  it("R4 Ann's earlier Hold failed: Consult asks for the hold again and waits — Bea is asked only once its read-back proves the caller held", async () => {
    const s = await rejectedHold();
    const r = await ask(s, s.b.userId);
    expect(r).toMatchObject({ status: "accepted" });
    expect(await consult()).toMatchObject({ state: "holding" });
    expect(await listOffers("tnt_tx", s.b.userId)).toEqual([]);
    expect(await readConsultView(s.b.userId)).toBeNull();
    expect(await readConsultView(s.a.userId)).toMatchObject({ state: "holding", role: "originator" });
    await settle();
    expect(caller().hold).toBe(true);
    expect(await consult()).toMatchObject({ state: "offered" });
    const offers = await listOffers("tnt_tx", s.b.userId);
    await noteConsultAlerting(s.b.userId, offers.filter(o => o.consult).map(o => o.interactionId));
    await joins(s.b, s.call, B_CALL);
    await settle();
    expect(await consult()).toMatchObject({ state: "connected" });
    expect(caller().hold).toBe(true);
  });

  it("the hold is refused again: the consult fails hold-failed — Bea never asked, the caller never held; Ann is told (and may try again)", async () => {
    const s = await rejectedHold();
    world.mode = { hold: "rejected" };
    await ask(s, s.b.userId);
    await settle(); await settle();
    world.mode = {};
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE kind = 'hold-customer' AND state IN ('planned', 'in_flight')`;
    await sweepDeadlines(worker.engine);
    await sweepConsults(worker.engine);
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "hold-failed" });
    expect(await listOffers("tnt_tx", s.b.userId)).toEqual([]);
    expect(caller().hold).toBe(false);
    expect(await readConsultView(s.a.userId)).toMatchObject({ state: "failed", failureCause: "hold-failed" });
    expect(await readConsultView(s.b.userId)).toBeNull();
    expect(await events("agent.miss_counted")).toEqual([]);
    expect(await ask(s, s.b.userId)).toMatchObject({ status: "accepted" });
  });

  it("an ask whose hold is never confirmed gives up after its bound", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    world.mode = { hold: "stall" };
    await ask(s, b.userId);
    // Held open by the stalled hold until `release`, and awaited after it: a pass left running into the next test's
    // TRUNCATE holds row locks there and deadlocks it.
    const stalled = settle();
    await sleep(50);
    await sql`UPDATE consults SET initiated_at = initiated_at - interval '41 seconds'`;
    await sweepConsults(worker.engine);
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "hold-failed" });
    world.release();
    await stalled;
  });
});

describe("review 5c I2: a consult is not a call the colleague took; the owner's wrap-up is the call's outcome", () => {
  it("Back to caller: Bea's day and the caller's history do not show it; Ann's day shows one call whose talk leaves the consult out", async () => {
    const s = await consulting();
    await cancelConsult(worker.engine, act(s.a, s.consultId));
    await settle();
    await deliver(); // Bea's leg leaves
    await projectReports(); // stage 4c: my day is read from the Reports projector
    const bea = await agentToday(s.b.userId);
    expect(bea.totals.calls).toBe(0);
    expect(bea.calls).toEqual([]);
    const ann = await agentToday(s.a.userId);
    expect(ann.totals.calls).toBe(1);
    const history = await callerHistory({ id: s.a.userId, role: "admin" }, s.call.interactionId, { includeAnchor: true });
    expect(history?.recent[0]?.agentNames).toEqual(["ann"]);
    // Bea is not left "in wrap-up" for a call she never took: she is free for the next.
    const c = await agent("cal@example.com");
    expect((await transferTargets(db, "tnt_tx", c.userId)).find(x => x.userId === s.b.userId)?.state).toBe("available");
  });

  it("a declined ask appears nowhere for Bea", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    await ask(s, b.userId);
    await settle();
    await declineOffer(worker.engine, { ...b, interactionId: s.call.interactionId });
    await projectReports();
    expect((await agentToday(b.userId)).totals.calls).toBe(0);
    const history = await callerHistory({ id: s.a.userId, role: "admin" }, s.call.interactionId, { includeAnchor: true });
    expect(history?.recent[0]?.agentNames).toEqual(["ann"]);
  });

  it("Hand over: the call is Bea's — her Today counts it; its outcome is her wrap-up even though Ann's came later", async () => {
    const s = await consulting();
    await completeConsult(worker.engine, act(s.a, s.consultId));
    await settle();
    await projectReports(); // stage 4c: my day is read from the Reports projector
    expect((await agentToday(s.b.userId)).totals.calls).toBe(1);
    expect(await readConsultView(s.b.userId)).toMatchObject({ tookCall: true });
    expect(await wrapUp(worker.engine, { ...s.b, interactionId: s.call.interactionId, outcome: "resolved", note: "sorted" })).toMatchObject({ status: "recorded" });
    expect(await wrapUp(worker.engine, { ...s.a, interactionId: s.call.interactionId, outcome: "follow_up", note: "handed to Bea" })).toMatchObject({ status: "recorded" });
    const viewer = { id: s.a.userId, role: "admin" };
    expect((await listCalls(viewer)).find(r => r.interactionId === s.call.interactionId)?.outcome).toBe("resolved");
    const history = await callerHistory(viewer, s.call.interactionId, { includeAnchor: true });
    expect(history?.recent[0]).toMatchObject({ note: "sorted", agentNames: ["ann", "bea"] });
    // The warm hand-over names both, in call detail and as the recording's transfer flag.
    const detail = await callDetail(viewer, s.call.interactionId);
    expect(detail?.timeline.find(e => e.type === "transfer.completed")).toMatchObject({ who: "bea", detail: "warm hand-over from ann" });
  });
});

// ------------------------------------------- stage 4c: agent figures over a consult, and an early-read join (plan 02 P5)

describe("stage 4c: agent figures — a warm hand-over and a join confirmed by the early read", () => {
  type Fact = { user_id: string; joined_at: string | null; left_at: string | null; talk_ms: number | null; hold_ms: number | null; segments: number };
  const factOf = async (userId: string) => (await sql<Fact[]>`SELECT user_id, joined_at, left_at, talk_ms::float8 AS talk_ms, hold_ms::float8 AS hold_ms,
    segments FROM report_agent_facts WHERE user_id = ${userId}`)[0];
  const t = (v: string | Date | null) => v === null ? null : new Date(v).getTime();
  /** The caller's confirmed holds inside [from, to], as the projector clips them. */
  const heldWithin = async (from: number, to: number) => (await sql<{ held: string; unheld: string | null }[]>`SELECT held_confirmed_at AS held,
    coalesce(unheld_confirmed_at, closed_at) AS unheld FROM hold_spans WHERE held_confirmed_at IS NOT NULL`)
    .reduce((sum, h) => sum + Math.max(0, Math.min(h.unheld === null ? to : t(h.unheld)!, to) - Math.max(t(h.held)!, from)), 0);

  it("warm hand-over: Bea's call starts when the caller became hers — the consult is neither her talk nor her hold; for Ann it is hold, not talk", async () => {
    const s = await consulting();
    expect(await completeConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
    await settle();
    await sleep(30);
    expect(await hangUp(worker.engine, { ...s.b, interactionId: s.call.interactionId })).toMatchObject({ status: "ended" });
    await settle();
    // Her browser leaves the room too (the fake world ends no room of its own accord).
    await drops(B_CALL, s.bLeg, s.call);
    await wrapUp(worker.engine, { ...s.a, interactionId: s.call.interactionId, outcome: "resolved", note: null });
    await wrapUp(worker.engine, { ...s.b, interactionId: s.call.interactionId, outcome: "resolved", note: null });
    await rebuildReports();
    await projectReports();
    const [c] = await sql<{ took: string; connected: string }[]>`SELECT target_took_at AS took, connected_at AS connected FROM consults`;
    const ann = await factOf(s.a.userId), bea = await factOf(s.b.userId);
    expect(ann && bea).toBeTruthy();
    // Bea: from the moment the caller became hers (not her join to the consult) to her leave.
    expect(t(bea.joined_at)).toBe(t(c.took));
    expect(t(c.took)! - t(c.connected)!).toBeGreaterThan(0);
    const beaHold = await heldWithin(t(c.took)!, t(bea.left_at)!);
    expect(bea).toMatchObject({ segments: 1, hold_ms: beaHold, talk_ms: t(bea.left_at)! - t(c.took)! - beaHold });
    // Ann: her whole call, the consult's hold (the caller held while she spoke to Bea) as hold, never as talk.
    const annHold = await heldWithin(t(ann.joined_at)!, t(ann.left_at)!);
    expect(annHold).toBeGreaterThan(0);
    expect(ann).toMatchObject({ segments: 1, hold_ms: annHold, talk_ms: t(ann.left_at)! - t(ann.joined_at)! - annHold });
  });

  it("a join confirmed by the early participant read is timed from the read (our clock), not from the notification that came after", async () => {
    const call = await waitingCaller();
    const a = await agent();
    const leg = await joins(a, call, A_CALL, false);
    const [join] = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "member.join" && c.agentSessionGeneration !== null);
    expect(join.state).toBe("submitted");
    await sql`UPDATE command_submissions SET pre_send_at = clock_timestamp() - interval '750 milliseconds',
      dispatched_at = CASE WHEN dispatched_at IS NULL THEN NULL ELSE clock_timestamp() - interval '750 milliseconds' END WHERE command_id = ${join.id}`;
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(1);
    const [read] = await sql<{ at: string }[]>`SELECT recorded_at AS at FROM call_events WHERE type = 'agent.join_read' AND payload->>'outcome' = 'confirmed'`;
    await sleep(40);
    // Her notification arrives after all: the same join, applied later.
    await conference("participant-join", { CallSid: A_CALL, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId, ParticipantLabel: leg });
    const [notified] = await sql<{ at: string | null }[]>`SELECT applied_at AS at FROM observations WHERE leg_id = ${leg} AND type = 'member.joined'`;
    expect(t(notified.at)).toBeGreaterThan(t(read.at)!);
    await hangUp(worker.engine, { ...a, interactionId: call.interactionId });
    await settle();
    await drops(A_CALL, leg, call);
    await projectReports();
    const fact = await factOf(a.userId);
    expect(t(fact.joined_at)).toBe(t(read.at));
    expect(fact.talk_ms).toBe(t(fact.left_at)! - t(read.at)!);
  });
});

// Keep the imports the cells' types need referenced.
void legs;
