import { after } from "next/server";
import { mkdtemp } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { callEvents, interactions } from "@/lib/db/schema/engine";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { commands, commandSubmissions } from "@/lib/db/schema/executor";
import { executorInventories } from "@/lib/db/schema/reconciliation";
import { holdSpans } from "@/lib/db/schema/hold-transfer";
import { recordingPolicies } from "@/lib/db/schema/admin";
import { recordingPauses, recordingSegments, recordings } from "@/lib/db/schema/recordings";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { readProofTelnyx } from "@/lib/test/unproven";
import { staffTenant } from "@/lib/test/staff";
import { startTelnyxWorld, type Callback, type EffectKind, type EffectMode, type TelnyxWorld } from "@/lib/test/telnyx-world";
import { telnyxRequest } from "@/lib/test/telnyx";
import { agentLegInstruction, conferenceEvent, inboundInstruction, TX, TX_AGENT } from "@/lib/test/telnyx-fixtures";
import { acquireEngineLease, heartbeatEngine } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate, heartbeatExecutor, type ExecutorLease } from "@/lib/executor/lease";
import { testIdentity } from "@/lib/test/worker";
import { acceptService, agentJoinService, decisionService, deviceTokenService } from "@/lib/worker/service";
import { planAgentJoin, planInboundCall, recordingPauseAction } from "@/lib/voice/inbound";
import { createSession } from "@/lib/auth/session";
import * as recordingRoute from "@/app/api/agent/recording/route";
import * as statusRoute from "@/app/api/agent/status/route";
import { configureVoicemail } from "@/lib/engine/voicemail";
import { claimSession } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { decide } from "@/lib/engine/decide";
import { capHold, holdCall } from "@/lib/engine/hold";
import { transferCall } from "@/lib/engine/transfer";
import { sweepDeadlines } from "@/lib/engine/deadlines";
import { completeConsult, configureConsult, consultCall, noteConsultAlerting } from "@/lib/engine/consult";
import { applyPendingRecordingStatuses, ensureProfileB } from "@/lib/engine/recording";
import { AUTO_REPAUSE_CAP, configureRecordingPause, pauseRecording, PAUSE_CONFIRM_SECONDS, readRecordingPauses, readRecordingView, recordingPauseAvailability,
  pauseSpansOf, resumeRecording, sweepRecordingPauses } from "@/lib/engine/recording-pause";
import { listOffers } from "@/lib/agent/session";
import { listAgents } from "@/lib/lead/agents";
import { describeAlert, listAlerts } from "@/lib/lead/alerts";
import { callDetail, recordingFile } from "@/lib/calls/query";
import { dispatchCleanup, dispatchHolds, dispatchRecordingPauses, dispatchRecordingStarts } from "@/lib/executor/cleanup";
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
import { telnyxRecordingDownload } from "@/lib/driver/telnyx/recording";
import { importCompletedSegments } from "@/lib/recording/import";
import { synthWav } from "@/lib/recording/wav";
import { sweepRecordingRetention } from "@/lib/recording/retention";
import { deleteProviderCopies } from "@/lib/recording/provider-copy";
import { pauseFacts } from "@/lib/ai/facts";
import * as releaseRoute from "@/app/api/admin/recordings/[segmentId]/release/route";
import type { ProviderMutations, ProviderReads } from "@/lib/driver/types";
import * as incoming from "./incoming/route";
import * as agentJoin from "./agent-join/route";
import * as conferenceStatus from "./conference-status/route";
import * as callStatusRoute from "./call-status/route";
import * as recordingStatusRoute from "./recording-status/route";

/**
 * Stage 5d (plan 04 Phase 3; `05` v3 §5.6 RC-12/RC-14, FX-7/FX-9, X15/C18; `00` §5 safety rule 4): the "sensitive
 * details" recording pause, reproduce-first on the stateful Telnyx fake (`lib/test/telnyx-world.ts`, which now pauses
 * and resumes a call recording and reads `paused` back), every callback through the real signed routes.
 *
 * The risk (plan 04 §5 risk 2) is "paused" shown while still recording: a late Resume, a pause that never took, a gap
 * the provider cut and we misplaced. So: the console says "paused" only on a read-back, never while a Resume is
 * unresolved; a pause unconfirmed in 5 s is unverified (the agent told, the lead alerted); only a person's Resume
 * resumes — never a transfer, a hold, a re-attach, the hold cap or the limit; and the import finds the gap in the file
 * or quarantines the segment.
 *
 * Pause recording ships refused on Telnyx (`recordingPause` has no evidenceRef until the spike's real call); these tests
 * force it on with the test seam, and one test checks the refusal itself.
 */
const saved = vi.hoisted(() => {
  const keep = { CAPE_VOICE_DRIVER: process.env.CAPE_VOICE_DRIVER, TELNYX_ACCOUNT_SID: process.env.TELNYX_ACCOUNT_SID };
  process.env.CAPE_VOICE_DRIVER = "telnyx";
  process.env.TELNYX_ACCOUNT_SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"; // = TX.account
  return keep;
});
vi.mock("@/lib/voice/inbound", () => ({ planInboundCall: vi.fn(), planAgentJoin: vi.fn(), planMenuChoice: vi.fn(), reportInboundDelivery: vi.fn(),
  recordingPauseAction: vi.fn() }));
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));

const e = env();
const KEY = "cape-integration-test-telnyx-key";
const T = `/v2/texml/Accounts/${TX.account}`;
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

// telnyx-recheck ruling: this file pins the read-back proof; the ruling's own describe and the X15 red tests put Telnyx's
// real declaration back.
let restoreProof: () => void = () => {};
beforeEach(async () => {
  restoreProof = readProofTelnyx();
  await resetDb(); resetWebhookConnection(); world.reset();
  configureRecordingPause({ assumeProven: true, limitOverrideSeconds: null });
  await ensureProfileB();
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
  vi.mocked(recordingPauseAction).mockImplementation(({ action, ...args }) => action === "pause" ? pauseRecording(engine, args) : resumeRecording(engine, args));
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
  restoreProof();
  configureRecordingPause({ assumeProven: false, limitOverrideSeconds: null });
  configureConsult({ assumeIsolation: false }); world.release();
});

const api = () => telnyxApi({ apiKey: KEY, base: world.url });
const mutationsOf = (a: TelnyxApi) => telnyxMutations(a, TX.account, e.BASE_URL);
const readsOf = (a: TelnyxApi) => telnyxReads(a, TX.account, TX.app, TX_AGENT.connection);
const reads = () => readsOf(api());
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(x => x.payload);
const pauses = async () => db.select().from(recordingPauses).orderBy(recordingPauses.pauseRequestedAt);
const effects = (kind: EffectKind) => world.effects.filter(x => x.kind === kind);
const resumeCommands = async () => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "recording.resume");
const byKind = async (kind: string) => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === kind)
  .sort((a, b) => Number(a.decisionSeq - b.decisionSeq) || a.decisionOrdinal - b.decisionOrdinal);
/** The call's one profile-B recording at the provider. */
const providerRecording = () => [...world.recordings.values()].find(r => r.source === "StartCallRecordingAPI");
const providerRecordingSid = () => [...world.recordings].find(([, r]) => r.source === "StartCallRecordingAPI")?.[0];

async function applyBuffered() {
  await normalizePendingConference(telnyxConferenceReader([TX.app, TX_AGENT.connection]));
  await normalizePendingCallStatus(telnyxCallStatusReader([TX.app, TX_AGENT.connection]));
  await correlateInbox(worker.engine);
  await applyPendingRecordingStatuses(worker.engine);
}
/** The callbacks Telnyx sent for what it applied, through the real signed routes. */
async function deliver(callbacks: Callback[] = world.drainCallbacks()) {
  for (const cb of callbacks) {
    const route = cb.route === "call-status" ? callStatusRoute : cb.route === "recording-status" ? recordingStatusRoute : conferenceStatus;
    const res = await route.POST(telnyxRequest(`/api/voice/telnyx/${cb.route}`, cb.fields));
    expect(res.status).toBe(204);
  }
  await correlateInbox(worker.engine);
  await applyPendingRecordingStatuses(worker.engine);
}
/** The executor's passes this stage uses, then whatever Telnyx says back. */
async function settle(gate = worker.gate) {
  const m = mutationsOf(api());
  await dispatchCleanup(worker.engine, gate, m.terminate);
  await dispatchHolds(worker.engine, gate, m.hold, reads());
  await dispatchRecordingStarts(worker.engine, gate, m.startRecording);
  await dispatchRecordingPauses(worker.engine, gate, m.setRecordingPaused, reads());
  await deliver();
}
const conference = async (event: string, over: Record<string, string>) => {
  expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status",
    conferenceEvent(event, { SequenceNumber: nextSeq(), CallSidLegacy: over.CallSid ?? TX.call, ...over })))).status).toBe(204);
  await correlateInbox(worker.engine);
};
/** Ages every open pause by `seconds` on the database's clock (the sweep's). */
const agePauses = (seconds: number) => sql`UPDATE recording_pauses SET pause_requested_at = pause_requested_at - make_interval(secs => ${seconds}),
  pause_asked_at = pause_asked_at - make_interval(secs => ${seconds}), limit_prompted_at = limit_prompted_at - make_interval(secs => ${seconds})
  WHERE closed_at IS NULL`;

