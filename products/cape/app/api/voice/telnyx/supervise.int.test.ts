import { after } from "next/server";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { accessLog } from "@/lib/db/schema/admin";
import { admissions, callEvents, interactions, legs } from "@/lib/db/schema/engine";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { commands, commandSubmissions, unresolvedExecutions } from "@/lib/db/schema/executor";
import { transferDestinations } from "@/lib/db/schema/hold-transfer";
import { recordingProfiles } from "@/lib/db/schema/recordings";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { monitorSessions, supervisions } from "@/lib/db/schema/supervision";
import { executorInventories } from "@/lib/db/schema/reconciliation";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { startTelnyxWorld, type Callback, type EffectKind, type EffectMode, type TelnyxWorld } from "@/lib/test/telnyx-world";
import { telnyxRequest } from "@/lib/test/telnyx";
import { expectTickFailure } from "@/lib/test/tick-guard";
import { readProofTelnyx, unprovenTelnyx } from "@/lib/test/unproven";
import { agentLegInstruction, conferenceEvent, inboundInstruction, TX, TX_AGENT } from "@/lib/test/telnyx-fixtures";
import { acquireEngineLease, heartbeatEngine } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate, heartbeatExecutor, type ExecutorLease } from "@/lib/executor/lease";
import { testIdentity } from "@/lib/test/worker";
import { acceptService, agentJoinService, decisionService, deviceTokenService, superviseService } from "@/lib/worker/service";
import { planAgentJoin, planInboundCall, superviseAvailability, superviseEnd, superviseMode, superviseStart } from "@/lib/voice/inbound";
import { createSession } from "@/lib/auth/session";
import * as superviseRoute from "@/app/api/lead/supervise/route";
import * as superviseModeRoute from "@/app/api/lead/supervise/[id]/mode/route";
import * as superviseEndRoute from "@/app/api/lead/supervise/[id]/end/route";
import * as leadAgentsRoute from "@/app/api/lead/agents/route";
import * as statusRoute from "@/app/api/agent/status/route";
import * as monitoringRoute from "@/app/api/admin/monitoring/route";
import * as monitoringClientRoute from "@/app/api/admin/monitoring/[clientId]/route";
import { configureVoicemail } from "@/lib/engine/voicemail";
import { claimSession } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { decide } from "@/lib/engine/decide";
import { capHold, holdCall } from "@/lib/engine/hold";
import { transferCall } from "@/lib/engine/transfer";
import { endDeactivatedSessions } from "@/lib/engine/agent-status";
import { sweepDeadlines } from "@/lib/engine/deadlines";
import { completeConsult, conferenceConsult, configureConsult, consultCall, noteConsultAlerting } from "@/lib/engine/consult";
import { applyPendingRecordingStatuses, ensureProfileB } from "@/lib/engine/recording";
import { configureRecordingPause, pauseRecording, readRecordingPauses } from "@/lib/engine/recording-pause";
import { configureSupervision, endSupervision, readLeadSupervision, readSupervisionNotice, readSupervisorLegs, setSupervisionMode, startSupervision,
  supervisionAvailability, sweepSupervisions } from "@/lib/engine/supervise";
import { overrideLeadScopeForTest } from "@/lib/lead/scope";
import { listOffers } from "@/lib/agent/session";
import { callDetail } from "@/lib/calls/query";
import { dispatchCleanup, dispatchHolds, dispatchMemberSets, dispatchRecordingPauses, dispatchRecordingStarts } from "@/lib/executor/cleanup";
import { reconcileUncertain } from "@/lib/executor/reconcile";
import { takeoverRecovery } from "@/lib/executor/inventory";
import { normalizePendingCallStatus } from "@/lib/driver/intake/call-status";
import { normalizePendingConference } from "@/lib/driver/intake/conference";
import { telnyxApi, type TelnyxApi } from "@/lib/driver/telnyx/api";
import { telnyxDeviceCredentials } from "@/lib/driver/telnyx/device";
import { telnyxDriver } from "@/lib/driver/telnyx";
import { telnyxMutations } from "@/lib/driver/telnyx/executor";
import { telnyxCallStatusReader, telnyxConferenceReader } from "@/lib/driver/telnyx/fields";
import { telnyxReads } from "@/lib/driver/telnyx/reads";
import * as incoming from "./incoming/route";
import * as agentJoin from "./agent-join/route";
import * as conferenceStatus from "./conference-status/route";
import * as callStatusRoute from "./call-status/route";
import * as recordingStatusRoute from "./recording-status/route";

/**
 * Stage 5e (plan 04 Phase 4; `05` v3 SV-1 … SV-3; `02` TX-10, CV-3; founder decision D3): a team lead listens, whispers
 * and barges — reproduce-first on the stateful Telnyx fake (`lib/test/telnyx-world.ts`, which now takes a participant's
 * `Muted` / `Coaching` / `CallSidToCoach` and reads them back), every callback through the real signed routes.
 *
 * The risk (plan 04 §5 risk 3) is a whisper reaching the caller, or monitoring outliving its authority. So: each mode is
 * proven by a participant read-back before the lead's strip says so; the recording (profile B: the customer's own leg)
 * never carries a whisper; and one predicate (`canMonitor`) is re-run in the same decision as every transfer, consult
 * step, hand-over, external transfer, hold cap, recording pause and the lead's deactivation — a test injects a scope
 * that denies, and each of those decisions must end the supervision and end the lead's leg.
 *
 * Supervision ships refused on Telnyx (`supervises` is all "unknown" until the harness's hear-matrix); these tests force
 * it on with the test seam, and one block checks the refusal itself (and Twilio's; Twilio's modes run in
 * `app/api/voice/twilio/parity.int.test.ts`).
 */
const saved = vi.hoisted(() => {
  const keep = { CAPE_VOICE_DRIVER: process.env.CAPE_VOICE_DRIVER, TELNYX_ACCOUNT_SID: process.env.TELNYX_ACCOUNT_SID };
  process.env.CAPE_VOICE_DRIVER = "telnyx";
  process.env.TELNYX_ACCOUNT_SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"; // = TX.account
  return keep;
});
vi.mock("@/lib/voice/inbound", () => ({ planInboundCall: vi.fn(), planAgentJoin: vi.fn(), planMenuChoice: vi.fn(), reportInboundDelivery: vi.fn(),
  superviseStart: vi.fn(), superviseMode: vi.fn(), superviseEnd: vi.fn(), superviseAvailability: vi.fn() }));
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));

const e = env();
const KEY = "cape-integration-test-telnyx-key";
const T = `/v2/texml/Accounts/${TX.account}`;
const PARTICIPANT = (sid: string) => `${T}/Conferences/${TX.conference}/Participants/${sid}`;
const A_CALL = TX_AGENT.call, B_CALL = "v3:BeaLegBeaLegBeaLegBeaLeg_0123456789";
const LEAD_CALL = "v3:SamLegSamLegSamLegSamLegSam_0123456789", LEAD2_CALL = "v3:LizLegLizLegLizLegLizLegLiz_0123456789";
const DEST = "+14125550134";
let world: TelnyxWorld;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: ExecutorLease; gate: ExecutorGate };
let credentials: ReturnType<typeof telnyxDeviceCredentials>;
const AGENT_JOIN_URL = `${e.BASE_URL}/api/voice/telnyx/agent-join`;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let seq = 100;
const nextSeq = () => String(++seq);
const meta = { ip: null, userAgent: null };

beforeAll(async () => { world = await startTelnyxWorld(); });
afterAll(async () => {
  await world.close();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); world.reset();
  configureSupervision({ assumeProven: true });
  configureConsult({ assumeIsolation: true });
  configureRecordingPause({ assumeProven: true, limitOverrideSeconds: null });
  await ensureProfileB();
  overrideLeadScopeForTest(null);
  const engine = await acquireEngineLease(testIdentity());
  const executor = await acquireExecutorLease(testIdentity(), engine, async () => false);
  const gate = new ExecutorGate(executor);
  worker = { engine, executor, gate };
  credentials = telnyxDeviceCredentials(api(), TX_AGENT.connection, AGENT_JOIN_URL);
  const config = { baseUrl: e.BASE_URL, accountSid: TX.account, planSecret: e.APP_SECRET };
  const plan = decisionService(engine, executor, config);
  const join = agentJoinService(engine, executor, { ...config, twimlAppSid: TX_AGENT.connection });
  const service = superviseService(engine, credentials);
  vi.mocked(planInboundCall).mockImplementation(ctx => gate.run(() => plan(ctx.inboxId)));
  vi.mocked(planAgentJoin).mockImplementation(inboxId => gate.run(() => join(inboxId)));
  vi.mocked(superviseStart).mockImplementation(args => service.start(args));
  vi.mocked(superviseMode).mockImplementation(args => service.mode(args));
  vi.mocked(superviseEnd).mockImplementation(args => service.end(args));
  vi.mocked(superviseAvailability).mockImplementation(async () => service.availability());
  vi.mocked(after).mockImplementation(() => {});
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
afterEach(() => {
  configureSupervision({ assumeProven: false }); configureConsult({ assumeIsolation: false });
  configureRecordingPause({ assumeProven: false, limitOverrideSeconds: null });
  overrideLeadScopeForTest(null); world.release();
});

// A 429 is asked again at once: the client's back-off between attempts is `lib/driver/telnyx/api.test.ts`'s, and no test
// here is about it (the `rejected` mode answers 429 to every attempt).
const api = () => telnyxApi({ apiKey: KEY, base: world.url, sleep: async () => {}, jitterMs: () => 0 });
const mutationsOf = (a: TelnyxApi) => telnyxMutations(a, TX.account, e.BASE_URL);
const readsOf = (a: TelnyxApi) => telnyxReads(a, TX.account, TX.app, TX_AGENT.connection);
const reads = () => readsOf(api());
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(x => x.payload);
const effects = (kind: EffectKind) => world.effects.filter(x => x.kind === kind);
/** What each `member.set` sent to this participant, in order. */
const modesSentTo = (sid: string) => effects("member-set").filter(x => x.callSid === sid)
  .map(x => ({ Muted: x.form.get("Muted"), Coaching: x.form.get("Coaching"), ...(x.form.has("CallSidToCoach") ? { CallSidToCoach: x.form.get("CallSidToCoach") } : {}) }));
const terminated = () => effects("terminate").map(x => x.callSid);
const sup = async () => (await db.select().from(supervisions).orderBy(supervisions.startedAt)).at(-1)!;
const logged = async (userId: string) => (await db.select().from(accessLog).where(eq(accessLog.userId, userId)).orderBy(accessLog.id))
  .filter(r => r.action.startsWith("supervision.")).map(r => ({ action: r.action, detail: r.detail }));
const byKind = async (kind: string) => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === kind)
  .sort((a, b) => Number(a.decisionSeq - b.decisionSeq) || a.decisionOrdinal - b.decisionOrdinal);