// ------------------------------------------------------------------ calls

async function agent(email = "ann@example.com", name?: string) {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name: name ?? email.split("@")[0] });
  return { userId: id, ...await claimSession(worker.engine, id, null) };
}
type Agent = Awaited<ReturnType<typeof agent>>;
/** A caller waiting in the room, their profile-B recording started and capturing. */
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
  await settle(); // the recording start, and its in-progress callback
  expect(providerRecording()?.status).toBe("in-progress");
  expect((await db.select().from(recordings))[0]).toMatchObject({ state: "capturing" });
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
type OnCall = Awaited<ReturnType<typeof onCall>>;
const pause = (who: Agent, call: Caller) => pauseRecording(worker.engine, { ...who, interactionId: call.interactionId });
const resume = (who: Agent, call: Caller) => resumeRecording(worker.engine, { ...who, interactionId: call.interactionId });
/** Ann pauses, the executor sends it and reads it back. */
async function paused() {
  const s = await onCall();
  const r = await pause(s.a, s.call);
  if (r.status !== "accepted") throw new Error(`pause refused: ${r.reason}`);
  await settle();
  expect(providerRecording()?.status).toBe("paused");
  return { ...s, pauseId: r.pauseId };
}
type Paused = Awaited<ReturnType<typeof paused>>;
/** Nothing resumed it: no Resume was ever decided, and the provider's recording is still paused. */
async function stillPaused(s: Paused) {
  expect(await resumeCommands()).toEqual([]);
  expect(effects("record-resume")).toEqual([]);
  expect(providerRecording()?.status).toBe("paused");
  expect(await pauses()).toEqual([expect.objectContaining({ id: s.pauseId, closedAt: null, resumeRequestedAt: null })]);
}

// ------------------------------------------------------------------ the capability

describe("the capability: refused until the spike's real call proves it", () => {
  it("shipped default on Telnyx: Pause recording is refused (pause_unproven) before anything is decided", async () => {
    configureRecordingPause({ assumeProven: false });
    expect(recordingPauseAvailability()).toBe("unproven");
    const s = await onCall();
    const before = (await db.select().from(commands)).length;
    expect(await pause(s.a, s.call)).toEqual({ status: "refused", reason: "pause_unproven" });
    expect((await db.select().from(commands)).length).toBe(before);
    expect(await pauses()).toEqual([]);
    // Review I4: only the engine knows its test seam, so the line's capability comes from the engine (the device token),
    // never the web's status read — which says only what it knows of the call's recording.
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toEqual({ pausable: "yes", pause: null });
    expect(await deviceTokenService(credentials)({ ...s.a })).toMatchObject({ status: "issued", recordingPause: "unproven" });
    configureRecordingPause({ assumeProven: true });
    expect(await deviceTokenService(credentials)({ ...s.a })).not.toHaveProperty("recordingPause");
  });

  // Which declaration turns it on (the evidenceRef flip, Twilio's own) is `lib/engine/recording-pause.test.ts`'s (no database).

  it("a call with no recording running says not-recording and refuses", async () => {
    await db.insert(recordingPolicies).values({ tenantId: "tnt_tx", recordCalls: false, retentionDays: 365 });
    await staffTenant("tnt_tx");
    world.addCall(TX.call);
    const res = await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()));
    const doc = await res.text();
    const call = { mediaSessionId: /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(doc)![1], legId: /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)![1], interactionId: "" };
    world.setFriendly(call.mediaSessionId); world.join(TX.call, call.legId);
    await conference("participant-join", { FriendlyName: call.mediaSessionId, ParticipantLabel: call.legId });
    call.interactionId = (await listOffers("tnt_tx"))[0].interactionId;
    const a = await agent();
    await joins(a, call, A_CALL);
    expect(await pause(a, call)).toEqual({ status: "refused", reason: "not_recording" });
    expect(await readRecordingView(a.userId, a.agentSessionId)).toEqual({ pausable: "not-recording", pause: null });
  });
});

/**
 * telnyx-recheck ruling: spike-04 (int_ANGfgXnMsvzlsX1c) showed Telnyx's call recordings list never lists a
 * running recording, so a read-back can never verify a pause there; the update answers 200 with the recording's new
 * `status`. Telnyx's pause is proven by that response (`proof: "response"`), as Twilio's is — with Twilio's C1 re-send
 * and Resume backstop. The world below hides running recordings from the list, as the real line does.
 */
describe("telnyx-recheck ruling: on Telnyx the update's own response proves a pause (its list never shows a running recording)", () => {
  const pauseCommand = async () => (await byKind("recording.pause"))[0];
  beforeEach(() => restoreProof());
  it("the driver declares proof: response", () => {
    expect(telnyxDriver.recordingPause).toMatchObject({ proof: "response" });
  });

  it("Pause and Resume are verified by the update's status while the list shows nothing", async () => {
    world.hidesRunningRecordings = true;
    const s = await onCall();
    expect(await pause(s.a, s.call)).toMatchObject({ status: "accepted" });
    await settle();
    expect(providerRecording()?.status).toBe("paused");
    expect(await pauses()).toEqual([expect.objectContaining({ verification: "verified", pauseConfirmedAt: expect.any(Date) })]);
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "paused" } });
    expect(await resume(s.a, s.call)).toMatchObject({ status: "accepted" });
    await settle();
    expect(providerRecording()?.status).toBe("in-progress");
    expect(await pauses()).toEqual([expect.objectContaining({ closeReason: "resumed", resumeConfirmedAt: expect.any(Date) })]);
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toEqual({ pausable: "yes", pause: null });
  });

  it("a pause whose answer was lost: RN-8 sends Status=paused again, that response settles it, and her Resume goes", async () => {
    world.hidesRunningRecordings = true;
    const s = await onCall();
    expect(await pause(s.a, s.call)).toMatchObject({ status: "accepted" });
    world.mode["record-pause"] = "applied-drop";
    await settle();
    world.mode = {};
    expect(providerRecording()?.status).toBe("paused");
    expect((await pauseCommand()).state).toBe("uncertain");
    expect(await resume(s.a, s.call)).toMatchObject({ status: "accepted" });
    await settle();
    expect((await resumeCommands())[0].state).toBe("pending"); // fenced behind the uncertain pause
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'`;
    await reconcileUncertain(worker.engine, worker.executor, reads(), { mutations: mutationsOf(api()) });
    expect(effects("record-pause").map(x => x.form.get("Status"))).toEqual(["paused", "paused"]);
    expect((await pauseCommand()).state).toBe("accepted");
    expect(await pauses()).toEqual([expect.objectContaining({ verification: "verified" })]);
    await settle();
    expect(providerRecording()?.status).toBe("in-progress");
    expect((await resumeCommands())[0].state).toBe("accepted");
  });
});

// ------------------------------------------------------------------ pause and resume