async function applyBuffered() {
  await normalizePendingConference(telnyxConferenceReader([TX.app, TX_AGENT.connection]));
  await normalizePendingCallStatus(telnyxCallStatusReader([TX.app, TX_AGENT.connection]));
  await correlateInbox(worker.engine);
  await applyPendingRecordingStatuses(worker.engine);
}
async function deliver(callbacks: Callback[] = world.drainCallbacks()) {
  for (const cb of callbacks) {
    const route = cb.route === "call-status" ? callStatusRoute : cb.route === "recording-status" ? recordingStatusRoute : conferenceStatus;
    const res = await route.POST(telnyxRequest(`/api/voice/telnyx/${cb.route}`, cb.fields));
    expect(res.status).toBe(204);
  }
  await correlateInbox(worker.engine);
  await applyPendingRecordingStatuses(worker.engine);
}
/** The executor's passes this stage touches, then whatever Telnyx says back. */
async function settle(gate = worker.gate) {
  const m = mutationsOf(api());
  // The tick's order (`dispatchPass`): supervision modes first, so a lead is un-coached or muted before a leg ends.
  await dispatchMemberSets(worker.engine, gate, m.setMember, reads());
  await dispatchCleanup(worker.engine, gate, m.terminate);
  await dispatchHolds(worker.engine, gate, m.hold, reads());
  await dispatchRecordingStarts(worker.engine, gate, m.startRecording);
  await dispatchRecordingPauses(worker.engine, gate, m.setRecordingPaused, reads());
  await deliver();
  await readSupervisorLegs(worker.engine, gate.owner, reads(), { everyTime: true }); // review M2 / C1: the lead's participant read back
}
const conference = async (event: string, over: Record<string, string>) => {
  expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status",
    conferenceEvent(event, { SequenceNumber: nextSeq(), CallSidLegacy: over.CallSid ?? TX.call, ...over })))).status).toBe(204);
  await correlateInbox(worker.engine);
};

// ------------------------------------------------------------------ people and calls

async function agent(email = "ann@example.com", name?: string) {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name: name ?? email.split("@")[0] });
  return { userId: id, ...await claimSession(worker.engine, id, null) };
}
type Agent = Awaited<ReturnType<typeof agent>>;
/** A team lead (the capability on a member, `users.team_lead`), with no console session. */
async function lead(email = "sam@example.com", name = "Sam") {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name, role: "member", teamLead: true });
  return { userId: id, name };
}
type Lead = Awaited<ReturnType<typeof lead>>;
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
  await settle(); // the profile-B recording starts
  const [offer] = await listOffers("tnt_tx");
  return { mediaSessionId, legId, interactionId: offer.interactionId };
}
type Caller = Awaited<ReturnType<typeof waitingCaller>>;
async function joins(who: Agent, call: Caller, callSid: string) {
  const token = await deviceTokenService(credentials)({ ...who });
  if (token.status !== "issued") throw new Error(token.reason);
  const accepted = await acceptService(worker.engine)({ ...who, interactionId: call.interactionId });
  if (accepted.status !== "accepted") throw new Error(`accept refused: ${accepted.reason}`);
  world.addCall(callSid, { connection: TX_AGENT.connection, to: "cape-agent-join", from: token.identity });
  const res = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(token.identity, accepted.joinToken,
    { CallSid: callSid, CallSidLegacy: callSid })));
  expect(res.status).toBe(200);
  const leg = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(await res.text())?.[1];
  if (!leg) throw new Error("join refused");
  world.join(callSid, leg);
  await conference("participant-join", { CallSid: callSid, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId, ParticipantLabel: leg });
  return leg;
}
/** A leg leaves the room and its call ends (an agent's line drops, a lead hangs up). */
async function drops(callSid: string, legId: string, call: Caller) {
  world.participants.get(callSid)!.status = "completed";
  world.calls.get(callSid)!.status = "completed";
  await conference("participant-leave", { CallSid: callSid, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId, ParticipantLabel: legId });
}
async function onCall() {
  const call = await waitingCaller();
  const a = await agent("ann@example.com", "Ann");
  const leg = await joins(a, call, A_CALL);
  return { call, a, leg };
}

/**
 * The lead presses a mode on Ann's card: the start decision, her `monitor` credential, then her browser's own call with
 * the token, through the real agent-join route — answered MUTED — and (unless `report` is false) its participant-join.
 */
async function supervise(l: Lead, s: { call: Caller }, mode: "listen" | "whisper" | "barge" = "listen", callSid = LEAD_CALL, report = true) {
  const r = await superviseService(worker.engine, credentials).start({ leadUserId: l.userId, interactionId: s.call.interactionId, mode, ...meta });
  if (r.status !== "started") throw new Error(`supervise refused: ${r.reason}`);
  world.addCall(callSid, { connection: TX_AGENT.connection, to: "cape-agent-join", from: r.credential.identity });
  const res = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(r.credential.identity, r.joinToken,
    { CallSid: callSid, CallSidLegacy: callSid })));
  const doc = await res.text();
  expect(res.status, doc).toBe(200);
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)![1];
  world.join(callSid, legId, { muted: /muted="true"/.test(doc) });
  if (report) await conference("participant-join", { CallSid: callSid, ConnectionId: TX_AGENT.connection, FriendlyName: s.call.mediaSessionId, ParticipantLabel: legId });
  return { ...r, legId, callSid, doc };
}
type Supervising = Awaited<ReturnType<typeof supervise>>;
const mode = (l: Lead, v: Supervising, m: "listen" | "whisper" | "barge") => setSupervisionMode(worker.engine, { leadUserId: l.userId, supervisionId: v.supervisionId, mode: m, ...meta });
/** Ann on a call, Sam listening to it (joined, listen proven by a participant read — review M2 — the executor idle). */
async function listening() {
  const s = await onCall();
  const sam = await lead();
  const v = await supervise(sam, s);
  await settle();
  return { ...s, sam, v };
}
/** …and whispering to Ann, proven by the read-back. */
async function whispering() {
  const s = await listening();
  expect(await mode(s.sam, s.v, "whisper")).toEqual({ status: "ok", mode: "whisper" });
  await settle();
  expect(await sup()).toMatchObject({ mode: "whisper", appliedMode: "whisper", coachLegId: s.leg });
  return s;
}

// ------------------------------------------------------------------ the capability

describe("5e: shipped refused — every mode waits on its hear-matrix, on Telnyx and (since Twilio parity) on Twilio", () => {
  it("on Telnyx without its evidence each mode is unproven and refused before anything is decided — no row, no session, no token", async () => {
    onTestFinished(unprovenTelnyx()); // telnyx-recheck: proven; the refusal is still the product's for a line without it
    configureSupervision({ assumeProven: false });
    expect(telnyxDriver.supervises).toEqual({ listen: "unknown", whisper: "unknown", barge: "unknown" });
    for (const m of ["listen", "whisper", "barge"] as const) expect(supervisionAvailability(m, telnyxDriver)).toBe("unproven");
    const s = await onCall();
    const sam = await lead();
    for (const m of ["listen", "whisper", "barge"] as const)
      expect(await startSupervision(worker.engine, { leadUserId: sam.userId, interactionId: s.call.interactionId, mode: m, ...meta }))
        .toEqual({ status: "refused", reason: "mode_unproven" });
    expect(await db.select().from(supervisions)).toEqual([]);
    expect(await db.select().from(monitorSessions)).toEqual([]);
  });
  // Twilio's declarations, and one mode proven alone, are `lib/engine/supervise.test.ts`'s (no database).
});

// ------------------------------------------------------------------ the modes