describe("pause → read back → Recording paused; Resume → read back → recording again", () => {
  it("says Pausing… until Telnyx reads back paused, then Recording paused; one Status=paused update, sent once", async () => {
    const s = await onCall();
    const r = await pause(s.a, s.call);
    expect(r).toEqual({ status: "accepted", pauseId: expect.stringMatching(/^rps_/) });
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toEqual({ pausable: "yes", pause: expect.objectContaining({ state: "pausing", byMe: true, byName: "Ann",
      limitSeconds: 180, limitPrompts: 0, resumeStuck: false, unverifiedReason: null }) });
    expect((await db.select().from(recordings))[0].state).toBe("paused");
    await settle();
    expect(effects("record-pause").map(x => [x.path, x.form.get("Status")])).toEqual([[`${T}/Calls/${TX.call}/Recordings/${providerRecordingSid()}.json`, "paused"]]);
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "paused" } });
    expect(await pauses()).toEqual([expect.objectContaining({ verification: "verified", pauseConfirmedAt: expect.any(Date) })]);
    expect(await events("recording.paused")).toEqual([expect.objectContaining({ pauseId: r.status === "accepted" ? r.pauseId : null })]);
    // Pause again on a paused call changes nothing.
    expect(await pause(s.a, s.call)).toEqual(r);
    await settle();
    expect(effects("record-pause")).toHaveLength(1);
  });

  it("Resume is sent behind the pause, read back in-progress, and closes the pause as resumed by her", async () => {
    const s = await paused();
    expect(await resume(s.a, s.call)).toEqual({ status: "accepted", pauseId: s.pauseId });
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "resuming" } });
    await settle();
    expect(effects("record-resume").map(x => x.form.get("Status"))).toEqual(["in-progress"]);
    expect(providerRecording()?.status).toBe("in-progress");
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toEqual({ pausable: "yes", pause: null });
    expect(await pauses()).toEqual([expect.objectContaining({ closeReason: "resumed", resumeUserId: s.a.userId, resumeConfirmedAt: expect.any(Date) })]);
    expect((await db.select().from(recordings))[0].state).toBe("capturing");
    expect(await events("recording.resumed")).toHaveLength(1);
    expect(await resume(s.a, s.call)).toEqual({ status: "refused", reason: "not_paused" });
  });

  it("Resume before the pause was ever sent withdraws it: nothing is sent either way", async () => {
    const s = await onCall();
    await pause(s.a, s.call);
    expect(await resume(s.a, s.call)).toMatchObject({ status: "accepted" });
    await settle();
    expect(effects("record-pause")).toEqual([]);
    expect(effects("record-resume")).toEqual([]);
    expect(await pauses()).toEqual([expect.objectContaining({ closeReason: "resumed", withdrawn: true })]);
    expect((await db.select().from(recordings))[0].state).toBe("capturing");
  });

  it("FX-7: Pause is a preemptive barrier — it cancels a Resume not yet sent, which is then never sent", async () => {
    const s = await paused();
    await resume(s.a, s.call);
    expect(await pause(s.a, s.call)).toEqual({ status: "accepted", pauseId: s.pauseId });
    await settle();
    expect(effects("record-resume")).toEqual([]);
    expect((await resumeCommands()).map(c => c.state)).toEqual(["cancelled"]);
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "paused" } });
  });

  it("through the routes: POST /api/agent/recording answers 202, and the status read carries `recording`", async () => {
    const s = await onCall();
    auth.token = (await createSession(db, s.a.userId, {})).token;
    const post = (action: "pause" | "resume") => recordingRoute.POST(new Request(`${e.BASE_URL}/api/agent/recording`, { method: "POST",
      headers: { "content-type": "application/json", origin: e.BASE_URL },
      body: JSON.stringify({ agentSessionId: s.a.agentSessionId, generation: s.a.generation, interactionId: s.call.interactionId, action }) }));
    const res = await post("pause");
    expect([res.status, await res.json()]).toEqual([202, { pauseId: expect.stringMatching(/^rps_/) }]);
    await settle();
    const status = await statusRoute.GET(new Request(`${e.BASE_URL}/api/agent/status?agentSessionId=${s.a.agentSessionId}&generation=${s.a.generation}`));
    expect(await status.json()).toMatchObject({ recording: { pausable: "yes", pause: { state: "paused", byName: "Ann", byMe: true } } });
    configureRecordingPause({ assumeProven: false });
    const refused = await post("pause");
    expect(refused.status).toBe(409);
  });
});

// ------------------------------------------------------------------ fail closed (ruling 21)

describe("unconfirmed is unverified: the agent is told and the lead alerted, never shown paused", () => {
  it(`a pause not read back within ${PAUSE_CONFIRM_SECONDS} s is unverified, with one alert for the lead`, async () => {
    const s = await onCall();
    world.mode["record-pause"] = "stall";
    await pause(s.a, s.call);
    await settle(); // the update times out: uncertain
    expect((await byKind("recording.pause"))[0].state).toBe("uncertain");
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "pausing" } });
    await agePauses(PAUSE_CONFIRM_SECONDS + 1);
    await sweepRecordingPauses(worker.engine);
    await sweepRecordingPauses(worker.engine);
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "unverified", unverifiedReason: "not_confirmed" } });
    expect(await events("recording.pause_unverified")).toHaveLength(1);
    const alerts = (await events("alert.raised")).filter(p => p.kind === "recording_pause_unverified");
    expect(alerts).toEqual([expect.objectContaining({ audience: "lead", userId: s.a.userId })]);
    expect((await listAlerts()).alerts.find(a => a.kind === "recording_pause_unverified")).toMatchObject({ tone: "urgent",
      title: "Ann's recording pause couldn't be confirmed" });
  });
});

// ------------------------------------------------------------------ the red tests: a resume racing a pause (FX-9, X15, C18)

/**
 * On the proof Telnyx and Twilio ship (`proof: "response"`, the telnyx-recheck ruling), as the real line: the list never
 * shows a running recording, so no read can see an old Resume execute. What can still come back is that Resume's own
 * answer: never (it stays unresolved, and the pause is held unverified), or after Pause again was decided (the recording
 * ran inside the pause: undone).
 */
describe("red: a Resume still unresolved when Pause is pressed again (X15/C18), on the proof Telnyx ships", () => {
  beforeEach(() => { restoreProof(); world.hidesRunningRecordings = true; });
  /** Her Resume goes out; Telnyx applies it and answers, and before Cape reads that answer `meanwhile` runs (Pause again…). */
  async function answerLandsAfter(meanwhile: () => Promise<unknown>) {
    const m = mutationsOf(api());
    let raced = false;
    const setRecordingPaused: ProviderMutations["setRecordingPaused"] = async args => {
      const answered = await m.setRecordingPaused(args);
      if (!args.paused && !raced) { raced = true; await meanwhile(); }
      return answered;
    };
    await dispatchRecordingPauses(worker.engine, worker.gate, setRecordingPaused, reads());
    expect(raced).toBe(true);
  }

  it("the new pause's own answer says paused, but it is never shown paused while that Resume is unresolved: unverified at 5 s, the lead alerted", async () => {
    const s = await paused();
    world.mode["record-resume"] = "unapplied-5xx";
    await resume(s.a, s.call);
    await settle(); // Ann's Resume is sent, and no status comes back: uncertain
    expect((await resumeCommands())[0].state).toBe("uncertain");
    world.mode = {};
    expect(await pause(s.a, s.call)).toEqual({ status: "accepted", pauseId: s.pauseId });
    await settle();
    // The new pause went past the uncertain Resume (preemptive) and Telnyx answered it `paused`…
    expect(effects("record-pause")).toHaveLength(2);
    expect((await byKind("recording.pause")).map(c => c.state)).toEqual(["accepted", "accepted"]);
    expect(providerRecording()?.status).toBe("paused");
    // …but that Resume may still execute: not verified.
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "pausing" } });
    await agePauses(PAUSE_CONFIRM_SECONDS + 1);
    await sweepRecordingPauses(worker.engine);
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "unverified", unverifiedReason: "resume_unresolved" } });
    expect((await events("alert.raised")).filter(p => p.kind === "recording_pause_unverified")).toHaveLength(1);
    // RN-8 never sends a Resume again (a later pause may have gone past it), and no read settles it: still unverified.
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'`;
    await reconcileUncertain(worker.engine, worker.executor, reads(), { mutations: mutationsOf(api()) });
    expect(effects("record-resume")).toHaveLength(1);
    expect((await resumeCommands())[0].state).toBe("uncertain");
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "unverified" } });
  });

  it("the old Resume's answer lands after Pause again: the pause is undone (unverified at once, marked for good), the lead told, and Cape pauses again, proven by its answer", async () => {
    const s = await paused();
    await resume(s.a, s.call);
    await answerLandsAfter(async () => expect(await pause(s.a, s.call)).toEqual({ status: "accepted", pauseId: s.pauseId }));
    // Telnyx recorded from her Resume on: the pause it undid is unverified, never "paused", marked undone for good, and the
    // engine has re-paused it on its own (the orchestrator's ruling), past the Pause again not yet sent.
    expect((await resumeCommands())[0].state).toBe("accepted");
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "unverified", unverifiedReason: "read_disagrees", undone: true } });
    expect(await events("recording.pause_undone")).toEqual([expect.objectContaining({ pauseId: s.pauseId, cause: "late_resume" })]);
    expect(await events("recording.paused")).toHaveLength(1); // the first pause's only
    expect((await events("alert.raised")).filter(p => p.kind === "recording_pause_unverified")).toHaveLength(1);
    const undone = (await events("alert.raised")).filter(p => p.kind === "recording_pause_undone");
    expect(undone).toEqual([expect.objectContaining({ audience: "lead", userId: s.a.userId, pauseId: s.pauseId, autoRepause: 1 })]);
    expect(describeAlert(undone[0], "Ann").detail).toMatch(/^Cape paused it again on its own/);
    expect((await byKind("recording.pause")).map(c => c.state)).toEqual(["accepted", "cancelled", "pending"]);
    // The alarm stays up until the automatic re-pause is proven; then "paused" again, still marked undone.
    await settle();
    expect(providerRecording()?.status).toBe("paused");
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "paused", undone: true } });
    expect(await pauses()).toEqual([expect.objectContaining({ undoneAt: expect.any(Date), undoneCount: 1, autoRepauses: 1 })]);
  });

  it("…and with her newer Resume already asked, Cape does not pause again: the lead is told why, and her Resume closes the pause, still marked undone", async () => {
    const s = await paused();
    await resume(s.a, s.call);
    await answerLandsAfter(async () => { await pause(s.a, s.call); await resume(s.a, s.call); });
    expect((await pauses())[0]).toMatchObject({ undoneAt: expect.any(Date), autoRepauses: 0 });
    expect(await byKind("recording.pause")).toHaveLength(2); // hers only, no automatic one
    const raised = (await events("alert.raised")).filter(p => p.kind === "recording_pause_undone");
    expect(raised).toEqual([expect.objectContaining({ autoRepause: null, notRepaused: "resume_asked" })]);
    const said = describeAlert(raised[0], "Ann").detail!;
    expect(said).not.toMatch(/paused it again on its own/);
    expect(said).toMatch(/^Cape didn’t pause it again: a Resume had already been asked/);
    await settle();
    expect((await pauses())[0]).toMatchObject({ closeReason: "resumed", undoneAt: expect.any(Date) });
  });
});