describe("5e: listen, whisper, barge — each proven by a participant read-back", () => {
  it("Listen: the lead's leg joins MUTED (the document), is admitted as a supervisor, and the strip says live; the start is logged", async () => {
    const s = await listening();
    expect(s.v.doc).toContain('muted="true"');
    expect(s.v.doc).toContain('startConferenceOnEnter="false"');
    expect(s.v.doc).toContain('endConferenceOnExit="false"');
    expect(s.v.doc).toContain(`>${s.call.mediaSessionId}</Conference>`);
    const [leg] = await db.select().from(legs).where(eq(legs.id, s.v.legId));
    expect(leg).toMatchObject({ role: "supervisor", agentSessionId: null });
    expect((await db.select().from(admissions).where(eq(admissions.legId, s.v.legId)))[0]).toMatchObject({ role: "supervisor", state: "admitted" });
    expect(await sup()).toMatchObject({ mode: "listen", appliedMode: "listen", legId: s.v.legId, joinedAt: expect.any(Date), targetUserId: s.a.userId, endedAt: null });
    expect(await readLeadSupervision(s.sam.userId)).toMatchObject({ state: "live", mode: "listen", appliedMode: "listen", agentNames: ["Ann"],
      modes: { listen: "yes", whisper: "yes", barge: "yes" }, agentToldOnListen: true });
    expect(modesSentTo(LEAD_CALL)).toEqual([]);
    expect(await logged(s.sam.userId)).toEqual([expect.objectContaining({ action: "supervision.start", detail: expect.objectContaining({ mode: "listen" }) })]);
    // The lead's leg is no agent: the caller is not offered, nobody else is blocked, and the agent still owns the call.
    expect(await listOffers("tnt_tx")).toEqual([]);
  });

  it("Whisper: Muted=false, Coaching=true, CallSidToCoach=Ann — applied only once read back; Barge: unmuted, not coaching; back to Listen: muted", async () => {
    const s = await listening();
    expect(await mode(s.sam, s.v, "whisper")).toEqual({ status: "ok", mode: "whisper" });
    expect(await readLeadSupervision(s.sam.userId)).toMatchObject({ mode: "whisper", appliedMode: "listen", coaching: "Ann" });
    await settle();
    expect(modesSentTo(LEAD_CALL)).toEqual([{ Muted: "false", Coaching: "true", CallSidToCoach: A_CALL }]);
    expect(world.participants.get(LEAD_CALL)).toMatchObject({ muted: false, coaching: true, coachingCallSid: A_CALL });
    expect(await sup()).toMatchObject({ mode: "whisper", appliedMode: "whisper" });
    expect(await mode(s.sam, s.v, "barge")).toEqual({ status: "ok", mode: "barge" });
    await settle();
    expect(modesSentTo(LEAD_CALL).at(-1)).toEqual({ Muted: "false", Coaching: "false" });
    expect(await sup()).toMatchObject({ mode: "barge", appliedMode: "barge", coachLegId: null });
    expect(await mode(s.sam, s.v, "listen")).toEqual({ status: "ok", mode: "listen" });
    const [back] = (await byKind("member.set")).slice(-1);
    expect(back).toMatchObject({ priority: "preemptive" });
    await settle();
    expect(modesSentTo(LEAD_CALL).at(-1)).toEqual({ Muted: "true", Coaching: "false" });
    expect(await sup()).toMatchObject({ mode: "listen", appliedMode: "listen" });
    expect((await logged(s.sam.userId)).map(r => r.action)).toEqual(["supervision.start", "supervision.mode", "supervision.mode", "supervision.mode"]);
    expect(await events("supervision.mode_applied")).toHaveLength(3);
  });

  it("a read that disagrees proves nothing: the mode stays unapplied (uncertain) until RN-8's read finds it", async () => {
    const s = await listening();
    world.onEffect = effect => { if (effect.kind === "member-set") world.mode["member-set"] = "stall"; };
    await mode(s.sam, s.v, "whisper");
    // Telnyx took nothing: the participant still reads muted.
    world.mode["member-set"] = "unapplied-5xx";
    world.onEffect = null;
    await settle();
    expect(await sup()).toMatchObject({ mode: "whisper", appliedMode: "listen" });
    expect((await byKind("member.set")).at(-1)).toMatchObject({ state: "uncertain" });
    expect((await readLeadSupervision(s.sam.userId))!.appliedMode).toBe("listen");
    // Telnyx applied it after all (a late apply): RN-8's participant read finds it and applies the mode.
    world.participants.get(LEAD_CALL)!.muted = false; world.participants.get(LEAD_CALL)!.coaching = true; world.participants.get(LEAD_CALL)!.coachingCallSid = A_CALL;
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'`;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect((await byKind("member.set")).at(-1)).toMatchObject({ state: "accepted" });
    expect(await sup()).toMatchObject({ appliedMode: "whisper" });
  });

  it("a start in Whisper joins muted and is set to whisper the moment the join is confirmed (no second request from the page)", async () => {
    const s = await onCall();
    const sam = await lead();
    const v = await supervise(sam, s, "whisper");
    expect(v.doc).toContain('muted="true"');
    // Review M2: the join's own listen is not claimed from the document — nothing is proven until a read.
    expect(await sup()).toMatchObject({ mode: "whisper", appliedMode: null, coachLegId: s.leg });
    await settle();
    expect(modesSentTo(LEAD_CALL)).toEqual([{ Muted: "false", Coaching: "true", CallSidToCoach: A_CALL }]);
    expect(await sup()).toMatchObject({ appliedMode: "whisper" });
  });

  it("Stop listening: the row ends `stopped`, her leg is ended, her monitor session too; a second Stop is harmless", async () => {
    const s = await listening();
    expect(await endSupervision(worker.engine, { leadUserId: s.sam.userId, supervisionId: s.v.supervisionId, ...meta })).toEqual({ status: "ended" });
    await settle();
    expect(terminated()).toEqual([LEAD_CALL]);
    expect(await sup()).toMatchObject({ endReason: "stopped", endedAt: expect.any(Date) });
    expect((await db.select().from(monitorSessions))[0]).toMatchObject({ state: "ended" });
    expect(await endSupervision(worker.engine, { leadUserId: s.sam.userId, supervisionId: s.v.supervisionId, ...meta })).toEqual({ status: "ended" });
    expect((await logged(s.sam.userId)).map(r => [r.action, r.detail.reason ?? null, r.detail.by ?? null]))
      .toEqual([["supervision.start", null, null], ["supervision.end", "stopped", "lead"]]);
    expect(await readLeadSupervision(s.sam.userId)).toMatchObject({ state: "ended", ended: { reason: "stopped" } });
    // Another lead cannot stop or switch it.
    const liz = await lead("liz@example.com", "Liz");
    expect(await endSupervision(worker.engine, { leadUserId: liz.userId, supervisionId: s.v.supervisionId, ...meta })).toEqual({ status: "refused", reason: "not_found" });
  });

  it("the lead hangs up (her leg leaves the room): ended `lead-left`, nothing to end; the call goes on with Ann", async () => {
    const s = await listening();
    await drops(LEAD_CALL, s.v.legId, s.call);
    expect(await sup()).toMatchObject({ endReason: "lead-left" });
    await settle();
    expect(terminated()).toEqual([]);
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "live" });
    expect((await db.select().from(admissions).where(eq(admissions.legId, s.leg)))[0]).toMatchObject({ state: "admitted" });
  });

  it("the caller hangs up: ended `call-ended` with the room (no termination of her leg — CL-1 ends it)", async () => {
    const s = await listening();
    world.participants.get(TX.call)!.status = "completed";
    await conference("participant-leave", { FriendlyName: s.call.mediaSessionId, ParticipantLabel: s.call.legId });
    await conference("conference-end", { FriendlyName: s.call.mediaSessionId });
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed" });
    expect(await sup()).toMatchObject({ endReason: "call-ended" });
    await settle();
    expect(terminated()).not.toContain(LEAD_CALL);
  });

  it("a lead who never joins: ended `join_failed` by the sweep; her token spent (a late join lands nowhere)", async () => {
    const s = await onCall();
    const sam = await lead();
    const r = await superviseService(worker.engine, credentials).start({ leadUserId: sam.userId, interactionId: s.call.interactionId, mode: "listen", ...meta });
    if (r.status !== "started") throw new Error(r.reason);
    await sql`UPDATE supervisions SET started_at = started_at - interval '41 seconds'`;
    await sweepSupervisions(worker.engine);
    expect(await sup()).toMatchObject({ endReason: "join_failed" });
    world.addCall(LEAD_CALL, { connection: TX_AGENT.connection, to: "cape-agent-join", from: r.credential.identity });
    const late = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(r.credential.identity, r.joinToken,
      { CallSid: LEAD_CALL, CallSidLegacy: LEAD_CALL })));
    expect(late.status).toBe(409);
    expect(await late.text()).toBe("token_spent");
  });
});

// ------------------------------------------------------------------ the limits

describe("5e: who may, and how many (`03` §2.6, TX-10)", () => {
  it("lead_busy: a lead who is Available in the console is refused", async () => {
    const s = await onCall();
    const sam = await lead();
    await claimSession(worker.engine, sam.userId, null);
    expect(await startSupervision(worker.engine, { leadUserId: sam.userId, interactionId: s.call.interactionId, mode: "listen", ...meta }))
      .toEqual({ status: "refused", reason: "lead_busy" });
  });

  it("an agent who is no lead is refused", async () => {
    const s = await onCall();
    const bea = await agent("bea@example.com");
    expect(await startSupervision(worker.engine, { leadUserId: bea.userId, interactionId: s.call.interactionId, mode: "listen", ...meta }))
      .toEqual({ status: "refused", reason: "not_lead" });
  });

  it("one whisperer or barger per call; listeners are unlimited", async () => {
    const s = await whispering();
    const liz = await lead("liz@example.com", "Liz");
    expect(await startSupervision(worker.engine, { leadUserId: liz.userId, interactionId: s.call.interactionId, mode: "barge", ...meta }))
      .toEqual({ status: "refused", reason: "mode_taken" });
    const v2 = await supervise(liz, s, "listen", LEAD2_CALL);
    expect(await mode(liz, v2, "whisper")).toEqual({ status: "refused", reason: "mode_taken" });
    expect(await readLeadSupervision(liz.userId)).toMatchObject({ modes: { listen: "yes", whisper: "mode_taken", barge: "mode_taken" } });
    // Sam steps back to listen: Liz may whisper once Sam's listen is PROVEN (review M8: the rule counts the applied mode).
    await mode(s.sam, s.v, "listen");
    expect(await mode(liz, v2, "whisper")).toEqual({ status: "refused", reason: "mode_taken" });
    expect(await startSupervision(worker.engine, { leadUserId: (await lead("kim@example.com", "Kim")).userId, interactionId: s.call.interactionId,
      mode: "whisper", ...meta })).toEqual({ status: "refused", reason: "mode_taken" });
    await settle();
    expect(await mode(liz, v2, "whisper")).toEqual({ status: "ok", mode: "whisper" });
  });

  it("barge is refused with three parties on (a three-way); a barger is a party, so a three-way drops her to listen", async () => {
    const s = await onCall();
    const sam = await lead();
    const v = await supervise(sam, s);
    expect(await mode(sam, v, "barge")).toEqual({ status: "ok", mode: "barge" });
    await settle();
    const b = await agent("bea@example.com", "Bea");
    const r = await consultCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "agent", userId: b.userId }, note: null });
    if (r.status !== "accepted") throw new Error(r.reason);
    await settle();
    await noteConsultAlerting(b.userId, [s.call.interactionId]);
    await joins(b, s.call, B_CALL);
    expect(await conferenceConsult(worker.engine, { ...s.a, consultId: r.consultId })).toEqual({ status: "ok" });
    expect(await sup()).toMatchObject({ mode: "listen", droppedReason: "party_cap" });
    expect(await events("supervision.mode_changed")).toEqual(expect.arrayContaining([expect.objectContaining({ from: "barge", to: "listen", by: "system", reason: "party_cap" })]));
    await settle();
    expect(modesSentTo(LEAD_CALL).at(-1)).toEqual({ Muted: "true", Coaching: "false" });
    expect(await mode(sam, v, "barge")).toEqual({ status: "refused", reason: "party_cap" });
    expect(await readLeadSupervision(sam.userId)).toMatchObject({ modes: { barge: "party_cap" },
      dropped: { from: "barge", to: "listen", reason: "party_cap" }, agentNames: ["Ann", "Bea"] });
  });
});

// ------------------------------------------------------------------ the scope recheck (plan 04 §5 risk 3)