// ------------------------------------------------------------------ the red tests: nothing but a person resumes (rule 4)

describe("red: only a person's Resume resumes — never a hold, a transfer, a re-attach, the hold cap or the limit", () => {
  it("Hold and Resume (the caller's hold) never resume the recording", async () => {
    const s = await paused();
    expect(await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: true })).toEqual({ status: "ok", held: true });
    await settle();
    expect(await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: false })).toEqual({ status: "ok", held: false });
    await settle();
    await stillPaused(s);
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "paused" } });
  });

  it("a blind transfer keeps it paused; the new agent sees \"paused by Ann\" with Resume, and her Resume is hers", async () => {
    const s = await paused();
    const b = await agent("bea@example.com", "Bea");
    expect(await transferCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "agent", userId: b.userId }, note: null }))
      .toMatchObject({ status: "accepted" });
    await settle();
    await joins(b, s.call, B_CALL);
    await settle();
    await stillPaused(s);
    expect(await readRecordingView(b.userId, b.agentSessionId)).toEqual({ pausable: "yes", pause: expect.objectContaining({ state: "paused", byName: "Ann", byMe: false }) });
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toBeNull();
    expect((await listAgents()).find(x => x.userId === b.userId)).toMatchObject({ state: "on-call", recordingPaused: { since: expect.any(String), state: "paused" } });
    expect(await resume(b, s.call)).toMatchObject({ status: "accepted" });
    await settle();
    expect(await pauses()).toEqual([expect.objectContaining({ closeReason: "resumed", pauseUserId: s.a.userId, resumeUserId: b.userId })]);
  });

  it("a warm hand-over (consult → Hand over) keeps it paused; the colleague sees it and may resume", async () => {
    configureConsult({ assumeIsolation: true });
    const s = await paused();
    const b = await agent("bea@example.com", "Bea");
    const asked = await consultCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "agent", userId: b.userId }, note: null });
    if (asked.status !== "accepted") throw new Error(asked.reason);
    await settle();
    await noteConsultAlerting(b.userId, (await listOffers("tnt_tx", b.userId)).filter(o => o.consult).map(o => o.interactionId));
    await joins(b, s.call, B_CALL);
    expect(await completeConsult(worker.engine, { ...s.a, consultId: asked.consultId })).toEqual({ status: "ok" });
    await settle();
    await stillPaused(s);
    expect(await readRecordingView(b.userId, b.agentSessionId)).toMatchObject({ pause: { state: "paused", byName: "Ann", byMe: false } });
  });

  it("Ann's line drops and she re-attaches: the re-attach hold and its unhold never resume the recording", async () => {
    const s = await paused();
    await drops(A_CALL, s.leg, s.call);
    await settle();
    const a2 = { userId: s.a.userId, ...await claimSession(worker.engine, s.a.userId, null, true) };
    await joins(a2, s.call, A2_CALL);
    await settle();
    await stillPaused(s);
    expect(await readRecordingView(a2.userId, a2.agentSessionId)).toMatchObject({ pause: { state: "paused", byMe: true } });
  });

  it("the hold cap takes the call from Ann; the caller goes back to the queue still paused", async () => {
    const s = await paused();
    await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: true });
    await settle();
    const [span] = await db.select().from(holdSpans);
    await sql`UPDATE hold_spans SET requested_at = requested_at - interval '3601 seconds'`;
    await decide(worker.engine, d => capHold(d, span.id));
    await settle();
    await stillPaused(s);
  });

  it("the limit prompts the agent at every limit and alerts the lead once — and never resumes", async () => {
    await db.insert(recordingPolicies).values({ tenantId: "tnt_tx", pauseLimitSeconds: 45 });
    const s = await paused();
    expect((await pauses())[0].limitSeconds).toBe(45);
    await agePauses(46);
    await sweepRecordingPauses(worker.engine);
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "paused", limitSeconds: 45, limitPrompts: 1 } });
    await sweepRecordingPauses(worker.engine);
    expect((await pauses())[0].limitPrompts).toBe(1);
    await agePauses(45);
    await sweepRecordingPauses(worker.engine);
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { limitPrompts: 2 } });
    expect(await events("recording.pause_limit_reached")).toHaveLength(2);
    const alerts = (await events("alert.raised")).filter(p => p.kind === "recording_pause_limit");
    expect(alerts).toEqual([expect.objectContaining({ audience: "lead", userId: s.a.userId, limitSeconds: 45 })]);
    expect((await listAlerts()).alerts.find(a => a.kind === "recording_pause_limit")?.title).toBe("Ann's recording has been paused for 45 seconds");
    await settle();
    await stillPaused(s);
  });

  it("the test seam's limit overrides the policy (CAPE_TEST_ONLY_PAUSE_LIMIT_SECONDS)", async () => {
    configureRecordingPause({ assumeProven: true, limitOverrideSeconds: 20 });
    await paused();
    expect((await pauses())[0].limitSeconds).toBe(20);
  });
});

// ------------------------------------------------------------------ the call ends while paused, and the file

/** Two-channel 8 kHz audio: 1 kHz on channel 1, 2 kHz on channel 2, digital silence on both inside `gaps` (seconds). */
const audio = (seconds: number, gaps: Array<[number, number]>) => synthWav(seconds, [1000, 2000].map(hz => (t: number) =>
  gaps.some(([a, b]) => t >= a && t < b) ? 0 : 0.4 * Math.sin(2 * Math.PI * hz * t)));
/** The caller hangs up at `endS` on our clock (seconds after capture started); the recording completes (Telnyx's length:
 * `providerSeconds`); the import reads `body` as the file Telnyx serves. */
async function endAndImport(body: Buffer, at: (s: number) => Date, endS: number, providerSeconds = endS) {
  world.calls.get(TX.call)!.status = "completed";
  const sid = providerRecordingSid()!;
  world.completeRecording(sid, providerSeconds);
  await conference("participant-leave", { FriendlyName: await callRoom(), ParticipantLabel: await customerLeg() });
  await deliver([...world.drainCallbacks(), { route: "call-status", fields: { AccountSid: TX.account, CallSid: TX.call, CallSidLegacy: TX.call,
    CallStatus: "completed", ConnectionId: TX.app, From: TX.caller, To: TX.number, HangupSource: "caller", SequenceNumber: nextSeq(),
    Timestamp: new Date().toISOString().replace("T", " ") } }]);
  // Where the call ended on our clock: the customer's leg (the import's wall length is from capture start to it).
  await sql`UPDATE legs SET ended_at = ${at(endS).toISOString()}::timestamptz WHERE role = 'customer'`;
  const dir = await mkdtemp(path.join(tmpdir(), "cape-5d-"));
  await importCompletedSegments(worker.engine, { storageDir: dir, attempts: 1,
    downloadRecording: telnyxRecordingDownload(api(), TX.account, async () => ({ status: 200, body })) });
  return dir;
}
const callRoom = async () => (await sql<{ id: string }[]>`SELECT id FROM media_sessions WHERE kind = 'main-customer' LIMIT 1`)[0].id;
const customerLeg = async () => (await sql<{ id: string }[]>`SELECT id FROM legs WHERE role = 'customer' LIMIT 1`)[0].id;
/** Capture began a minute ago on our clock; the call's pause sits at `fromS`–`toS` seconds after it (null: to the end). */
async function placePause(fromS: number, toS: number | null, confirmed = true) {
  const anchor = new Date(Date.now() - 60_000);
  const at = (s: number) => new Date(anchor.getTime() + s * 1000);
  const ts = (s: number) => at(s).toISOString();
  await sql`UPDATE recording_segments SET capture_started_at = ${anchor.toISOString()}::timestamptz`;
  await sql`UPDATE command_submissions SET pre_send_at = ${ts(fromS - 0.1)}::timestamptz, dispatched_at = ${ts(fromS - 0.1)}::timestamptz
    WHERE command_id IN (SELECT id FROM commands WHERE desired_effect->>'kind' = 'recording.pause')`;
  await sql`UPDATE recording_pauses SET pause_requested_at = ${ts(fromS - 0.2)}::timestamptz`;
  if (confirmed) await sql`UPDATE recording_pauses SET pause_confirmed_at = ${ts(fromS + 0.2)}::timestamptz, first_confirmed_at = ${ts(fromS + 0.2)}::timestamptz,
    verified_at = ${ts(fromS + 0.2)}::timestamptz`;
  if (toS !== null) {
    await sql`UPDATE command_submissions SET pre_send_at = ${ts(toS - 0.1)}::timestamptz, dispatched_at = ${ts(toS - 0.1)}::timestamptz
      WHERE command_id IN (SELECT id FROM commands WHERE desired_effect->>'kind' = 'recording.resume')`;
    await sql`UPDATE recording_pauses SET resume_requested_at = ${ts(toS - 0.2)}::timestamptz, resume_confirmed_at = ${ts(toS + 0.2)}::timestamptz,
      closed_at = ${ts(toS + 0.2)}::timestamptz`;
  }
  return { anchor, at };
}

describe("the call ends, and the import finds the gap — or quarantines the segment (never fail open)", () => {
  it("the caller hangs up while paused: the pause closes call-ended, the recording completes from paused, and the gap runs to the file's end", async () => {
    const s = await paused();
    const { at } = await placePause(10, null);
    const dir = await endAndImport(audio(30, [[10, 30]]), at, 30);
    expect(await pauses()).toEqual([expect.objectContaining({ id: s.pauseId, closeReason: "call-ended", foundInFile: "found", fileFromMs: 10_000, fileToMs: 30_000 })]);
    const [seg] = await db.select().from(recordingSegments);
    expect(seg.importState).toBe("imported");
    expect(seg.pauseSpans).toEqual([expect.objectContaining({ pauseId: s.pauseId, fromMs: 10_000, toMs: 30_000, position: "found" })]);
    expect((await db.select().from(recordings))[0].state).toBe("imported");
    expect(dir).toBeTruthy();
    // Call detail carries the span, with who paused it.
    const detail = await callDetail({ id: s.a.userId, role: "agent" }, s.call.interactionId);
    expect(detail?.pauses).toEqual([expect.objectContaining({ id: s.pauseId, byName: "Ann", closeReason: "call-ended", fileFromMs: 10_000, fileToMs: 30_000,
      position: "found", verification: "verified" })]);
    // …and its timeline the pause's steps, with who pressed it.
    expect(detail?.timeline.filter(t => t.type.startsWith("recording.pause") || t.type === "recording.paused").map(t => [t.type, t.who]))
      .toEqual([["recording.pause_requested", "Ann"], ["recording.paused", "Ann"]]);
  });

  // Review I3: what goes to AI is cut conservatively, from the first confirmation − 3 s to the Resume's confirmation + 3 s.
  it("a resumed pause found as silence on both channels: its file offsets and its AI cut are stored, and the segment imports", async () => {
    const s = await paused();
    await resume(s.a, s.call);
    await settle();
    const { at } = await placePause(8, 18);
    await endAndImport(audio(30, [[8, 18]]), at, 30);
    expect(await pauses()).toEqual([expect.objectContaining({ id: s.pauseId, foundInFile: "found", fileFromMs: 8_000, fileToMs: 18_000, cutFromMs: 5_200, cutToMs: 21_200 })]);
    expect((await db.select().from(recordingSegments))[0].importState).toBe("imported");
  });

  it("Telnyx cut the gap out: the splice point is stored, position estimated", async () => {
    const s = await paused();
    await resume(s.a, s.call);
    await settle();
    const { at } = await placePause(8, 18);
    await endAndImport(audio(20, []), at, 30);
    // The splice sits where the pause took effect: half-way between its sending and the read that proved it (8.05 s).
    expect(await pauses()).toEqual([expect.objectContaining({ id: s.pauseId, foundInFile: "estimated", fileFromMs: 8_050, fileToMs: 8_050 })]);
    expect((await db.select().from(recordingSegments))[0].importState).toBe("imported");
  });

  it("red: the gap is not in the file — the segment is quarantined (managers only) and the lead alerted", async () => {
    const s = await paused();
    await resume(s.a, s.call);
    await settle();
    const { at } = await placePause(8, 18);
    await endAndImport(audio(30, []), at, 30); // recorded straight through the pause
    const [seg] = await db.select().from(recordingSegments);
    expect(seg.importState).toBe("quarantined");
    expect(seg.storageKey).toBeTruthy(); // kept, never deleted
    expect(await pauses()).toEqual([expect.objectContaining({ foundInFile: "not-found" })]);
    expect((await events("alert.raised")).filter(p => p.kind === "recording_pause_gap_not_found")).toEqual([expect.objectContaining({ segmentId: seg.id })]);
    expect((await listAlerts()).alerts.find(a => a.kind === "recording_pause_gap_not_found")?.tone).toBe("urgent");
    // Admins only: the agent and a lead cannot hear it; an admin can.
    expect(await recordingFile({ id: s.a.userId, role: "agent" }, seg.id)).toBeNull();
    expect(await recordingFile({ id: s.a.userId, role: "agent", teamLead: true }, seg.id)).toBeNull();
    expect(await recordingFile({ id: "usr_adminxxxxxxxxxxx", role: "admin" }, seg.id)).toBe(seg.storageKey);
  });

  it("an unverified pause whose gap is in the file still imports, its offsets stored — and stays out of AI (judged elsewhere)", async () => {
    const s = await onCall();
    world.mode["record-pause"] = "applied-5xx";
    await pause(s.a, s.call);
    await settle();
    await agePauses(PAUSE_CONFIRM_SECONDS + 1);
    await sweepRecordingPauses(worker.engine);
    expect((await pauses())[0].verification).toBe("unverified");
    const { at } = await placePause(8, null, false);
    await endAndImport(audio(20, [[8, 20]]), at, 20);
    expect(await pauses()).toEqual([expect.objectContaining({ verification: "unverified", foundInFile: "found" })]);
  });
});