describe("5e red: the scope recheck runs in the same decision as every transfer, consult step, hold cap, pause and deactivation", () => {
  /** M4's per-client scope does not exist yet (tenant-wide today): the test injects one that no longer lets Sam see this client. */
  const denyAfterStart = () => overrideLeadScopeForTest(() => false);

  it("RED: a blind transfer of a call to a client the lead can't see ends the supervision (scope_recheck) and her leg, in the transfer's decision", async () => {
    const s = await whispering();
    denyAfterStart();
    // Nothing rechecks until a decision does: the supervision stands.
    await sweepSupervisions(worker.engine);
    expect(await sup()).toMatchObject({ endedAt: null });
    const b = await agent("bea@example.com", "Bea");
    expect(await transferCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "agent", userId: b.userId }, note: null }))
      .toMatchObject({ status: "accepted" });
    expect(await sup()).toMatchObject({ endReason: "scope_recheck", endDetail: "client_scope at transfer.initiated" });
    const ended = (await events("supervision.ended"))[0];
    const initiated = (await db.select().from(callEvents).where(eq(callEvents.type, "transfer.initiated")))[0];
    expect(ended).toMatchObject({ reason: "scope_recheck", terminateCommandId: expect.any(String) });
    expect((await db.select().from(callEvents).where(eq(callEvents.type, "supervision.ended")))[0].decisionSeq).toBe(initiated.decisionSeq);
    await settle();
    expect(terminated()).toEqual(expect.arrayContaining([A_CALL, LEAD_CALL]));
    expect((await logged(s.sam.userId)).at(-1)).toEqual({ action: "supervision.end", detail: expect.objectContaining({ reason: "scope_recheck", by: "system" }) });
  });

  it("with the scope standing, a blind transfer drops a whisper to listen (Ann left) — the lead stays and follows the caller to Bea", async () => {
    const s = await whispering();
    const b = await agent("bea@example.com", "Bea");
    await transferCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "agent", userId: b.userId }, note: null });
    expect(await sup()).toMatchObject({ mode: "listen", coachLegId: null, droppedReason: "coached_agent_left", endedAt: null });
    expect(await events("supervision.mode_changed")).toEqual(expect.arrayContaining([expect.objectContaining({ from: "whisper", to: "listen", by: "system",
      reason: "coached_agent_left", trigger: "transfer.initiated" })]));
    await settle();
    expect(modesSentTo(LEAD_CALL).at(-1)).toEqual({ Muted: "true", Coaching: "false" });
    expect(terminated()).toEqual([A_CALL]);
    await joins(b, s.call, B_CALL);
    await settle();
    expect(await sup()).toMatchObject({ endedAt: null, mode: "listen", appliedMode: "listen" });
    expect(await readLeadSupervision(s.sam.userId)).toMatchObject({ state: "live", agentNames: ["Bea"], dropped: { reason: "coached_agent_left" } });
    // Bea is not coached: her notice is "listening", never "coaching you".
    expect(await readSupervisionNotice(b.agentSessionId)).toEqual({ mode: "listen", byName: "Sam", coachingMe: false });
  });

  it("an external-anchored transfer ends monitoring (`external_transfer`) and the lead's leg, whatever the scope", async () => {
    const s = await listening();
    await db.insert(transferDestinations).values({ id: "xtd_billingpartnerxx", tenantId: "tnt_tx", clientId: "cli_tx", label: "Billing partner", e164: DEST, maxMinutes: 30 });
    expect(await transferCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "external", destinationId: "xtd_billingpartnerxx" }, note: null }))
      .toMatchObject({ status: "accepted" });
    expect(await sup()).toMatchObject({ endReason: "external_transfer" });
    await settle();
    expect(terminated()).toEqual(expect.arrayContaining([LEAD_CALL]));
  });

  it("each consult step re-runs it: a denied scope ends the supervision at `consult.initiated`; with it standing, a hand-over drops the whisper", async () => {
    {
      const s = await whispering();
      const b = await agent("bea@example.com", "Bea");
      denyAfterStart();
      await consultCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "agent", userId: b.userId }, note: null });
      expect(await sup()).toMatchObject({ endReason: "scope_recheck", endDetail: "client_scope at consult.initiated" });
    }
  });

  it("…a warm hand-over drops a whisper to Ann to listen; the supervision goes on with Bea", async () => {
    const s = await whispering();
    const b = await agent("bea@example.com", "Bea");
    const r = await consultCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "agent", userId: b.userId }, note: null });
    if (r.status !== "accepted") throw new Error(r.reason);
    await settle();
    await noteConsultAlerting(b.userId, [s.call.interactionId]);
    await joins(b, s.call, B_CALL);
    expect(await sup()).toMatchObject({ mode: "whisper", endedAt: null });
    expect(await completeConsult(worker.engine, { ...s.a, consultId: r.consultId })).toEqual({ status: "ok" });
    expect(await sup()).toMatchObject({ mode: "listen", droppedReason: "coached_agent_left", endedAt: null });
  });

  it("the hold cap takes the call from Ann: a whisper to her drops to listen; a denied scope ends it", async () => {
    const s = await whispering();
    expect(await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: true })).toEqual({ status: "ok", held: true });
    await settle();
    const [span] = await sql<{ id: string }[]>`SELECT id FROM hold_spans`;
    await sql`UPDATE hold_spans SET requested_at = requested_at - interval '3601 seconds'`;
    await decide(worker.engine, d => capHold(d, span.id));
    expect(await sup()).toMatchObject({ mode: "listen", droppedReason: "coached_agent_left", endedAt: null });
    expect(await events("supervision.mode_changed")).toEqual(expect.arrayContaining([expect.objectContaining({ trigger: "hold.capped" })]));
  });

  it("the lead switched off (CV-3: immediate): her supervision ends in the deactivation's decision and her leg is ended", async () => {
    const s = await listening();
    await sql`UPDATE users SET deactivated_at = clock_timestamp() WHERE id = ${s.sam.userId}`;
    await endDeactivatedSessions(worker.engine, { userId: s.sam.userId, byUserId: s.a.userId });
    expect(await sup()).toMatchObject({ endReason: "scope_recheck", endDetail: "deactivated" });
    await settle();
    expect(terminated()).toEqual([LEAD_CALL]);
  });

  it("…and if the manager's RPC is lost, the sweep ends it; a lead demoted to agent is ended the same way", async () => {
    const s = await listening();
    await sql`UPDATE users SET team_lead = false WHERE id = ${s.sam.userId}`;
    await sweepSupervisions(worker.engine);
    expect(await sup()).toMatchObject({ endReason: "scope_recheck", endDetail: "not_lead at sweep" });
  });

  it("Ann's line drops (a lost agent): a whisper to her drops to listen at once; the lead stays on the caller's re-attach rails", async () => {
    const s = await whispering();
    await drops(A_CALL, s.leg, s.call);
    expect(await sup()).toMatchObject({ mode: "listen", droppedReason: "coached_agent_left", endedAt: null });
    expect(await events("supervision.mode_changed")).toEqual(expect.arrayContaining([expect.objectContaining({ trigger: "agent.left" })]));
    await settle();
    expect(modesSentTo(LEAD_CALL).at(-1)).toEqual({ Muted: "true", Coaching: "false" });
  });

  it("a mode change re-checks too: with the scope denied, Whisper ends the supervision instead (`scope`)", async () => {
    const s = await listening();
    denyAfterStart();
    expect(await mode(s.sam, s.v, "whisper")).toEqual({ status: "refused", reason: "scope" });
    expect(await sup()).toMatchObject({ endReason: "scope_recheck" });
  });
});

// ------------------------------------------------------------------ the sensitive-details pause (stage 5d)

describe("5e: a sensitive-details recording pause ends monitoring (the pause stops the recording, not the live audio)", () => {
  it("Pause recording ends every supervision on the call in its own decision, and ends the lead's leg; no start while paused", async () => {
    const s = await whispering();
    const r = await pauseRecording(worker.engine, { ...s.a, interactionId: s.call.interactionId });
    expect(r).toMatchObject({ status: "accepted" });
    expect(await sup()).toMatchObject({ endReason: "sensitive_pause" });
    // Review I1: a whispering lead is muted first, then her leg is ended.
    await settle();
    expect(modesSentTo(LEAD_CALL).at(-1)).toEqual({ Muted: "true", Coaching: "false" });
    await settle();
    expect(terminated()).toEqual([LEAD_CALL]);
    const liz = await lead("liz@example.com", "Liz");
    expect(await startSupervision(worker.engine, { leadUserId: liz.userId, interactionId: s.call.interactionId, mode: "listen", ...meta }))
      .toEqual({ status: "refused", reason: "recording_paused" });
    expect(await readLeadSupervision(s.sam.userId)).toMatchObject({ state: "ended", ended: { reason: "sensitive_pause" } });
  });
});

describe("5e: an automatic re-pause (stage 5d, `recording_pause_undone`) is a pause like a person's — it ends monitoring too", () => {
  it("no lead can start while the undone pause is open; and a supervision open against it (a race, forced here) is ended by the re-pause", async () => {
    onTestFinished(readProofTelnyx()); // telnyx-recheck ruling: "undone" exists only on a line whose reads show a pause
    const s = await listening();
    expect(await pauseRecording(worker.engine, { ...s.a, interactionId: s.call.interactionId })).toMatchObject({ status: "accepted" });
    await settle();
    expect(await sup()).toMatchObject({ endReason: "sensitive_pause" });
    // Force the race: the supervision open again while the pause stands (nothing in the engine can do this).
    await sql`UPDATE supervisions SET ended_at = NULL, end_reason = NULL, end_detail = NULL`;
    await sql`UPDATE monitor_sessions SET state = 'active', ended_at = NULL`;
    // Telnyx reads the recording running again: the pause is undone and the engine pauses again on its own.
    const rec = [...world.recordings.values()].find(r => r.source === "StartCallRecordingAPI")!;
    rec.status = "in-progress";
    await sql`UPDATE recording_pauses SET last_read_at = clock_timestamp() - interval '10 seconds'`;
    await readRecordingPauses(worker.engine, worker.executor, reads());
    expect((await events("alert.raised")).filter(p => p.kind === "recording_pause_undone")).toEqual([expect.objectContaining({ autoRepause: 1 })]);
    expect(await sup()).toMatchObject({ endReason: "sensitive_pause", endDetail: expect.stringContaining("auto re-pause") });
    const liz = await lead("liz@example.com", "Liz");
    expect(await startSupervision(worker.engine, { leadUserId: liz.userId, interactionId: s.call.interactionId, mode: "listen", ...meta }))
      .toEqual({ status: "refused", reason: "recording_paused" });
  });
});

// ------------------------------------------------------------------ the agent is told (D3)

describe("5e: the agent is told (D3) — always for whisper and barge; for listen unless the client allows silent listening", () => {
  it("listen (the default policy): \"Sam is listening\"; the first delivery stamps agent_notified_at and the sweep logs it once", async () => {
    const s = await listening();
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "listen", byName: "Sam", coachingMe: false });
    const first = (await sup()).agentNotifiedAt;
    expect(first).toEqual(expect.any(Date));
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "listen", byName: "Sam", coachingMe: false });
    expect((await sup()).agentNotifiedAt).toEqual(first);
    await sweepSupervisions(worker.engine); await sweepSupervisions(worker.engine);
    expect(await events("supervision.agent_notified")).toEqual([expect.objectContaining({ mode: "listen" })]);
    await mode(s.sam, s.v, "whisper");
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "whisper", byName: "Sam", coachingMe: true });
    expect(await sup()).toMatchObject({ agentNotifiedMode: "whisper" });
    await mode(s.sam, s.v, "barge");
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "barge", byName: "Sam", coachingMe: false });
    await sweepSupervisions(worker.engine);
    expect((await events("supervision.agent_notified")).map(p => p.mode)).toEqual(["listen", "whisper", "barge"]);
  });

  it("a step back to listen not yet proven still tells Ann she is being coached (the more audible of asked and proven)", async () => {
    const s = await whispering();
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "whisper", byName: "Sam", coachingMe: true });
    await mode(s.sam, s.v, "listen");
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "whisper", byName: "Sam", coachingMe: true });
    await settle();
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "listen", byName: "Sam", coachingMe: false });
  });

  it("silent-listen-allowed (confirmed in writing by a manager): listen is not shown; whisper and barge still are", async () => {
    const s = await onCall();
    const admin = "usr_adminxxxxxxxxxxx";
    await db.insert(users).values({ id: admin, email: "ada@example.com", name: "Ada", role: "admin" });
    await sql`UPDATE clients SET monitoring_notice = 'silent-listen-allowed', monitoring_disclosure_confirmed_by = ${admin},
      monitoring_disclosure_confirmed_at = clock_timestamp(), monitoring_disclosure_text = 'Agents signed the monitoring notice on 1 Oct 2026.' WHERE id = 'cli_tx'`;
    const sam = await lead();
    const v = await supervise(sam, s);
    expect(await readSupervisionNotice(s.a.agentSessionId)).toBeNull();
    expect((await sup()).agentNotifiedAt).toBeNull();
    expect(await readLeadSupervision(sam.userId)).toMatchObject({ agentToldOnListen: false });
    await mode(sam, v, "whisper");
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "whisper", byName: "Sam", coachingMe: true });
  });

  it("the database refuses silent listening without the written confirmation", async () => {
    await expect(sql`UPDATE clients SET monitoring_notice = 'silent-listen-allowed' WHERE id = 'cli_tx'`).rejects.toThrow(/clients_silent_listen_confirmed/);
  });
});

// ------------------------------------------------------------------ the recording (SV-3)

describe("5e: whether a whisper is in the recording is said only from evidence (review M3)", () => {
  it("telnyx-b-customer-leg says captures_whisper = unknown until the hear-matrix proves it, and a call that had a whisper says unknown, not \"not in the recording\"", async () => {
    expect((await db.select().from(recordingProfiles).where(eq(recordingProfiles.id, "telnyx-b-customer-leg")))[0]).toMatchObject({ capturesWhisper: "unknown" });
    const s = await whispering();
    const detail = await callDetail({ id: s.sam.userId, role: "member", teamLead: true }, s.call.interactionId);
    expect(detail).toMatchObject({ coachingInRecording: "unknown", supervisions: [expect.objectContaining({ leadName: "Sam",
      modes: [expect.objectContaining({ mode: "listen" }), expect.objectContaining({ mode: "whisper" })] })] });
    expect(detail!.timeline.filter(t => t.type.startsWith("supervision.")).map(t => [t.type, t.who])).toEqual([
      ["supervision.started", "Sam"], ["supervision.mode_changed", "Sam"]]);
    // The lead's own leg never shows as a member on the call's timeline.
    expect(detail!.timeline.filter(t => t.legId === s.v.legId && t.type.startsWith("member."))).toEqual([]);
  });

  it("a call with listening only is not flagged", async () => {
    const s = await listening();
    const detail = await callDetail({ id: s.sam.userId, role: "member", teamLead: true }, s.call.interactionId);
    expect(detail).toMatchObject({ coachingInRecording: null });
  });
});

// ------------------------------------------------------------------ the fence

describe("5e: the fence — a mode change goes only for its open supervision, its own mode, and an agent still there", () => {
  it("a whisper still pending when the supervision ends is cancelled, never sent; the leg is ended instead", async () => {
    const s = await listening();
    await mode(s.sam, s.v, "whisper");
    await endSupervision(worker.engine, { leadUserId: s.sam.userId, supervisionId: s.v.supervisionId, ...meta });
    await settle();
    expect(modesSentTo(LEAD_CALL)).toEqual([]);
    expect((await byKind("member.set"))[0]).toMatchObject({ state: "cancelled" });
    expect(terminated()).toEqual([LEAD_CALL]);
  });

  it("a whisper whose agent's admission went (behind the engine's back) is refused at the fence: nothing sent", async () => {
    const s = await listening();
    await mode(s.sam, s.v, "whisper");
    await sql`UPDATE admissions SET state = 'refused' WHERE leg_id = ${s.leg}`;
    await dispatchMemberSets(worker.engine, worker.gate, mutationsOf(api()).setMember, reads());
    expect(modesSentTo(LEAD_CALL)).toEqual([]);
    expect((await byKind("member.set"))[0]).toMatchObject({ state: "pending" });
  });

  it("a superseded mode never goes: Whisper then Barge before the executor runs sends only Barge", async () => {
    const s = await listening();
    await mode(s.sam, s.v, "whisper");
    await mode(s.sam, s.v, "barge");
    await settle();
    expect(modesSentTo(LEAD_CALL)).toEqual([{ Muted: "false", Coaching: "false" }]);
    expect((await byKind("member.set")).map(c => c.state)).toEqual(["cancelled", "accepted"]);
  });
});

// ------------------------------------------------------------------ crash cells (`member.set`, as 5c's and slice 7's)