// ------------------------------------------------------------------ crash cells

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
const CELLS: Record<string, { kind: string; effect: EffectKind; status: string; arrange(): Promise<Paused | OnCall & { pauseId?: string }> }> = {
  pause: { kind: "recording.pause", effect: "record-pause", status: "paused",
    async arrange() { const s = await onCall(); await pause(s.a, s.call); return s; } },
  resume: { kind: "recording.resume", effect: "record-resume", status: "in-progress",
    async arrange() { const s = await paused(); await resume(s.a, s.call); return s; } },
};
// No "after-response" point: a client that swallows the provider's answer and never returns is, to the dispatcher, the same
// as "at-provider, applied-stall" (an applied request it never hears back from), so that cell is the one run.
const POINTS: Array<{ point: Point; mode: EffectMode; applied: boolean }> = [
  { point: "before-send", mode: "apply", applied: false },
  { point: "at-provider", mode: "stall", applied: false },
  { point: "at-provider", mode: "applied-stall", applied: true },
];
const RUNS = Object.keys(CELLS).flatMap(name => POINTS.map(p => ({ name, ...p })));

describe.sequential("recording pause crash cells — the executor dies mid-dispatch", () => {
  it.each(RUNS)("$name: dies $point (provider: $mode)", async ({ name, point, mode, applied }) => {
    const c = CELLS[name];
    const s = await c.arrange() as OnCall;
    const pending = (await byKind(c.kind)).filter(x => x.state === "pending").at(-1)!;
    expect(pending).toBeTruthy();
    const sentBefore = effects(c.effect).length;
    world.mode[c.effect] = mode;
    const dying = dyingApi(api(), (method, p, form) => method === "POST" && /\/Recordings\/[^/]+\.json$/.test(p) && form?.Status === c.status, point);
    void dispatchRecordingPauses(worker.engine, worker.gate, mutationsOf(dying.api).setRecordingPaused, readsOf(dying.api));
    await dying.died;
    expect(effects(c.effect).length - sentBefore).toBe(point === "before-send" ? 0 : 1);
    const successor = await takeover();
    expect((await db.select().from(executorInventories).where(eq(executorInventories.outcome, "completed")))[0]).toBeTruthy();
    world.mode = {};
    await dispatchRecordingPauses(worker.engine, successor.gate, mutationsOf(api()).setRecordingPaused, reads());
    await readRecordingPauses(worker.engine, successor.next, reads());
    // Never sent twice.
    expect(effects(c.effect).length - sentBefore).toBe(point === "before-send" ? 0 : 1);
    const subs = await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, pending.id));
    const final = (await db.select().from(commands).where(eq(commands.id, pending.id)))[0];
    if (point === "before-send") {
      // The submission was prepared (the fence passed) but nothing left: uncertain, never re-sent.
      expect(subs).toHaveLength(1);
    }
    if (applied) expect(final.state).toBe("accepted");
    else expect(["uncertain", "unresolved"]).toContain(final.state);
    const view = await readRecordingView(s.a.userId, s.a.agentSessionId);
    if (name === "pause") {
      // Paused only on a read that proves it; otherwise never shown paused.
      expect(view?.pause?.state).toBe(applied ? "paused" : "pausing");
      expect(providerRecording()?.status).toBe(applied ? "paused" : "in-progress");
    } else {
      expect(view?.pause ?? null).toEqual(applied ? null : expect.objectContaining({ state: "resuming" }));
      expect(providerRecording()?.status).toBe(applied ? "in-progress" : "paused");
    }
    await sweepDeadlines(worker.engine);
  });
});

// ------------------------------------------------------------------ review 5d fixes (`EC-build/5d-recording-pause/REVIEW.md`): red first

describe("review C1: a pause the provider undid stays marked, and its recording is held for review", () => {
  it("Pause again never clears 'undone'; the import measures from the FIRST confirmation and quarantines the segment; AI and agents never get it", async () => {
    const s = await paused();                                    // A: sent, read back paused → verified
    providerRecording()!.status = "in-progress";                  // the provider records again (a hold? a late Resume?)
    await sql`UPDATE recording_pauses SET last_read_at = clock_timestamp() - interval '10 seconds'`;
    await readRecordingPauses(worker.engine, worker.executor, reads());
    expect(await pause(s.a, s.call)).toEqual({ status: "accepted", pauseId: s.pauseId }); // Pause again (the re-pause is already asked)
    await settle();
    expect((await pauses())[0]).toMatchObject({ verification: "verified", undoneAt: expect.any(Date) });
    await resume(s.a, s.call);
    await settle();
    expect((await pauses())[0]).toMatchObject({ closeReason: "resumed", undoneAt: expect.any(Date) });
    // Our clock: A sent at 10 s and first read back at 10.5 s; the provider recorded again from 25 s; the re-pause was read
    // back at 30.5 s; Resume sent at 50 s; the call ends at 60 s.
    const anchor = new Date(Date.now() - 70_000), at = (x: number) => new Date(anchor.getTime() + x * 1000), ts = (x: number) => at(x).toISOString();
    const [a, b] = await byKind("recording.pause");
    await sql`UPDATE recording_segments SET capture_started_at = ${anchor.toISOString()}::timestamptz`;
    await sql`UPDATE command_submissions SET pre_send_at = ${ts(10)}::timestamptz WHERE command_id = ${a.id}`;
    await sql`UPDATE command_submissions SET pre_send_at = ${ts(30)}::timestamptz WHERE command_id = ${b.id}`;
    await sql`UPDATE command_submissions SET pre_send_at = ${ts(50)}::timestamptz WHERE command_id IN (SELECT id FROM commands WHERE desired_effect->>'kind' = 'recording.resume')`;
    await sql`UPDATE recording_pauses SET pause_requested_at = ${ts(9.9)}::timestamptz, first_confirmed_at = ${ts(10.5)}::timestamptz,
      pause_confirmed_at = ${ts(30.5)}::timestamptz, resume_requested_at = ${ts(49.9)}::timestamptz, resume_confirmed_at = ${ts(50.2)}::timestamptz,
      closed_at = ${ts(50.2)}::timestamptz`;
    // The file: silent while really paused (10–25, 30–50); the caller's and agent's tones everywhere else, 25–30 included.
    await endAndImport(audio(60, [[10, 25], [30, 50]]), at, 60);
    const [seg] = await db.select().from(recordingSegments);
    expect(seg.importState).toBe("quarantined");
    expect((await pauses())[0]).toMatchObject({ foundInFile: "not-found" });
    expect(await pauseFacts(db, s.call.interactionId)).toMatchObject({ unverified: 1 });
    expect(await recordingFile({ id: s.a.userId, role: "agent" }, seg.id)).toBeNull();
    expect(await recordingFile({ id: "usr_adminxxxxxxxxxxx", role: "admin" }, seg.id)).toBe(seg.storageKey);
    expect((await events("alert.raised")).filter(p => p.kind === "recording_pause_gap_not_found")).toHaveLength(1);
  });

  it("a pause verified once is measured from that first read: a later re-pause's read never shortens what must be silent", async () => {
    const s = await paused();
    await resume(s.a, s.call);
    await settle();
    const { at } = await placePause(8, 18);
    // A second confirmation (from a re-pause) at 15 s must not let 8–15 s go unchecked: the file records 9–14 s.
    await sql`UPDATE recording_pauses SET pause_confirmed_at = ${at(15).toISOString()}::timestamptz`;
    await endAndImport(audio(30, [[8, 9], [14, 18]]), at, 30);
    expect((await db.select().from(recordingSegments))[0].importState).toBe("quarantined");
  });
});

describe("review ruling: the automatic re-pause after a pause is undone", () => {
  it("is capped at 3 a pause: then the lead is alerted it is capped, nothing more is asked, and the alarm stays", async () => {
    const s = await paused();
    for (let i = 1; i <= AUTO_REPAUSE_CAP + 1; i++) {
      providerRecording()!.status = "in-progress";
      await sql`UPDATE recording_pauses SET last_read_at = clock_timestamp() - interval '10 seconds'`;
      await readRecordingPauses(worker.engine, worker.executor, reads());
      await settle();
    }
    expect((await byKind("recording.pause"))).toHaveLength(1 + AUTO_REPAUSE_CAP);
    const undone = (await events("alert.raised")).filter(p => p.kind === "recording_pause_undone");
    expect(undone).toHaveLength(AUTO_REPAUSE_CAP + 1);
    expect(undone.at(-1)).toMatchObject({ capped: true, autoRepause: null });
    expect(providerRecording()?.status).toBe("in-progress");
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "unverified", undone: true, autoRepauses: AUTO_REPAUSE_CAP } });
  });
});

describe("review C2: never 'not recorded' from our own unknown", () => {
  it("Telnyx is recording but its in-progress callback is late: the call's recording is 'unknown' (never not-recording), and a read settles it", async () => {
    await staffTenant("tnt_tx");
    world.addCall(TX.call);
    const res = await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()));
    const doc = await res.text();
    const call = { mediaSessionId: /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(doc)![1], legId: /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)![1], interactionId: "" };
    world.setFriendly(call.mediaSessionId); world.join(TX.call, call.legId);
    await conference("participant-join", { FriendlyName: call.mediaSessionId, ParticipantLabel: call.legId });
    await dispatchRecordingStarts(worker.engine, worker.gate, mutationsOf(api()).startRecording);
    world.drainCallbacks();                                       // the in-progress webhook is late (here: lost)
    expect(providerRecording()?.status).toBe("in-progress");
    expect((await db.select().from(recordings))[0].state).toBe("planned");
    call.interactionId = (await listOffers("tnt_tx"))[0].interactionId;
    const a = await agent();
    await joins(a, call, A_CALL);
    expect(await readRecordingView(a.userId, a.agentSessionId)).toEqual({ pausable: "unknown", pause: null });
    expect(await pause(a, call)).toEqual({ status: "refused", reason: "recording_unknown" });
    // The read pass reads a recording whose start went out a few seconds ago and has not been heard of since.
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '3 seconds', dispatched_at = dispatched_at - interval '3 seconds'`;
    await readRecordingPauses(worker.engine, worker.executor, reads());
    expect((await db.select().from(recordings))[0].state).toBe("capturing");
    expect(await readRecordingView(a.userId, a.agentSessionId)).toEqual({ pausable: "yes", pause: null });
    expect(await pause(a, call)).toMatchObject({ status: "accepted" });
  });

  it("a recording that failed to start is not-recording (proof)", async () => {
    const s = await onCall();
    await sql`UPDATE recordings SET state = 'failed'`;
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toEqual({ pausable: "not-recording", pause: null });
  });
});

describe("review I1: never a dead end at 'Resuming…'", () => {
  it("a Resume Telnyx never applied: Resume again sends a new one (past the stuck one), and it closes the pause", async () => {
    const s = await paused();
    world.mode["record-resume"] = "unapplied-5xx";
    expect(await resume(s.a, s.call)).toMatchObject({ status: "accepted" });
    await settle();
    world.mode = {};
    expect((await resumeCommands())[0].state).toBe("uncertain");
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "resuming", resumeStuck: true } });
    expect(await resume(s.a, s.call)).toMatchObject({ status: "accepted" });
    expect(await resumeCommands()).toHaveLength(2);
    await settle();
    expect(effects("record-resume")).toHaveLength(2);
    expect(providerRecording()?.status).toBe("in-progress");
    expect(await pauses()).toEqual([expect.objectContaining({ closeReason: "resumed", undoneAt: null })]);
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toEqual({ pausable: "yes", pause: null });
  });

  it("Pause while 'Resuming…' (the Resume sent, unconfirmed) asks to pause again, past it", async () => {
    const s = await paused();
    world.mode["record-resume"] = "unapplied-5xx";
    await resume(s.a, s.call);
    await settle();
    world.mode = {};
    expect(await pause(s.a, s.call)).toEqual({ status: "accepted", pauseId: s.pauseId });
    expect((await byKind("recording.pause")).map(c => c.state)).toEqual(["accepted", "pending"]);
  });
});

describe("review M1: the fence refuses a pause the line cannot prove", () => {
  it("a pause decided under the test seam is never sent once the seam is gone", async () => {
    const s = await onCall();
    await pause(s.a, s.call);
    configureRecordingPause({ assumeProven: false });
    await settle();
    expect(effects("record-pause")).toEqual([]);
    expect((await byKind("recording.pause"))[0].state).toBe("pending");
  });
});

describe("review I5: held-for-review audio is not kept forever, and a manager can release it", () => {
  async function quarantined() {
    const s = await paused();
    await resume(s.a, s.call);
    await settle();
    const { at } = await placePause(8, 18);
    const dir = await endAndImport(audio(30, []), at, 30);
    const [seg] = await db.select().from(recordingSegments);
    expect(seg.importState).toBe("quarantined");
    return { s, seg, dir };
  }

  it("retention deletes a quarantined segment on its clock, and Telnyx's copy is deleted after our verified import", async () => {
    const { seg, dir } = await quarantined();
    const deleteRecording = vi.fn(async () => "deleted" as const);
    const provider = await deleteProviderCopies(worker.engine, { deleteRecording, storageDir: dir });
    expect(deleteRecording).toHaveBeenCalledTimes(1);
    expect(provider).toMatchObject({ deleted: 1 });
    await sql`UPDATE recording_segments SET created_at = created_at - interval '3650 days'`;
    const report = await sweepRecordingRetention(worker.engine, { storageDir: dir });
    expect(report.deleted).toBe(1);
    const [after] = await db.select().from(recordingSegments).where(eq(recordingSegments.id, seg.id));
    expect(after).toMatchObject({ storageKey: null, deletedReason: "retention" });
  });

  it("Release from review: a manager's session and a reason, never a re-auth; access-logged; normal access after; never to AI", async () => {
    const { s, seg } = await quarantined();
    await db.insert(users).values({ id: "usr_adminxxxxxxxxxxx", email: "admin@example.com", name: "Ada", role: "admin" });
    const post = (body: unknown) => releaseRoute.POST(new Request(`${e.BASE_URL}/api/admin/recordings/${seg.id}/release`, { method: "POST",
      headers: { "content-type": "application/json", origin: e.BASE_URL }, body: JSON.stringify(body) }), { params: Promise.resolve({ segmentId: seg.id }) });
    auth.token = (await createSession(db, s.a.userId, {})).token;
    expect((await post({ reason: "Listened: no card details" })).status).toBe(403);   // an agent cannot release
    auth.token = (await createSession(db, "usr_adminxxxxxxxxxxx", {})).token;         // an admin with no password
    expect((await post({ reason: "  " })).status).toBe(400);                         // a reason is required
    const ok = await post({ reason: "Listened: no card details" });
    expect(ok.status).toBe(200);
    const [after] = await db.select().from(recordingSegments).where(eq(recordingSegments.id, seg.id));
    expect(after).toMatchObject({ importState: "imported", releasedBy: "usr_adminxxxxxxxxxxx", releaseReason: "Listened: no card details", releasedAt: expect.any(Date) });
    const [logged] = await sql<{ action: string; subject: string }[]>`SELECT action, subject FROM access_log WHERE action = 'admin.recording.release'`;
    expect(logged).toEqual({ action: "admin.recording.release", subject: `recording:${seg.id}` });
    expect(await recordingFile({ id: s.a.userId, role: "agent" }, seg.id)).toBe(after.storageKey);
    expect(await pauseFacts(db, s.call.interactionId)).toMatchObject({ notPlaced: 1 });  // its pause is still not placed: AI stays out
    expect((await post({ reason: "again" })).status).toBe(409);                      // only a quarantined segment
  });

  /** Review 7c: a held segment released by an admin, AI and summaries on. */
  async function released() {
    const { seg } = await quarantined();
    await db.insert(users).values({ id: "usr_adminxxxxxxxxxxx", email: "admin@example.com", name: "Ada", role: "admin" });
    auth.token = (await createSession(db, "usr_adminxxxxxxxxxxx", {})).token;
    const [t] = await sql<{ tenant_id: string }[]>`SELECT i.tenant_id FROM recording_segments s JOIN recordings r ON r.id = s.recording_id JOIN interactions i ON i.id = r.interaction_id WHERE s.id = ${seg.id}`;
    await sql`INSERT INTO ai_policies (tenant_id, transcribe, summarise) VALUES (${t.tenant_id}, true, true) ON CONFLICT (tenant_id) DO UPDATE SET transcribe = true, summarise = true`;
    const res = await releaseRoute.POST(new Request(`${e.BASE_URL}/api/admin/recordings/${seg.id}/release`, { method: "POST",
      headers: { "content-type": "application/json", origin: e.BASE_URL }, body: JSON.stringify({ reason: "Listened" }) }), { params: Promise.resolve({ segmentId: seg.id }) });
    expect(res.status).toBe(200);
    return seg;
  }

  it("review 7c RV-H1 and M-5: released with AI and summaries on, it is still never sent to AI and the hourly backfill queues nothing, whatever its pause state; a cross-origin POST is refused", async () => {
    const seg = await released();
    const { judge, configureAiGate } = await import("@/lib/ai/facts");
    const { backfill } = await import("@/lib/ai/jobs");
    configureAiGate({ CAPE_PROVIDER_RECORDING_DELETE: "off", BACKUP_RCLONE_REMOTE: undefined, CAPE_VOICE_DRIVER: "telnyx" } as never);
    try {
      expect((await judge(db, seg.id))?.verdict).toEqual({ eligible: false, reason: "held_for_review" });
      await backfill();
      const [jobs] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM job_outbox WHERE kind LIKE 'ai.%' AND payload->>'segmentId' = ${seg.id}`;
      expect(jobs.n).toBe(0);
      // CSRF: refused before anything else, even for an admin.
      const cross = await releaseRoute.POST(new Request(`${e.BASE_URL}/api/admin/recordings/${seg.id}/release`, { method: "POST",
        headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ reason: "x" }) }), { params: Promise.resolve({ segmentId: seg.id }) });
      expect(cross.status).toBe(403);
      // M-5, what a future pause clean-up could do: the pause stops counting, so the indirect guard (`pause_not_found`) is
      // gone, and the release alone still keeps it from AI.
      await sql`UPDATE recording_pauses SET withdrawn = true`;
      const [r] = await sql<{ interaction_id: string }[]>`SELECT r.interaction_id FROM recordings r JOIN recording_segments s ON s.recording_id = r.id WHERE s.id = ${seg.id}`;
      expect(await pauseFacts(db, r.interaction_id)).toEqual({ placed: 0, unverified: 0, notPlaced: 0 });
      expect((await judge(db, seg.id))?.verdict).toEqual({ eligible: false, reason: "held_for_review" });
    } finally { configureAiGate(null); }
  });
});