type Point = "before-send" | "at-provider";
type Match = (method: string, path: string, form?: Record<string, string>) => boolean;
function dyingApi(real: TelnyxApi, at: Match, point: Point) {
  let dead = false;
  const died = Promise.withResolvers<void>();
  const forever = () => new Promise<never>(() => {});
  function wrap<A extends unknown[], R>(method: string, fn: (path: string, ...rest: A) => Promise<R>) {
    return async (path: string, ...rest: A): Promise<R> => {
      if (dead) return forever();
      const form = method === "POST" && rest[0] && typeof rest[0] === "object" ? rest[0] as Record<string, string> : undefined;
      if (!at(method, decodeURIComponent(path.split("?")[0]), form)) return fn(path, ...rest);
      dead = true;
      if (point === "before-send") died.resolve();
      else {
        const before = world.effects.length + world.reads.length;
        void fn(path, ...rest).catch(() => {});
        for (let i = 0; i < 500 && world.effects.length + world.reads.length === before; i++) await sleep(5);
        died.resolve();
      }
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
const CELLS: Record<string, { arrange(): Promise<Awaited<ReturnType<typeof listening>>>; want: "whisper" | "listen" }> = {
  /** After Whisper is decided, before (or while) its participant update goes. */
  whisper: { want: "whisper", async arrange() { const s = await listening(); await mode(s.sam, s.v, "whisper"); return s; } },
  /** Back to listen from a proven whisper (the preemptive, safe-direction update). */
  "back-to-listen": { want: "listen", async arrange() { const s = await whispering(); await mode(s.sam, s.v, "listen"); return s; } },
};
// No "after-response" point: a client that swallows the provider's answer and never returns is, to the dispatcher, the same
// as "at-provider, applied-stall" (an applied request it never hears back from), so that cell is the one run.
const POINTS: Array<{ point: Point; mode: EffectMode; applied: boolean }> = [
  { point: "before-send", mode: "apply", applied: false },
  { point: "at-provider", mode: "stall", applied: false },
  { point: "at-provider", mode: "applied-stall", applied: true },
];
const RUNS = Object.keys(CELLS).flatMap(name => POINTS.map(p => ({ name, ...p })));

describe.sequential("5e crash cells — the executor dies mid-dispatch of a mode change", () => {
  it.each(RUNS)("$name: dies $point (provider: $mode)", async ({ name, point, mode: providerMode, applied }) => {
    const c = CELLS[name];
    const s = await c.arrange();
    const pending = (await byKind("member.set")).filter(x => x.state === "pending").at(-1)!;
    expect(pending).toBeTruthy();
    const before = modesSentTo(LEAD_CALL).length;
    world.mode["member-set"] = providerMode;
    const dying = dyingApi(api(), (method, p, form) => method === "POST" && p === PARTICIPANT(LEAD_CALL) && !!form && !("Hold" in form), point);
    void dispatchMemberSets(worker.engine, worker.gate, mutationsOf(dying.api).setMember, readsOf(dying.api));
    await dying.died;
    const sentAtCrash = modesSentTo(LEAD_CALL).length - before;
    expect(sentAtCrash).toBe(point === "before-send" ? 0 : 1);
    world.drainCallbacks();
    const successor = await takeover();
    expect((await db.select().from(executorInventories).where(eq(executorInventories.outcome, "completed")))[0]).toBeTruthy();
    world.mode = {};
    await dispatchMemberSets(worker.engine, successor.gate, mutationsOf(api()).setMember, reads());
    await lastStep(successor.next);
    // Nothing sent twice; applied means accepted and the mode applied; unapplied means unresolved with an open record.
    expect(modesSentTo(LEAD_CALL).length - before).toBe(sentAtCrash);
    const [final] = await db.select().from(commands).where(eq(commands.id, pending.id));
    const subs = await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, pending.id));
    expect(subs).toHaveLength(1);
    expect(subs[0].knowledgeState).not.toBe("never-executed");
    if (applied) {
      expect(final.state).toBe("accepted");
      expect(await sup()).toMatchObject({ mode: c.want, appliedMode: c.want, endedAt: null });
    } else {
      // Never applied: unresolved with its record open, and the lead's strip keeps saying "Switching…" (asked ≠ applied).
      expect(final.state).toBe("unresolved");
      expect((await db.select().from(unresolvedExecutions).where(eq(unresolvedExecutions.commandId, pending.id)))[0].disposition).toBe("open");
      expect((await sup()).appliedMode).not.toBe(c.want);
    }
    void s;
  });
});

// ------------------------------------------------------------------ the routes

describe("5e: the routes — the lead's start, strip, keys and Stop; the agent's status; the board; Admin's monitoring", () => {
  const base = e.BASE_URL;
  const post = (p: string, body: unknown, origin = base) => new Request(`${base}${p}`, { method: "POST",
    headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
  const put = (p: string, body: unknown) => new Request(`${base}${p}`, { method: "PUT", headers: { origin: base, "content-type": "application/json" },
    body: JSON.stringify(body) });
  const signIn = async (who: { userId: string }) => { auth.token = (await createSession(db, who.userId, {})).token; };
  const params = <K extends string>(k: K, v: string) => ({ params: Promise.resolve({ [k]: v } as Record<K, string>) });

  it("POST /api/lead/supervise → 200 with the join token and a monitor credential; the strip, mode and end routes; an agent is refused", async () => {
    const s = await onCall();
    const sam = await lead();
    await signIn(sam);
    const started = await superviseRoute.POST(post("/api/lead/supervise", { interactionId: s.call.interactionId, mode: "listen" }));
    expect(started.status).toBe(200);
    const body = await started.json() as { supervisionId: string; joinToken: string; credential: { driver: string; identity: string; token: string } };
    expect(body).toMatchObject({ supervisionId: expect.stringMatching(/^spv_/), monitorSessionId: expect.stringMatching(/^mon_/), generation: 1,
      joinToken: expect.any(String), credential: { driver: "telnyx", token: expect.any(String), identity: expect.any(String), ttlSeconds: 3600 } });
    expect(await (await superviseRoute.POST(post("/api/lead/supervise", { interactionId: s.call.interactionId, mode: "listen" }))).json())
      .toEqual({ code: "already_monitoring" });
    const strip = await (await superviseRoute.GET(new Request(`${base}/api/lead/supervise`))).json();
    expect(strip).toMatchObject({ supervision: { id: body.supervisionId, state: "joining", mode: "listen", agentNames: ["Ann"] } });
    const switched = await superviseModeRoute.POST(post(`/api/lead/supervise/${body.supervisionId}/mode`, { mode: "whisper" }), params("id", body.supervisionId));
    expect(await switched.json()).toEqual({ status: "ok", mode: "whisper" });
    const ended = await superviseEndRoute.POST(post(`/api/lead/supervise/${body.supervisionId}/end`, {}), params("id", body.supervisionId));
    expect(await ended.json()).toEqual({ status: "ended" });
    expect((await superviseRoute.POST(post("/api/lead/supervise", { interactionId: "int_nosuchcallxxxxxx", mode: "listen" }))).status).toBe(404);
    expect((await superviseRoute.POST(post("/api/lead/supervise", { interactionId: s.call.interactionId, mode: "listen" }, "https://evil.example"))).status).toBe(403);
    await signIn(s.a);
    expect((await superviseRoute.POST(post("/api/lead/supervise", { interactionId: s.call.interactionId, mode: "listen" }))).status).toBe(403);
  });

  it("GET /api/agent/status carries `supervision`; GET /api/lead/agents carries the card's supervision and parties, the modes and lead_busy", async () => {
    const s = await listening();
    await signIn(s.a);
    const status = await (await statusRoute.GET(new Request(`${base}/api/agent/status?agentSessionId=${s.a.agentSessionId}&generation=${s.a.generation}`))).json();
    expect(status.supervision).toEqual({ mode: "listen", byName: "Sam", coachingMe: false });
    await signIn(s.sam);
    const board = await (await leadAgentsRoute.GET(new Request(`${base}/api/lead/agents`))).json() as { agents: Array<Record<string, unknown>>; supervise: unknown; leadBusy: boolean };
    expect(board.supervise).toEqual({ listen: "yes", whisper: "yes", barge: "yes" });
    expect(board.leadBusy).toBe(false);
    expect(board.agents.find(a => a.userId === s.a.userId)).toMatchObject({ state: "on-call", parties: 2,
      supervision: { id: s.v.supervisionId, byName: "Sam", mine: true, mode: "listen" } });
  });

  it("the board's and the strip's modes are the engine's: only its process applies the harness's seam, and the web (production) never does — 5d review I4's rule", async () => {
    const s = await listening();
    await signIn(s.sam);
    // From here this process plays the web, which runs as production: no seam. The engine (behind the RPC) has it.
    onTestFinished(unprovenTelnyx()); // telnyx-recheck: the line as it was before its evidence
    configureSupervision({ assumeProven: false });
    vi.mocked(superviseAvailability).mockResolvedValue({ listen: "yes", whisper: "yes", barge: "yes" });
    const board = await (await leadAgentsRoute.GET(new Request(`${base}/api/lead/agents`))).json() as { supervise: unknown };
    expect(board.supervise).toEqual({ listen: "yes", whisper: "yes", barge: "yes" });
    const strip = await (await superviseRoute.GET(new Request(`${base}/api/lead/supervise`))).json() as { supervision: { modes: unknown } };
    expect(strip.supervision.modes).toEqual({ listen: "yes", whisper: "yes", barge: "yes" });
    // No answer from the engine: the web's own reading, which is evidence only — never more than the engine would say.
    vi.mocked(superviseAvailability).mockResolvedValue(null);
    expect((await (await leadAgentsRoute.GET(new Request(`${base}/api/lead/agents`))).json() as { supervise: unknown }).supervise)
      .toEqual({ listen: "unproven", whisper: "unproven", barge: "unproven" });
    expect((await (await superviseRoute.GET(new Request(`${base}/api/lead/supervise`))).json() as { supervision: { modes: unknown } }).supervision.modes)
      .toEqual({ listen: "unproven", whisper: "unproven", barge: "unproven" });
  });

  it("Settings → Recording's Monitoring: GET lists each client; silent listening needs a written confirmation (logged); back to always", async () => {
    const admin = "usr_adminxxxxxxxxxxx";
    await db.insert(users).values({ id: admin, email: "ada@example.com", name: "Ada", role: "admin" });
    await signIn({ userId: admin });
    expect(await (await monitoringRoute.GET(new Request(`${base}/api/admin/monitoring`))).json())
      .toEqual({ clients: [{ id: "cli_tx", name: "Codefox", notice: "always", confirmedBy: null, confirmedAt: null, confirmation: null }] });
    expect((await monitoringClientRoute.PUT(put("/api/admin/monitoring/cli_tx", { notice: "silent-listen-allowed" }), params("clientId", "cli_tx"))).status).toBe(400);
    expect((await monitoringClientRoute.PUT(put("/api/admin/monitoring/cli_tx", { notice: "silent-listen-allowed", confirmation: "too short" }),
      params("clientId", "cli_tx"))).status).toBe(400);
    const statement = "Every Codefox agent signed the monitoring notice on 1 October 2026.";
    const saved = await monitoringClientRoute.PUT(put("/api/admin/monitoring/cli_tx", { notice: "silent-listen-allowed", confirmation: statement }), params("clientId", "cli_tx"));
    expect(await saved.json()).toMatchObject({ id: "cli_tx", notice: "silent-listen-allowed", confirmedBy: "Ada", confirmation: statement });
    expect((await db.select().from(accessLog).where(eq(accessLog.action, "admin.monitoring_notice.update")))[0])
      .toMatchObject({ userId: admin, subject: "client:cli_tx", detail: { before: "always", after: "silent-listen-allowed", confirmation: statement } });
    expect(await (await monitoringClientRoute.PUT(put("/api/admin/monitoring/cli_tx", { notice: "always" }), params("clientId", "cli_tx"))).json())
      .toMatchObject({ notice: "always" });
    expect((await monitoringClientRoute.PUT(put("/api/admin/monitoring/cli_nosuchxxxxxxxxxx", { notice: "always" }), params("clientId", "cli_nosuchxxxxxxxxxx"))).status).toBe(404);
    const lead2 = await lead();
    await signIn(lead2);
    expect((await monitoringRoute.GET(new Request(`${base}/api/admin/monitoring`))).status).toBe(403);
  });
});


// ------------------------------------------------------------------ the 5e review: proofs turned into the safe behaviour

const silentClient = async (by: string) => sql`UPDATE clients SET monitoring_notice = 'silent-listen-allowed', monitoring_disclosure_confirmed_by = ${by},
  monitoring_disclosure_confirmed_at = clock_timestamp(), monitoring_disclosure_text = 'Agents were told in writing on 1 Oct 2026 that leads may listen.' WHERE id = 'cli_tx'`;
const ageSubmissions = (seconds: number) => sql`UPDATE command_submissions SET pre_send_at = pre_send_at - ${seconds} * interval '1 second',
  dispatched_at = dispatched_at - ${seconds} * interval '1 second'`;

describe("5e review C1: a mode the provider applies late is never thrown away — the record says it, and the lead is muted", () => {
  it("a Barge Telnyx executes after the preemptive Listen was proven: the record, the strip and the banner say barge at once, a fail-safe mute goes out and is proven", async () => {
    const s = await listening();
    await silentClient(s.sam.userId);
    world.mode["member-set"] = "late-drop";          // Telnyx takes the Barge request and sits on it
    expect(await mode(s.sam, s.v, "barge")).toEqual({ status: "ok", mode: "barge" });
    await settle();
    world.mode = {};
    expect(await mode(s.sam, s.v, "listen")).toEqual({ status: "ok", mode: "listen" });
    await settle();                                   // the preemptive Listen goes past the uncertain Barge and is read back
    expect(await sup()).toMatchObject({ mode: "listen", appliedMode: "listen" });
    world.releaseLate();                              // Telnyx now executes the old Barge
    await sleep(50);
    await ageSubmissions(11);
    await reconcileUncertain(worker.engine, worker.executor, reads());
    // The truth, before anything else is sent: the lead is in front of the caller.
    expect(await sup()).toMatchObject({ appliedMode: "barge", mode: "listen", droppedReason: "mode_unproven", endedAt: null });
    expect(await readLeadSupervision(s.sam.userId)).toMatchObject({ appliedMode: "barge", dropped: { reason: "mode_unproven" } });
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "barge", byName: "Sam", coachingMe: false }); // even on a silent client
    expect(await events("supervision.mode_observed")).toEqual([expect.objectContaining({ from: null, to: "listen", source: "participant-read" }), // the join's listen (M2)
      expect.objectContaining({ from: "listen", to: "barge", source: "rn8-lookup" })]);
    await settle();                                   // the fail-safe mute, read back
    expect(world.participants.get(LEAD_CALL)).toMatchObject({ muted: true, coaching: false });
    expect(await sup()).toMatchObject({ mode: "listen", appliedMode: "listen", endedAt: null });
    expect(await readSupervisionNotice(s.a.agentSessionId)).toBeNull();
  }, 60_000);

  it("a mode change waits behind an earlier one still in flight (only the safe Listen may pass it)", async () => {
    const s = await listening();
    world.mode["member-set"] = "late-drop";
    await mode(s.sam, s.v, "barge");
    await settle();                                   // Barge sent, uncertain
    world.mode = {};
    await mode(s.sam, s.v, "whisper");
    await settle();
    expect(modesSentTo(LEAD_CALL)).toEqual([{ Muted: "false", Coaching: "false" }]); // the Whisper did not go past it
    expect((await byKind("member.set")).at(-1)).toMatchObject({ state: "pending" });
    world.releaseLate();
    await sleep(50);
    await ageSubmissions(11);
    await reconcileUncertain(worker.engine, worker.executor, reads());
    await settle();
    expect(modesSentTo(LEAD_CALL).at(-1)).toEqual({ Muted: "false", Coaching: "true", CallSidToCoach: A_CALL });
    expect(await sup()).toMatchObject({ mode: "whisper", appliedMode: "whisper" });
  }, 60_000);

  it("a Listen that can't be proven ends the supervision (`mode_unproven`) and terminates the lead's leg", async () => {
    const s = await whispering();
    world.mode["member-set"] = "unapplied-5xx";
    await mode(s.sam, s.v, "listen");
    await settle();
    expect(await sup()).toMatchObject({ mode: "listen", appliedMode: "whisper", endedAt: null });
    await sql`UPDATE supervisions SET mode_asked_at = mode_asked_at - interval '31 seconds', joined_at = joined_at - interval '31 seconds'`;
    await sweepSupervisions(worker.engine);
    expect(await sup()).toMatchObject({ endReason: "mode_unproven" });
    world.mode = {};
    await settle(); await settle();
    expect(terminated()).toContain(LEAD_CALL);
  }, 60_000);
});

describe("5e review I1: the end mutes first, the agent is told until the lead's leg is gone, and an uncertain terminate is sent again", () => {
  it("barging, then Stop while Telnyx refuses the terminate: muted first, the banner stays, and once Telnyx recovers the leg is ended", async () => {
    const s = await listening();
    expect(await mode(s.sam, s.v, "barge")).toEqual({ status: "ok", mode: "barge" });
    await settle();
    world.mode["terminate"] = "rejected";
    expect(await endSupervision(worker.engine, { leadUserId: s.sam.userId, supervisionId: s.v.supervisionId, ...meta })).toEqual({ status: "ended" });
    // The agent is still told: the lead's leg is still in the room, unmuted.
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "barge", byName: "Sam", coachingMe: false });
    expect((await byKind("member.set")).at(-1)).toMatchObject({ priority: "preemptive", desiredEffect: expect.objectContaining({ muted: true, coaching: false, ending: true }) });
    for (let i = 0; i < 3; i++) {
      await settle();
      await ageSubmissions(11);
      await reconcileUncertain(worker.engine, worker.executor, reads());
      await sweepSupervisions(worker.engine);
    }
    expect(world.participants.get(LEAD_CALL)).toMatchObject({ muted: true });
    expect(world.participants.get(LEAD_CALL)!.status).not.toBe("completed");
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "listen", byName: "Sam", coachingMe: false }); // honest: muted, still there
    world.mode = {};
    for (let i = 0; i < 3; i++) {
      await ageSubmissions(120);
      await sql`UPDATE commands SET deadline = deadline - interval '120 seconds', created_at = created_at - interval '120 seconds'
        WHERE desired_effect->>'kind' = 'leg.terminate-obsolete'`;
      await reconcileUncertain(worker.engine, worker.executor, reads());
      await sweepDeadlines(worker.engine);
      await sweepSupervisions(worker.engine);
      await settle();
    }
    expect(world.participants.get(LEAD_CALL)!.status).toBe("completed");
    expect((await db.select().from(legs).where(eq(legs.id, s.v.legId)))[0]).toMatchObject({ state: "ended" });
    expect(await readSupervisionNotice(s.a.agentSessionId)).toBeNull();
  }, 60_000);

  it("telnyx-recheck (real call int_VstDEVIrbwJ2Iufy): the lead's browser leg leaves with a participant-leave and NO call-status — the agent is told no more, and no terminate is re-sent", async () => {
    const s = await listening();
    expect(await mode(s.sam, s.v, "barge")).toEqual({ status: "ok", mode: "barge" });
    await settle();
    expect(await endSupervision(worker.engine, { leadUserId: s.sam.userId, supervisionId: s.v.supervisionId, ...meta })).toEqual({ status: "ended" });
    // Telnyx sends call-status only for calls on the TeXML app; a credential-connection (browser) leg's end never comes.
    const m = mutationsOf(api());
    for (let i = 0; i < 2; i++) {
      await dispatchMemberSets(worker.engine, worker.gate, m.setMember, reads());
      await dispatchCleanup(worker.engine, worker.gate, m.terminate);
      await deliver(world.drainCallbacks().filter(cb => !(cb.route === "call-status" && cb.fields.CallSid === LEAD_CALL)));
    }
    expect(terminated()).toContain(LEAD_CALL);
    expect(world.participants.get(LEAD_CALL)!.status).toBe("completed");
    expect((await db.select().from(legs).where(eq(legs.id, s.v.legId)))[0].state).not.toBe("ended"); // as on the real line
    expect(await readSupervisionNotice(s.a.agentSessionId)).toBeNull();
    await ageSubmissions(120);
    await sql`UPDATE commands SET deadline = deadline - interval '120 seconds', created_at = created_at - interval '120 seconds'
      WHERE desired_effect->>'kind' = 'leg.terminate-obsolete'`;
    await sweepSupervisions(worker.engine);
    expect(await events("supervision.terminate_resent")).toEqual([]);
  }, 60_000);

  it("telnyx-recheck: our terminate of the lead's browser leg is resolved by her participant-leave — effected, never an unresolved execution", async () => {
    const s = await listening();
    expect(await endSupervision(worker.engine, { leadUserId: s.sam.userId, supervisionId: s.v.supervisionId, ...meta })).toEqual({ status: "ended" });
    const m = mutationsOf(api());
    for (let i = 0; i < 2; i++) {
      await dispatchMemberSets(worker.engine, worker.gate, m.setMember, reads());
      await dispatchCleanup(worker.engine, worker.gate, m.terminate);
      await deliver(world.drainCallbacks().filter(cb => !(cb.route === "call-status" && cb.fields.CallSid === LEAD_CALL)));
    }
    const [terminate] = await byKind("leg.terminate-obsolete");
    expect(terminate.state).toBe("accepted");
    const [op] = await sql<{ state: string }[]>`SELECT state FROM operations WHERE id = ${terminate.operationId}`;
    expect(op.state).toBe("effected");
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE state IN ('planned', 'in_flight')`;
    await sweepDeadlines(worker.engine);
    expect((await events("execution.unresolved_opened")).filter(p => p.kind === "leg.terminate-obsolete")).toEqual([]);
  }, 60_000);

  it("telnyx-recheck: barging, then Stop — the ending mute whose read-back missed her (she had already left) is resolved by her participant-leave too", async () => {
    const s = await listening();
    expect(await mode(s.sam, s.v, "barge")).toEqual({ status: "ok", mode: "barge" });
    await settle();
    expect(await endSupervision(worker.engine, { leadUserId: s.sam.userId, supervisionId: s.v.supervisionId, ...meta })).toEqual({ status: "ended" });
    const m = mutationsOf(api());
    // As on the real line (int_h2FuyIPmDAoPo0yu): the mute's answer never comes back, then she leaves on the terminate.
    world.mode["member-set"] = "applied-drop";
    await dispatchMemberSets(worker.engine, worker.gate, m.setMember, reads());
    world.mode = {};
    for (let i = 0; i < 2; i++) {
      await dispatchCleanup(worker.engine, worker.gate, m.terminate);
      await deliver(world.drainCallbacks().filter(cb => !(cb.route === "call-status" && cb.fields.CallSid === LEAD_CALL)));
    }
    expect(world.participants.get(LEAD_CALL)!.status).toBe("completed");
    const mute = (await byKind("member.set")).at(-1)!;
    expect(mute.desiredEffect).toMatchObject({ ending: true, muted: true });
    expect(mute.state).toBe("accepted");
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE state IN ('planned', 'in_flight')`;
    await sweepDeadlines(worker.engine);
    expect(await events("execution.unresolved_opened")).toEqual([]);
  }, 60_000);

  it("a lead ended for losing access: the terminate goes first (never behind the mute)", async () => {
    const s = await whispering();
    await sql`UPDATE users SET deactivated_at = clock_timestamp() WHERE id = ${s.sam.userId}`;
    await endDeactivatedSessions(worker.engine, { userId: s.sam.userId, byUserId: null });
    const terminate = (await byKind("leg.terminate-obsolete")).at(-1)!, mute = (await byKind("member.set")).at(-1)!;
    expect(mute.desiredEffect).toMatchObject({ ending: true, muted: true });
    expect(terminate.decisionSeq === mute.decisionSeq && terminate.decisionOrdinal < mute.decisionOrdinal).toBe(true);
    await settle();
    expect(terminated()).toEqual([LEAD_CALL]);
  });
});

describe("5e review I2: lead_busy holds for the whole session", () => {
  it("going Available in the console ends the lead's monitoring in that decision (`lead_busy`), and her leg", async () => {
    const s = await listening();
    await claimSession(worker.engine, s.sam.userId, null);
    expect(await sup()).toMatchObject({ endReason: "lead_busy" });
    expect(await mode(s.sam, s.v, "barge")).toEqual({ status: "refused", reason: "ended" });
    await settle();
    expect(terminated()).toEqual([LEAD_CALL]);
  });

  it("a console session that took calls without a claim (a revived tab): Barge is refused `lead_busy`, and the sweep ends the session", async () => {
    const s = await listening();
    await sql`INSERT INTO agent_sessions (id, tenant_id, user_id, generation, last_heartbeat_at) VALUES ('ses_samrevivedxxxxx', 'tnt_tx', ${s.sam.userId}, 1, clock_timestamp())`;
    expect(await mode(s.sam, s.v, "barge")).toEqual({ status: "refused", reason: "lead_busy" });
    expect(await mode(s.sam, s.v, "whisper")).toEqual({ status: "refused", reason: "lead_busy" });
    await sweepSupervisions(worker.engine);
    expect(await sup()).toMatchObject({ endReason: "lead_busy" });
  });
});

describe("5e review M1: every agent's notice is recorded, after a blind transfer too", () => {
  it("Sam listens to Ann (told, recorded); Ann blind-transfers to Bea; Bea's delivery is recorded and logged too", async () => {
    const s = await listening();
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "listen", byName: "Sam", coachingMe: false });
    const b = await agent("bea@example.com", "Bea");
    await transferCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "agent", userId: b.userId }, note: null });
    await settle();
    await joins(b, s.call, B_CALL);
    await settle();
    expect(await readSupervisionNotice(b.agentSessionId)).toEqual({ mode: "listen", byName: "Sam", coachingMe: false });
    expect(await readSupervisionNotice(b.agentSessionId)).toEqual({ mode: "listen", byName: "Sam", coachingMe: false });
    await sweepSupervisions(worker.engine);
    expect((await sup()).agentNotices).toEqual([expect.objectContaining({ mode: "listen", agentSessionId: s.a.agentSessionId }),
      expect.objectContaining({ mode: "listen", agentSessionId: b.agentSessionId })]);
    expect(await events("supervision.agent_notified")).toEqual([expect.objectContaining({ agentSessionId: s.a.agentSessionId }),
      expect.objectContaining({ agentSessionId: b.agentSessionId })]);
  });
});

describe("5e review M2: listen at the join is claimed only from a read-back", () => {
  it("joined, nothing read: applied is unknown and the strip says so; the participant read proves listen", async () => {
    const s = await onCall();
    const sam = await lead();
    await supervise(sam, s);
    expect(await sup()).toMatchObject({ joinedAt: expect.any(Date), appliedMode: null });
    expect(await readLeadSupervision(sam.userId)).toMatchObject({ state: "live", appliedMode: null });
    await settle();
    expect(await sup()).toMatchObject({ appliedMode: "listen" });
    expect(modesSentTo(LEAD_CALL)).toEqual([]);
  });
});

describe("5e review M5: a lead demoted (not switched off) stops monitoring in the role change's RPC, not at the next sweep", () => {
  it("team lead cleared, then the manager route's engine call: ended `scope_recheck`, her leg ended", async () => {
    const s = await listening();
    await sql`UPDATE users SET team_lead = false WHERE id = ${s.sam.userId}`;
    await endDeactivatedSessions(worker.engine, { userId: s.sam.userId, byUserId: null });
    expect(await sup()).toMatchObject({ endReason: "scope_recheck", endDetail: "no longer a lead" });
    await settle();
    expect(terminated()).toEqual([LEAD_CALL]);
  });
});

describe("5e review M8: the one-coach rule and the party count follow the applied mode", () => {
  it("Sam's step back from Barge not yet proven: she still counts as a barger (three parties) and as the call's coach", async () => {
    const s = await listening();
    await mode(s.sam, s.v, "barge");
    await settle();
    world.mode["member-set"] = "stall";
    await mode(s.sam, s.v, "listen");
    const liz = await lead("liz@example.com", "Liz");
    expect(await startSupervision(worker.engine, { leadUserId: liz.userId, interactionId: s.call.interactionId, mode: "barge", ...meta }))
      .toEqual({ status: "refused", reason: "mode_taken" });
    world.release(); world.mode = {};
  });
});

// ------------------------------------------------------------------ the 5e re-review: proofs turned into the safe behaviour

describe("5e re-review N1 / C1: the read pass is what catches a mode applied with no command left to reconcile", () => {
  it("Sam's listen is proven; Telnyx unmutes her with no command from Cape: one read records barge, the strip and the banner say so, and she is muted", async () => {
    const s = await listening();
    await silentClient(s.sam.userId);
    expect(await sup()).toMatchObject({ mode: "listen", appliedMode: "listen", appliedAt: expect.any(Date) });
    expect(await readSupervisorLegs(worker.engine, worker.executor, reads(), { everyTime: true })).toBe(1); // a read after a proof works
    world.participants.get(LEAD_CALL)!.muted = false;   // a provider-side change, or a late apply RN-8 already gave up on
    expect(await readSupervisorLegs(worker.engine, worker.executor, reads(), { everyTime: true })).toBe(1);
    expect(await sup()).toMatchObject({ appliedMode: "barge", mode: "listen", droppedReason: "mode_unproven" });
    expect(await readLeadSupervision(s.sam.userId)).toMatchObject({ appliedMode: "barge", dropped: { reason: "mode_unproven" } });
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "barge", byName: "Sam", coachingMe: false });
    expect(await events("supervision.mode_observed")).toEqual(expect.arrayContaining([expect.objectContaining({ from: "listen", to: "barge", source: "participant-read" })]));
    await settle();
    expect(world.participants.get(LEAD_CALL)).toMatchObject({ muted: true });
    expect(await sup()).toMatchObject({ mode: "listen", appliedMode: "listen", endedAt: null });
  });

  it("at the normal cadence (no forced reads) the change is caught within one steady read cycle — ≤ 5 s, not RN-8's ~10 s", async () => {
    const s = await listening();
    world.participants.get(LEAD_CALL)!.muted = false;
    // The cadence is the pass's own clock (`Date.now()` against its last read), so it is moved 200 ms a turn, not waited on.
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => { vi.useRealTimers(); });
    const from = Date.now();
    while ((await sup()).appliedMode !== "barge" && Date.now() - from < 8000) {
      await readSupervisorLegs(worker.engine, worker.executor, reads());
      vi.setSystemTime(Date.now() + 200);
    }
    const tookMs = Date.now() - from;
    expect(await sup()).toMatchObject({ appliedMode: "barge", droppedReason: "mode_unproven" });
    expect(tookMs).toBeLessThanOrEqual(5500);
    void s;
  }, 20_000);
});