// ------------------------------------------------------------------ re-review 5d (REVIEW-2): red first
describe("re-review I-1: an undo is counted once per recorded stretch, and the capped alert is raised once", () => {
  const undoneAlerts = async () => (await events("alert.raised")).filter(p => p.kind === "recording_pause_undone");
  const readAgain = async () => { await sql`UPDATE recording_pauses SET last_read_at = clock_timestamp() - interval '10 seconds'`;
    await readRecordingPauses(worker.engine, worker.executor, reads()); };
  async function atCap() {
    const s = await paused();
    for (let i = 1; i <= AUTO_REPAUSE_CAP + 1; i++) { providerRecording()!.status = "in-progress"; await readAgain(); await settle(); }
    expect(await byKind("recording.pause")).toHaveLength(1 + AUTO_REPAUSE_CAP);
    return s;
  }

  it("RV2-N1 inverted: 70 reads past the cap of a pause still recording raise no more alerts; the alarm and the lead's other alerts stay", async () => {
    const s = await atCap();
    const before = await undoneAlerts();
    expect(before.filter(p => p.capped)).toHaveLength(1);
    for (let i = 0; i < 70; i++) await readAgain();
    expect(await undoneAlerts()).toHaveLength(before.length);
    expect((await pauses())[0]).toMatchObject({ undoneCount: AUTO_REPAUSE_CAP + 1, autoRepauses: AUTO_REPAUSE_CAP, verification: "unverified" });
    expect((await events("recording.pause_undone"))).toHaveLength(AUTO_REPAUSE_CAP + 1);
    expect((await listAlerts()).alerts.some(a => a.kind === "recording_pause_unverified")).toBe(true);
    expect(await readRecordingView(s.a.userId, s.a.agentSessionId)).toMatchObject({ pause: { state: "unverified", undone: true } });
    expect(await byKind("recording.pause")).toHaveLength(1 + AUTO_REPAUSE_CAP);
  });
});

describe("re-review M-1: the undone alert says whether Cape paused again, and why not", () => {
  it("capped: 'stopped re-pausing it after 3 tries'", () => {
    expect(describeAlert({ kind: "recording_pause_undone", autoRepause: null, notRepaused: "capped", capped: true }, "Ann").detail).toMatch(/^Cape stopped re-pausing it after 3 tries/);
    // An older payload with no reason never claims a re-pause.
    expect(describeAlert({ kind: "recording_pause_undone", autoRepause: null }, "Ann").detail).not.toMatch(/paused it again on its own/);
  });
});

describe("re-review M-2: a recording held because the call recorded during a pause says so — apart from a gap not found", () => {
  /** C1's file: the provider recorded 25–30 s inside the pause; held for review. */
  async function undoneImported() {
    const s = await paused();
    providerRecording()!.status = "in-progress";
    await sql`UPDATE recording_pauses SET last_read_at = clock_timestamp() - interval '10 seconds'`;
    await readRecordingPauses(worker.engine, worker.executor, reads());
    await settle();
    await resume(s.a, s.call);
    await settle();
    const anchor = new Date(Date.now() - 70_000), at = (x: number) => new Date(anchor.getTime() + x * 1000), ts = (x: number) => at(x).toISOString();
    const [a, b] = await byKind("recording.pause");
    await sql`UPDATE recording_segments SET capture_started_at = ${anchor.toISOString()}::timestamptz`;
    await sql`UPDATE command_submissions SET pre_send_at = ${ts(10)}::timestamptz WHERE command_id = ${a.id}`;
    await sql`UPDATE command_submissions SET pre_send_at = ${ts(30)}::timestamptz WHERE command_id = ${b.id}`;
    await sql`UPDATE command_submissions SET pre_send_at = ${ts(50)}::timestamptz WHERE command_id IN (SELECT id FROM commands WHERE desired_effect->>'kind' = 'recording.resume')`;
    await sql`UPDATE recording_pauses SET pause_requested_at = ${ts(9.9)}::timestamptz, first_confirmed_at = ${ts(10.5)}::timestamptz,
      pause_confirmed_at = ${ts(30.5)}::timestamptz, resume_requested_at = ${ts(49.9)}::timestamptz, resume_confirmed_at = ${ts(50.2)}::timestamptz,
      closed_at = ${ts(50.2)}::timestamptz`;
    const dir = await endAndImport(audio(60, [[10, 25], [30, 50]]), at, 60);
    const [seg] = await db.select().from(recordingSegments);
    expect(seg.importState).toBe("quarantined");
    return { s, seg, dir };
  }

  it("the span carries `undone`, the gap-not-found alert names it and says the call recorded during the pause; Release from review logs it too", async () => {
    const { s, seg } = await undoneImported();
    const [span] = await pauseSpansOf(s.call.interactionId);
    expect(span).toMatchObject({ id: s.pauseId, position: "not-found", undone: true });
    const [raised] = (await events("alert.raised")).filter(p => p.kind === "recording_pause_gap_not_found");
    expect(raised).toMatchObject({ missing: [s.pauseId], undone: [s.pauseId] });
    expect(describeAlert(raised, null).title).toBe("A call recorded during a sensitive-details pause");
    await db.insert(users).values({ id: "usr_adminxxxxxxxxxxx", email: "admin@example.com", name: "Ada", role: "admin" });
    const session = await createSession(db, "usr_adminxxxxxxxxxxx", {});
    auth.token = session.token;
    const res = await releaseRoute.POST(new Request(`${e.BASE_URL}/api/admin/recordings/${seg.id}/release`, { method: "POST",
      headers: { "content-type": "application/json", origin: e.BASE_URL }, body: JSON.stringify({ reason: "Listened: the stretch has no card details" }) }),
      { params: Promise.resolve({ segmentId: seg.id }) });
    expect(res.status).toBe(200);
    const [logged] = await sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM access_log WHERE action = 'admin.recording.release'`;
    expect(logged.detail).toMatchObject({ from: "quarantined", to: "imported", undone: true });
  });

  it("a pause only not found is not `undone`, and its alert keeps its own words", async () => {
    const s = await paused();
    await resume(s.a, s.call);
    await settle();
    const { at } = await placePause(8, 18);
    await endAndImport(audio(30, []), at, 30);
    const [span] = await pauseSpansOf(s.call.interactionId);
    expect(span).toMatchObject({ position: "not-found", undone: false });
    const [raised] = (await events("alert.raised")).filter(p => p.kind === "recording_pause_gap_not_found");
    expect(raised).toMatchObject({ undone: [] });
    expect(describeAlert(raised, null).title).toBe("A paused stretch couldn't be found in a recording");
  });
});