describe("5e re-review N2: an observed mode is a fact — never refused by the one-coach rule; the fail-safe mute restores the rule", () => {
  it("the reviewer's Sam/Liz race: Liz can't take the coaching place while Sam's Barge is still in flight; when it lands, Sam is recorded and muted", async () => {
    const s = await listening();
    world.mode["member-set"] = "late-drop";
    expect(await mode(s.sam, s.v, "barge")).toEqual({ status: "ok", mode: "barge" });
    await settle();
    world.mode = {};
    expect(await mode(s.sam, s.v, "listen")).toEqual({ status: "ok", mode: "listen" });
    await settle();
    const liz = await lead("liz@example.com", "Liz");
    const v2 = await supervise(liz, s, "listen", LEAD2_CALL);
    await settle();
    expect(await mode(liz, v2, "whisper")).toEqual({ status: "refused", reason: "mode_taken" }); // Sam's Barge may still land
    world.releaseLate();
    await sleep(50);
    for (let i = 0; i < 2; i++) { await ageSubmissions(11); await reconcileUncertain(worker.engine, worker.executor, reads()); await settle(); }
    expect(world.participants.get(LEAD_CALL)).toMatchObject({ muted: true });
    const samRow = (await db.select().from(supervisions)).find(r => r.leadUserId === s.sam.userId)!;
    expect(samRow).toMatchObject({ mode: "listen", appliedMode: "listen", endedAt: null });
    expect(await events("supervision.mode_observed")).toEqual(expect.arrayContaining([expect.objectContaining({ to: "barge" })]));
    expect(await mode(liz, v2, "whisper")).toEqual({ status: "ok", mode: "whisper" }); // the rule restored, Liz may coach
  }, 90_000);

  it("Liz whispers (proven); Telnyx unmutes Sam on its own: Sam's barge is recorded despite Liz's place, she is muted, Liz's whisper stands", async () => {
    const s = await listening();
    const liz = await lead("liz@example.com", "Liz");
    const v2 = await supervise(liz, s, "listen", LEAD2_CALL);
    await settle();
    expect(await mode(liz, v2, "whisper")).toEqual({ status: "ok", mode: "whisper" });
    await settle();
    world.participants.get(LEAD_CALL)!.muted = false;
    await readSupervisorLegs(worker.engine, worker.executor, reads(), { everyTime: true });
    const samRow = async () => (await db.select().from(supervisions)).find(r => r.leadUserId === s.sam.userId)!;
    expect(await samRow()).toMatchObject({ appliedMode: "barge", droppedReason: "mode_unproven" });
    await settle();
    expect(world.participants.get(LEAD_CALL)).toMatchObject({ muted: true });
    expect(await samRow()).toMatchObject({ appliedMode: "listen", endedAt: null });
    const lizRow = (await db.select().from(supervisions)).find(r => r.leadUserId === liz.userId)!;
    expect(lizRow).toMatchObject({ mode: "whisper", appliedMode: "whisper", endedAt: null });
  });
});

describe("5e re-review N3: an old mode change left unsettled is settled from the participant read, never blocking Whisper for the session", () => {
  it("a Barge Telnyx never answers stays uncertain; Listen is proven; Whisper waits behind it only until the read settles it (30 s), then goes", async () => {
    const s = await listening();
    world.mode["member-set"] = "late-drop";           // held, never applied
    await mode(s.sam, s.v, "barge");
    await settle();
    world.mode = {};
    await mode(s.sam, s.v, "listen");
    await settle();
    expect(await mode(s.sam, s.v, "whisper")).toEqual({ status: "ok", mode: "whisper" });
    await settle();
    expect((await byKind("member.set")).at(-1)).toMatchObject({ state: "pending" }); // behind the uncertain Barge
    await ageSubmissions(31);
    await readSupervisorLegs(worker.engine, worker.executor, reads(), { everyTime: true });
    expect((await byKind("member.set")).find(c => c.desiredEffect.mode === "barge")).toMatchObject({ state: "failed", failureReason: "participant_read_disagrees" });
    await settle();
    expect(modesSentTo(LEAD_CALL).at(-1)).toEqual({ Muted: "false", Coaching: "true", CallSidToCoach: A_CALL });
    expect(await sup()).toMatchObject({ mode: "whisper", appliedMode: "whisper", endedAt: null });
  }, 60_000);
});

describe("5e re-review N4: a terminate never waits more than ~5 s behind a mute that can't be sent", () => {
  it("barging, Stop: the terminate waits for the mute while it is fresh; a mute still unsent 5 s on no longer holds it", async () => {
    const s = await listening();
    await mode(s.sam, s.v, "barge");
    await settle();
    await endSupervision(worker.engine, { leadUserId: s.sam.userId, supervisionId: s.v.supervisionId, ...meta });
    const m = mutationsOf(api());
    await dispatchCleanup(worker.engine, worker.gate, m.terminate);
    expect(terminated()).toEqual([]);                 // the fresh mute goes first
    await sql`UPDATE commands SET created_at = created_at - interval '6 seconds' WHERE desired_effect->>'kind' = 'member.set' AND state = 'pending'`;
    await dispatchCleanup(worker.engine, worker.gate, m.terminate);
    expect(terminated()).toEqual([LEAD_CALL]);
  });
});

describe("5e re-review N5: a read with no `coaching` is unknown, not barge — muted, and said to be unproven", () => {
  it("Sam whispering; the participant read omits coaching: applied is unknown (null), the strip says unproven, she is muted — never a silent drop", async () => {
    const s = await whispering();
    world.participants.get(LEAD_CALL)!.omitCoaching = true;
    await readSupervisorLegs(worker.engine, worker.executor, reads(), { everyTime: true });
    expect(await sup()).toMatchObject({ mode: "listen", appliedMode: null, droppedReason: "mode_unproven" });
    expect(await readLeadSupervision(s.sam.userId)).toMatchObject({ appliedMode: null, dropped: { reason: "mode_unproven" } });
    expect(await events("supervision.mode_observed")).toEqual(expect.arrayContaining([expect.objectContaining({ from: "whisper", to: null, unread: "coaching" })]));
    await settle();
    expect(world.participants.get(LEAD_CALL)).toMatchObject({ muted: true });
    expect(await sup()).toMatchObject({ mode: "listen", appliedMode: "listen" });
  });
});

// ------------------------------------------------------------------ the 5e third review: its four Minors

describe("5e third review M-1: a change the read failed may still land — its lead stays on the fast read and keeps the coaching place for 60 s", () => {
  it("P1: N3 fails Sam's stale Barge from a read; Liz can't take the place meanwhile; the Barge lands and the next fast read (≤ ~1 s) records and mutes it", async () => {
    const s = await listening();
    world.mode["member-set"] = "late-drop";
    await mode(s.sam, s.v, "barge");
    await settle();
    world.mode = {};
    await mode(s.sam, s.v, "listen");
    await settle();
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '31 seconds' WHERE command_id IN (SELECT id FROM commands WHERE desired_effect->>'mode' = 'barge')`;
    await readSupervisorLegs(worker.engine, worker.executor, reads(), { everyTime: true });
    expect((await byKind("member.set")).find(c => c.desiredEffect.mode === "barge")).toMatchObject({ state: "failed", failureReason: "participant_read_disagrees" });
    const liz = await lead("liz@example.com", "Liz");
    const v2 = await supervise(liz, s, "listen", LEAD2_CALL);
    await settle();
    expect(await mode(liz, v2, "whisper")).toEqual({ status: "refused", reason: "mode_taken" }); // Sam's failed Barge may still land
    world.releaseLate(); await sleep(50);
    // At the pass's own cadence: Sam's row is "unsettled" (1 s), so one fast read catches it. That cadence is the pass's
    // own clock (`Date.now()`), so the clock is moved 1.1 s on, not waited on.
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => { vi.useRealTimers(); });
    vi.setSystemTime(Date.now() + 1100);
    expect(await readSupervisorLegs(worker.engine, worker.executor, reads())).toBeGreaterThanOrEqual(1);
    vi.useRealTimers();
    expect((await db.select().from(supervisions)).find(r => r.leadUserId === s.sam.userId)).toMatchObject({ appliedMode: "barge", droppedReason: "mode_unproven" });
    await settle();
    expect(world.participants.get(LEAD_CALL)).toMatchObject({ muted: true });
    expect(world.participants.get(LEAD2_CALL)).toMatchObject({ muted: true }); // Liz never coached alongside
  }, 60_000);
});

describe("5e third review M-2: a supervisor leg is read for as long as it is up, even after its end's mute is proven", () => {
  it("P2: Sam stopped, terminate refused, her mute proven; Telnyx unmutes her: the read sees it, Ann is told, Sam is muted again", async () => {
    const s = await listening();
    await silentClient(s.sam.userId);
    await mode(s.sam, s.v, "barge");
    await settle();
    world.mode["terminate"] = "rejected";
    await endSupervision(worker.engine, { leadUserId: s.sam.userId, supervisionId: s.v.supervisionId, ...meta });
    await settle(); await settle();
    expect(world.participants.get(LEAD_CALL)).toMatchObject({ status: "connected", muted: true });
    world.participants.get(LEAD_CALL)!.muted = false;
    expect(await readSupervisorLegs(worker.engine, worker.executor, reads(), { everyTime: true })).toBe(1);
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "barge", byName: "Sam", coachingMe: false });
    await settle();
    expect(world.participants.get(LEAD_CALL)).toMatchObject({ muted: true });
    world.mode = {};
  }, 60_000);
});

describe("5e third review M-3: unknown and unmuted is told as barge — the banner never under-tells", () => {
  it("a read with Sam unmuted and no `coaching`, on a silent-listen client: Ann is told \"Sam joined the call\" until the mute is proven", async () => {
    const s = await listening();
    await silentClient(s.sam.userId);
    expect(await readSupervisionNotice(s.a.agentSessionId)).toBeNull();
    world.participants.get(LEAD_CALL)!.muted = false;
    world.participants.get(LEAD_CALL)!.omitCoaching = true;
    await readSupervisorLegs(worker.engine, worker.executor, reads(), { everyTime: true });
    expect(await sup()).toMatchObject({ appliedMode: null, droppedReason: "mode_unproven" });
    expect(await readSupervisionNotice(s.a.agentSessionId)).toEqual({ mode: "barge", byName: "Sam", coachingMe: false });
    await settle();
    expect(await sup()).toMatchObject({ appliedMode: "listen" });
    expect(await readSupervisionNotice(s.a.agentSessionId)).toBeNull();
  });
});

describe("5e third review M-4: a throw in the read pass's own query is alerted like any tick item", () => {
  it("the pass's due query fails: a tick_item_failed alert (sweep supervisor-read-pass) is raised, which the guards see", async () => {
    await listening();
    expectTickFailure("supervisor-read-pass");
    const spy = vi.spyOn(db, "execute").mockRejectedValueOnce(new Error("read pass query failed (test)"));
    expect(await readSupervisorLegs(worker.engine, worker.executor, reads(), { everyTime: true })).toBe(0);
    spy.mockRestore();
    expect((await events("alert.raised")).filter(p => p.kind === "tick_item_failed").map(p => p.sweep)).toEqual(["supervisor-read-pass"]);
  });
});
