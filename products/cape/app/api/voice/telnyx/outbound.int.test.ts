import { after } from "next/server";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { admissions, callEvents, interactions, joinTokens, legs, mediaSessions } from "@/lib/db/schema/engine";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { commands, commandSubmissions, operations } from "@/lib/db/schema/executor";
import { holdSpans } from "@/lib/db/schema/hold-transfer";
import { callerNumbers, queueVisits } from "@/lib/db/schema/never-stranded";
import { adapterBindings } from "@/lib/db/schema/observations";
import { callAdmissions, outboundAttempts } from "@/lib/db/schema/outbound";
import { recordings } from "@/lib/db/schema/recordings";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { knownCustomers } from "@/lib/test/outbound";
import { staffTenant } from "@/lib/test/staff";
import { startTelnyxWorld, type Callback, type TelnyxWorld } from "@/lib/test/telnyx-world";
import { telnyxRequest } from "@/lib/test/telnyx";
import { agentLegInstruction, conferenceEvent, inboundInstruction, TX, TX_AGENT } from "@/lib/test/telnyx-fixtures";
import { acquireEngineLease } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate, type ExecutorLease } from "@/lib/executor/lease";
import { testIdentity } from "@/lib/test/worker";
import { agentJoinService, decisionService, deviceTokenService, menuService } from "@/lib/worker/service";
import { planAgentJoin, planInboundCall, planMenuChoice } from "@/lib/voice/inbound";
import { configureVoicemail } from "@/lib/engine/voicemail";
import { claimSession, hangUp } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { holdCall } from "@/lib/engine/hold";
import { applyPendingRecordingStatuses, ensureProfileB } from "@/lib/engine/recording";
import { configureOutbound, dialDecision, sweepOutbound } from "@/lib/engine/outbound";
import { offeredOrOwnCall } from "@/lib/agent/session";
import { callerHistory } from "@/lib/calls/caller-history";
import { dispatchCleanup, dispatchHolds, dispatchOriginations, dispatchRecordingStarts } from "@/lib/executor/cleanup";
import { reconcileUncertain } from "@/lib/executor/reconcile";
import { normalizePendingCallStatus } from "@/lib/driver/intake/call-status";
import { normalizePendingConference } from "@/lib/driver/intake/conference";
import { telnyxApi } from "@/lib/driver/telnyx/api";
import { telnyxDeviceCredentials } from "@/lib/driver/telnyx/device";
import { telnyxMutations } from "@/lib/driver/telnyx/executor";
import { telnyxCallStatusReader, telnyxConferenceReader } from "@/lib/driver/telnyx/fields";
import { telnyxReads } from "@/lib/driver/telnyx/reads";
import * as incoming from "./incoming/route";
import * as agentJoin from "./agent-join/route";
import * as conferenceStatus from "./conference-status/route";
import * as callStatusRoute from "./call-status/route";
import * as recordingStatusRoute from "./recording-status/route";

/**
 * Plan 03 P1, reproduce-first: an outbound call on TeXML, against the stateful fake of the Telnyx API
 * (`lib/test/telnyx-world.ts`), every callback signed as Telnyx signs.
 *
 * The model (plan 03 §3): the dial decision commits the interaction, the agent's own room (`outbound-prejoin`),
 * the attempt, the decision-phase admission and a join token — and nothing chargeable. The agent's join
 * confirmed in that room commits the customer leg and ONE `participant.originate` (generative-chargeable, sent
 * once), after admission runs again. The executor's fence runs admission a third time. Answer is the call-status
 * `answered`, never the conference join; it promotes the room to `main-customer` and starts profile B.
 */
const saved = vi.hoisted(() => {
  const keep = { CAPE_VOICE_DRIVER: process.env.CAPE_VOICE_DRIVER, TELNYX_ACCOUNT_SID: process.env.TELNYX_ACCOUNT_SID };
  process.env.CAPE_VOICE_DRIVER = "telnyx";
  process.env.TELNYX_ACCOUNT_SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"; // = TX.account
  return keep;
});
vi.mock("@/lib/voice/inbound", () => ({ planInboundCall: vi.fn(), planAgentJoin: vi.fn(), planMenuChoice: vi.fn(), reportInboundDelivery: vi.fn() }));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));

const e = env();
const KEY = "cape-integration-test-telnyx-key";
const T = `/v2/texml/Accounts/${TX.account}`;
/** An SA mobile, typed as an agent would. */
const TYPED = "082 123 4567", CALLEE = "+27821234567";
let world: TelnyxWorld;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: ExecutorLease; gate: ExecutorGate };
let credentials: ReturnType<typeof telnyxDeviceCredentials>;
const AGENT_JOIN_URL = `${e.BASE_URL}/api/voice/telnyx/agent-join`;

beforeAll(async () => { world = await startTelnyxWorld(); });
afterAll(async () => {
  await world.close();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); world.reset();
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
  const menu = menuService(engine, executor, config);
  vi.mocked(planMenuChoice).mockImplementation(inboxId => gate.run(() => menu(inboxId)));
  vi.mocked(after).mockImplementation(() => {});
  configureVoicemail(e.BASE_URL);
  configureOutbound({ on: true, selfDialE164: null });
  await db.insert(tenants).values({ id: "tnt_tx", name: "Codefox" });
  await db.insert(clients).values({ id: "cli_tx", tenantId: "tnt_tx", name: "Codefox" });
  await db.insert(numbers).values({ id: "num_tx", e164: TX.number, tenantId: "tnt_tx", clientId: "cli_tx", label: "Telnyx line", driver: "telnyx" });
  await db.insert(calendars).values({ id: "cal_tx", tenantId: "tnt_tx", name: "Codefox", timeZone: "Africa/Johannesburg",
    weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" });
  const [today] = await sql<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS d`;
  await db.insert(calendarDays).values({ id: "cdy_force", calendarId: "cal_tx", date: today.d, kind: "open", reason: "test" });
  // Stage 3c review I1: the numbers these tests dial are known customers, so a Service call's basis holds.
  // The self-dial test number too (on the spike it rings the line every run: a call in within 90 days).
  await knownCustomers("tnt_tx", "cli_tx", ["+27821234567", "+27831234567", "+27215550100", "+27215550101", TX.number]);
});
afterEach(() => { configureOutbound({ on: false, selfDialE164: null }); world.release(); });

const api = () => telnyxApi({ apiKey: KEY, base: world.url });
const mutations = () => telnyxMutations(api(), TX.account, e.BASE_URL);
const reads = () => telnyxReads(api(), TX.account, TX.app, TX_AGENT.connection);
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(x => x.payload);
const byKind = async (kind: string) => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === kind)
  .sort((a, b) => Number(a.decisionSeq - b.decisionSeq) || a.decisionOrdinal - b.decisionOrdinal);
const originates = () => world.effects.filter(x => x.kind === "originate");
const attempt = async () => (await db.select().from(outboundAttempts))[0];
const rows = async () => db.select().from(callAdmissions).orderBy(callAdmissions.evaluatedAt);

async function applyBuffered() {
  await normalizePendingConference(telnyxConferenceReader([TX.app, TX_AGENT.connection]));
  await normalizePendingCallStatus(telnyxCallStatusReader([TX.app, TX_AGENT.connection]));
  await correlateInbox(worker.engine);
  await applyPendingRecordingStatuses(worker.engine);
}
async function deliver(callbacks: Callback[] = world.drainCallbacks()) {
  for (const cb of callbacks) {
    const route = cb.route === "call-status" ? callStatusRoute : cb.route === "conference-status" ? conferenceStatus : recordingStatusRoute;
    const res = await route.POST(telnyxRequest(`/api/voice/telnyx/${cb.route}${cb.query ? `?${cb.query}` : ""}`, cb.fields));
    expect(res.status).toBe(204);
  }
  await correlateInbox(worker.engine);
}

async function agent(email = "ann@example.com") {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name: email.split("@")[0] });
  return { userId: id, ...await claimSession(worker.engine, id, null) };
}
type Agent = Awaited<ReturnType<typeof agent>>;
async function dials(who: Agent, to = TYPED) {
  const r = await dialDecision(worker.engine, { ...who, to, purpose: "service", source: "dialpad" });
  if (r.status !== "dialling") throw new Error(`${r.reason}:${r.detail ?? ""}`);
  return r;
}
type Dial = Awaited<ReturnType<typeof dials>>;
const joinedCallback = (callSid: string, legId: string, mediaSessionId: string, seq: string, connection = TX.app): Callback => ({ route: "conference-status",
  fields: conferenceEvent("participant-join", { CallSid: callSid, CallSidLegacy: callSid, ConnectionId: connection, FriendlyName: mediaSessionId,
    ParticipantLabel: legId, SequenceNumber: seq }) });
const leftCallback = (callSid: string, legId: string, mediaSessionId: string, seq: string, connection = TX.app): Callback => ({ route: "conference-status",
  fields: conferenceEvent("participant-leave", { CallSid: callSid, CallSidLegacy: callSid, ConnectionId: connection, FriendlyName: mediaSessionId,
    ParticipantLabel: legId, SequenceNumber: seq }) });
let agentDoc = "";
/** The agent's browser leg: the console connects with the dial's join token, exactly as on an accept; its join is reported unless `report` is false. */
async function agentJoins(who: Agent, dial: Dial, report = true, callSid = TX_AGENT.call) {
  const token = await deviceTokenService(credentials)({ ...who });
  if (token.status !== "issued") throw new Error(token.reason);
  world.addCall(callSid, { connection: TX_AGENT.connection, to: "cape-agent-join", from: token.identity });
  const res = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(token.identity, dial.joinToken,
    { CallSid: callSid, CallSidLegacy: callSid })));
  expect(res.status).toBe(200);
  agentDoc = await res.text();
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(agentDoc)![1];
  const mediaSessionId = /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(agentDoc)![1];
  world.setFriendly(mediaSessionId);
  world.join(callSid, legId);
  if (report) await deliver([joinedCallback(callSid, legId, mediaSessionId, "1", TX_AGENT.connection)]);
  return { legId, mediaSessionId, callSid };
}
async function dispatch() { await dispatchOriginations(worker.engine, worker.gate, mutations().originateIntoSession); }
/** Ann has dialled and her browser is in the room; the customer leg is committed (and, unless `send` is false, sent). */
async function placed(send = true) {
  const a = await agent();
  const dial = await dials(a);
  const room = await agentJoins(a, dial);
  if (send) await dispatch();
  const customerLeg = (await db.select().from(legs).where(eq(legs.role, "customer")))[0]?.id ?? null;
  return { a, dial, room, customerLeg, customerSid: originates()[0]?.callSid ?? null };
}
/** A TeXML call-status callback for the customer's leg (FROM DOCS: `StatusCallbackEvent` ringing/answered/completed). */
let seq = 100;
function status(callSid: string, callStatus: string, over: Record<string, string> = {}): Callback {
  return { route: "call-status", fields: { AccountSid: TX.account, CallSid: callSid, CallSidLegacy: callSid, CallStatus: callStatus, ConnectionId: TX.app,
    From: TX.number, To: CALLEE, Direction: "outbound-api", SequenceNumber: String(seq++), Timestamp: new Date().toISOString().replace("T", " "), ...over } };
}
const answeredAt = () => new Date(Date.now() - 500).toISOString();

describe("the dial decision", () => {
  it("commits the interaction, the agent's room, the attempt, its admission and a join token — and no command", async () => {
    const a = await agent();
    const dial = await dials(a);
    expect(dial).toMatchObject({ status: "dialling", interactionId: expect.stringMatching(/^int_/), joinToken: expect.any(String), attemptId: expect.stringMatching(/^att_/) });
    expect(await db.select().from(commands)).toEqual([]);
    expect(world.effects).toEqual([]);
    const [i] = await db.select().from(interactions);
    expect(i).toMatchObject({ id: dial.interactionId, direction: "outbound", state: "live", numberId: "num_tx", clientId: "cli_tx" });
    expect(await db.select().from(mediaSessions)).toEqual([expect.objectContaining({ interactionId: i.id, kind: "outbound-prejoin", state: "open" })]);
    expect(await attempt()).toMatchObject({ interactionId: i.id, agentSessionId: a.agentSessionId, toE164: CALLEE, fromNumberId: "num_tx",
      purpose: "service", source: "dialpad", placement: "pending", legId: null, result: null });
    const [row] = await rows();
    expect(row).toMatchObject({ phase: "decision", verdict: "admitted", reasons: [], toE164: CALLEE, fromNumberId: "num_tx", purpose: "service" });
    expect((await attempt()).admissionId).toBe(row.id);
    // The other party, as stage 2a keeps a caller's: presented, scoped to the client, keyed.
    const [cn] = await db.select().from(callerNumbers);
    expect(cn).toMatchObject({ interactionId: i.id, numberClass: "presented", e164: CALLEE, clientId: "cli_tx" });
    expect(cn.numberKey).toBeTruthy();
    expect(await db.select().from(joinTokens)).toEqual([expect.objectContaining({ interactionId: i.id, agentSessionId: a.agentSessionId, usedAt: null })]);
    expect(await events("outbound.dial_committed")).toEqual([expect.objectContaining({ attemptId: dial.attemptId, numberId: "num_tx", purpose: "service", source: "dialpad" })]);
    // The console's caller history opens for the call she dialled while her browser is still joining it.
    expect(await offeredOrOwnCall("tnt_tx", a.userId, i.id)).toBe(true);
    expect(await offeredOrOwnCall("tnt_tx", "usr_somebodyelsexxxx", i.id)).toBe(false);
  });

  it("the other party is a caller number like any other, keyed as the next call in from it is; a dial never placed is no contact in its history", async () => {
    const a = await agent();
    const dial = await dials(a);
    // Plan 03 P2 (`dial-cancel`): Hang up before her line joined calls the dial off at once (it was `not_on_call`, left to the sweep).
    expect(await hangUp(worker.engine, { ...a, interactionId: dial.interactionId })).toEqual({ status: "ended" });
    await sql`UPDATE outbound_attempts SET created_at = created_at - interval '11 seconds'`;
    await sweepOutbound(worker.engine);
    // The same number calls the line.
    await staffTenant("tnt_tx");
    world.addCall(TX.call);
    expect((await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction({ From: CALLEE, CallerId: CALLEE })))).status).toBe(200);
    const [inbound] = await db.select().from(interactions).where(eq(interactions.direction, "inbound"));
    const [cnIn] = await db.select().from(callerNumbers).where(eq(callerNumbers.interactionId, inbound.id));
    const [cnOut] = await db.select().from(callerNumbers).where(eq(callerNumbers.interactionId, dial.interactionId));
    expect(cnIn.numberKey).toEqual(cnOut.numberKey);
    // Review 3a I4: this dial was never placed (her join never came), so it reached nobody. A placed call out is in the
    // history, marked outbound (`outbound-review.int.test.ts`).
    const history = await callerHistory({ id: a.userId, role: "agent" }, inbound.id, { limit: 5 });
    expect(history?.lookup).toBe("ok");
    expect(history?.recent).toEqual([]);
    expect(history?.totals.contacts).toBe(0);
  });

  it.each([
    ["not a number", "hello", "admission_refused", "invalid_number"],
    ["abroad (not on the outbound list)", "+33 6 12 34 56 78", "admission_refused", "country_not_allowed"],
    ["one of our own numbers", "021 555 0199", "admission_refused", "own_number"],
  ])("refuses %s, writing the refused evaluation and nothing else", async (_what, to, reason, detail) => {
    // A second number of ours, in South Africa (on the parked driver, so the dial pad's line is still the Telnyx one).
    await db.insert(numbers).values({ id: "num_za", e164: "+27215550199", tenantId: "tnt_tx", clientId: "cli_tx", label: "Cape Town", driver: "twilio" });
    const a = await agent();
    expect(await dialDecision(worker.engine, { ...a, to, purpose: "service", source: "dialpad" })).toEqual({ status: "refused", reason, detail });
    expect(await db.select().from(interactions)).toEqual([]);
    expect(await rows()).toEqual([expect.objectContaining({ phase: "decision", verdict: "refused", reasons: expect.arrayContaining([detail]), interactionId: null })]);
  });

  it("refuses with outbound off (unset = refused), a stale session, and an agent already busy", async () => {
    const a = await agent();
    configureOutbound({ on: false, selfDialE164: null });
    expect(await dialDecision(worker.engine, { ...a, to: TYPED, purpose: "service", source: "dialpad" })).toMatchObject({ status: "refused", reason: "outbound_off" });
    configureOutbound({ on: true, selfDialE164: null });
    expect(await dialDecision(worker.engine, { ...a, generation: a.generation + 1, to: TYPED, purpose: "service", source: "dialpad" })).toMatchObject({ status: "refused", reason: "stale_session" });
    await dials(a);
    expect(await dialDecision(worker.engine, { ...a, to: "0215550100", purpose: "service", source: "dialpad" })).toMatchObject({ status: "refused", reason: "busy" });
    expect(await rows()).toHaveLength(1);
  });

  it("bounds: a client with two outbound calls live refuses the third — at a live-call limit of 2 (review F4 I2: the client's own, Settings → Calling)", async () => {
    const a = await agent(), b = await agent("bea@example.com"), c = await agent("cat@example.com");
    await sql`INSERT INTO outbound_limits (client_id, tenant_id, live_calls, updated_by) SELECT 'cli_tx', 'tnt_tx', 2, id FROM users LIMIT 1`;
    await dials(a); await dials(b, "0215550100");
    expect(await dialDecision(worker.engine, { ...c, to: "0831234567", purpose: "service", source: "dialpad" })).toEqual({ status: "refused", reason: "bounds", detail: "concurrency" });
  });

  it("the self-dial test number passes only with CAPE_TEST_ONLY_SELF_DIAL_E164, and the row says so", async () => {
    const a = await agent();
    // Without it: a US number (not on the outbound list) and our own.
    expect(await dialDecision(worker.engine, { ...a, to: TX.number, purpose: "service", source: "dialpad" })).toMatchObject({ status: "refused", detail: "country_not_allowed" });
    // Review F4 M5 adds outside_callee_hours while it is night in the US (the test runs on the real clock): it is
    // there exactly when the row's own callee window says closed (final gate: this failed every US night).
    const [first] = await rows();
    const closed = (first.evidence as { calleeWindow?: { open: boolean } }).calleeWindow?.open === false;
    expect(first.reasons).toEqual(["country_not_allowed", "own_number", ...(closed ? ["outside_callee_hours"] : [])]);
    configureOutbound({ on: true, selfDialE164: TX.number });
    expect(await dialDecision(worker.engine, { ...a, to: TX.number, purpose: "service", source: "dialpad" })).toMatchObject({ status: "dialling" });
    expect((await rows())[1]).toMatchObject({ verdict: "admitted", evidence: { country: "US", testOnlySelfDial: true } });
  });
});

describe("the agent first, then the customer", () => {
  it("the agent's document starts her own room (CL-2); nothing is dialled until her join is confirmed", async () => {
    const a = await agent();
    const dial = await dials(a);
    await agentJoins(a, dial, false);
    expect(agentDoc).toContain('startConferenceOnEnter="true"');
    expect(agentDoc).toContain('endConferenceOnExit="false"');
    expect(await byKind("participant.originate")).toEqual([]);
  });

  it("her confirmed join commits exactly one origination, with the attempt, a fresh admission and the customer pre-admitted", async () => {
    const { dial, room, customerLeg } = await placed(false);
    const [cmd, ...more] = await byKind("participant.originate");
    expect(more).toEqual([]);
    const all = await rows();
    expect(all.map(r => [r.phase, r.verdict])).toEqual([["decision", "admitted"], ["decision", "admitted"]]);
    expect(all[1]).toMatchObject({ interactionId: dial.interactionId, attemptId: dial.attemptId });
    expect(cmd).toMatchObject({ state: "pending", attemptId: dial.attemptId, policyRef: all[1].id, effectClass: "generative-chargeable",
      desiredEffect: expect.objectContaining({ purpose: "outbound-customer", legId: customerLeg, mediaSessionId: room.mediaSessionId, to: CALLEE,
        from: TX.number, ringTimeoutSeconds: 25, maxSeconds: 3600, attemptId: dial.attemptId }) });
    expect((await db.select().from(legs).where(eq(legs.id, customerLeg!)))[0]).toMatchObject({ role: "customer", state: "pending", attemptId: dial.attemptId });
    expect((await db.select().from(admissions).where(eq(admissions.legId, customerLeg!)))[0]).toMatchObject({ role: "customer", state: "admitted" });
    expect(await attempt()).toMatchObject({ placement: "pending", legId: customerLeg });
    // Join callbacks repeat (OBS-24): a second delivery of the same join commits nothing more.
    await deliver([joinedCallback(TX_AGENT.call, room.legId, room.mediaSessionId, "1", TX_AGENT.connection)]);
    expect(await byKind("participant.originate")).toHaveLength(1);
  });

  it("dispatch sends one Participants create in the customer's form; the response binds the leg and the attempt is placed", async () => {
    const { dial, customerLeg, room } = await placed();
    expect(originates()).toHaveLength(1);
    const form = Object.fromEntries(originates()[0].form);
    expect(form).toMatchObject({ To: CALLEE, From: TX.number, Label: customerLeg, Timeout: "25", TimeLimit: "3600", EarlyMedia: "false",
      StartConferenceOnEnter: "true", EndConferenceOnExit: "true", StatusCallbackEvent: "ringing answered completed" });
    expect(originates()[0].path).toBe(`${T}/Conferences/${TX.conference}/Participants`);
    const [bound] = await db.select().from(adapterBindings).where(eq(adapterBindings.ourId, customerLeg!));
    expect(bound.providerId).toBe(originates()[0].callSid);
    expect((await byKind("participant.originate"))[0].state).toBe("accepted");
    expect(await attempt()).toMatchObject({ placement: "placed", dispatchedAt: expect.any(Date) });
    expect((await rows()).map(r => [r.phase, r.verdict])).toEqual([["decision", "admitted"], ["decision", "admitted"], ["fence", "admitted"]]);
    expect(room.mediaSessionId).toBeTruthy();
    expect(dial.attemptId).toBe((await attempt()).id);
    // Sent once: more passes send nothing.
    await dispatch(); await dispatch();
    expect(originates()).toHaveLength(1);
  });
});

describe("the fence and the provider's refusal", () => {
  it("do not call added between the decision and the dispatch: refused at the fence, never sent, not counted, the room ended", async () => {
    await placed(false);
    await sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source, reason) VALUES ('sup_dnc000000000001', 'tnt_tx', 'tenant', 'tnt_tx', ${CALLEE}, 'objection', 'asked not to be called')`;
    await dispatch();
    expect(originates()).toEqual([]);
    const [cmd] = await byKind("participant.originate");
    expect(cmd.state).toBe("failed");
    expect(await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, cmd.id))).toEqual([]);
    expect(await attempt()).toMatchObject({ placement: "never-executed", result: "not-placed", resultDetail: expect.stringContaining("suppressed") });
    expect((await rows()).at(-1)).toMatchObject({ phase: "fence", verdict: "refused", reasons: ["suppressed"] });
    // The agent is not left alone in a room nobody will join, and the call is over.
    expect(await events("agent.withdrawn_leg_terminating")).toHaveLength(1);
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed", outcome: "not-dialled" });
  });

  it("a 4xx (429 from the gateway) is the provider's proof nothing was placed: never-executed, not counted", async () => {
    world.mode.originate = "rejected";
    await placed();
    expect(originates()).toHaveLength(1);
    expect(originates()[0].applied).toBe(false);
    expect(await attempt()).toMatchObject({ placement: "never-executed", result: "not-placed", resultDetail: "provider_rejected:429" });
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed", outcome: "not-dialled" });
    world.mode = {};
    await dispatch();
    expect(originates()).toHaveLength(1);
  });

  it.each([["the label", false], ["the Calls list", true]])("a lost response is unknown and counted; the reconciler finds it by %s and binds it; it is never re-sent", async (_by, labelGone) => {
    world.mode.originate = "applied-5xx";
    const { customerLeg } = await placed();
    expect(originates()).toHaveLength(1);
    expect((await byKind("participant.originate"))[0].state).toBe("uncertain");
    expect(await attempt()).toMatchObject({ placement: "unknown" });
    world.mode = {};
    // The participant gone from the room (TeXML then answers the label read 404): only the Calls list can find it.
    if (labelGone) world.participants.delete(originates()[0].callSid!);
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'`;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    const [bound] = await db.select().from(adapterBindings).where(eq(adapterBindings.ourId, customerLeg!));
    expect(bound?.providerId).toBe(originates()[0].callSid);
    expect((await events("origination.correlated"))[0]).toMatchObject({ by: labelGone ? "call-list" : "participant-label" });
    await sweepOutbound(worker.engine);
    expect(await attempt()).toMatchObject({ placement: "placed" });
    // Database review M4: the change is on the call's log, so the reports re-derive it out of "unknown placement".
    expect(await events("outbound.placement_settled")).toEqual([expect.objectContaining({ from: "unknown", to: "placed" })]);
    await dispatch();
    expect(originates()).toHaveLength(1);
  });
});

describe("how it ends", () => {
  it.each([
    // One path for every unanswered ending (`onOutboundLegEnded`); the status-to-result table is `lib/outbound/status.test.ts`.
    ["busy", { SipHangupCause: "486" }, "busy"],
    ["failed", { SipHangupCause: "404" }, "invalid-number"],
    ["canceled", {}, "cancelled-by-us"],
  ])("%s (%o) → %s: the attempt and the call record it, and the agent's room is ended", async (callStatus, extra, result) => {
    const { customerSid } = await placed();
    await deliver([status(customerSid!, "ringing")]);
    expect(await attempt()).toMatchObject({ ringStartedAt: expect.any(Date) });
    await deliver([status(customerSid!, callStatus, extra)]);
    expect(await attempt()).toMatchObject({ result, providerStatus: callStatus, endedAt: expect.any(Date), answeredAt: null });
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed", outcome: result });
    expect(await events("agent.withdrawn_leg_terminating")).toHaveLength(1);
    // No recording of a call nobody answered, and the originate's operation is settled, not left to its deadline.
    expect(await db.select().from(recordings)).toEqual([]);
    expect((await db.select().from(operations).where(eq(operations.kind, "originate-outbound-leg")))[0].state).toBe("failed");
  });

  it("the agent hangs up while it rings, before the dispatch: the origination is cancelled, never sent, the call over", async () => {
    const { a, dial } = await placed(false);
    expect(await hangUp(worker.engine, { ...a, interactionId: dial.interactionId })).toEqual({ status: "ended" });
    await dispatch();
    expect(originates()).toEqual([]);
    expect((await byKind("participant.originate"))[0].state).toBe("cancelled");
    expect(await attempt()).toMatchObject({ placement: "never-executed", result: "not-placed" });
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed", outcome: "not-dialled" });
  });

  it("the agent hangs up while it rings, after the dispatch: the customer leg is ended (convergent), cancelled by us", async () => {
    const { a, dial, customerSid } = await placed();
    await deliver([status(customerSid!, "ringing")]);
    expect(await hangUp(worker.engine, { ...a, interactionId: dial.interactionId })).toEqual({ status: "ended" });
    await dispatchCleanup(worker.engine, worker.gate, mutations().terminate);
    expect(world.effects.filter(x => x.kind === "terminate").map(x => x.callSid)).toContain(customerSid);
    await deliver([status(customerSid!, "canceled")]);
    expect(await attempt()).toMatchObject({ placement: "placed", result: "cancelled-by-us" });
    expect((await db.select().from(interactions))[0].state).toBe("closed");
  });

  it("nobody answered: the room and both legs are ended at ring + 15 s", async () => {
    const { customerSid } = await placed();
    await deliver([status(customerSid!, "ringing")]);
    await sweepOutbound(worker.engine);
    expect(await events("outbound.ring_cleanup")).toEqual([]);
    await sql`UPDATE outbound_attempts SET dispatched_at = dispatched_at - interval '41 seconds', dial_committed_at = dial_committed_at - interval '41 seconds'`;
    await sweepOutbound(worker.engine);
    expect(await events("outbound.ring_cleanup")).toHaveLength(1);
    await dispatchCleanup(worker.engine, worker.gate, mutations().terminate);
    expect(world.effects.filter(x => x.kind === "terminate").map(x => x.callSid).sort()).toEqual([TX_AGENT.call, customerSid].sort());
  });

  it("an agent whose join is not confirmed within 10 s gets no call placed: never-executed, not counted", async () => {
    const a = await agent();
    const dial = await dials(a);
    const room = await agentJoins(a, dial, false);
    await sql`UPDATE outbound_attempts SET created_at = created_at - interval '11 seconds'`;
    await sweepOutbound(worker.engine);
    expect(await attempt()).toMatchObject({ placement: "never-executed", result: "not-placed", resultDetail: "agent-not-joined" });
    // Her join landing late commits nothing; her leg is ended.
    await deliver([joinedCallback(TX_AGENT.call, room.legId, room.mediaSessionId, "1", TX_AGENT.connection)]);
    expect(await byKind("participant.originate")).toEqual([]);
    expect((await db.select().from(interactions))[0].state).toBe("closed");
  });
});

describe("the answer", () => {
  it("call-status `answered` promotes the room to main-customer and starts profile B once — never on ringing, never twice", async () => {
    await ensureProfileB();
    const { room, customerSid, customerLeg } = await placed();
    await deliver([status(customerSid!, "ringing")]);
    expect(await db.select().from(recordings)).toEqual([]);
    await deliver([status(customerSid!, "in-progress", { AnsweredTime: answeredAt() })]);
    expect((await db.select().from(mediaSessions))[0]).toMatchObject({ id: room.mediaSessionId, kind: "main-customer" });
    expect(await events("session.promoted")).toEqual([expect.objectContaining({ mediaSessionId: room.mediaSessionId, from: "outbound-prejoin", to: "main-customer" })]);
    expect(await attempt()).toMatchObject({ answeredAt: expect.any(Date) });
    // The customer's join follows (or precedes) the answer: either way, one recording.
    world.join(customerSid!, customerLeg);
    await deliver([joinedCallback(customerSid!, customerLeg!, room.mediaSessionId, "2")]);
    expect(await db.select().from(recordings)).toHaveLength(1);
    await dispatchRecordingStarts(worker.engine, worker.gate, mutations().startRecording);
    expect(world.effects.filter(x => x.kind === "record-start").map(x => x.callSid)).toEqual([customerSid]);
    // It ends: answered, handled.
    await deliver([status(customerSid!, "completed", { AnsweredTime: answeredAt(), SipHangupCause: "200", HangupSource: "callee" })]);
    expect(await attempt()).toMatchObject({ result: "answered" });
    expect((await db.select().from(interactions))[0]).toMatchObject({ outcome: "handled" });
  });

  it("a join with no `answered` (the callback lost) is taken as the answer after 5 s — the room is never cleaned up under a live call", async () => {
    const { room, customerSid, customerLeg } = await placed();
    world.join(customerSid!, customerLeg);
    await deliver([joinedCallback(customerSid!, customerLeg!, room.mediaSessionId, "2")]);
    expect((await db.select().from(mediaSessions))[0].kind).toBe("outbound-prejoin");
    await sql`UPDATE outbound_attempts SET dispatched_at = dispatched_at - interval '60 seconds', dial_committed_at = dial_committed_at - interval '60 seconds'`;
    await sql`UPDATE observations SET received_at = received_at - interval '6 seconds' WHERE type = 'member.joined'`;
    await sweepOutbound(worker.engine);
    expect(await events("outbound.ring_cleanup")).toEqual([]);
    expect((await db.select().from(mediaSessions))[0].kind).toBe("main-customer");
    expect(await events("session.promoted")).toEqual([expect.objectContaining({ evidence: "member.joined" })]);
  });

  it("Hold is refused while it rings (not yet connected), and works once answered", async () => {
    const { a, dial, customerSid } = await placed();
    expect(await holdCall(worker.engine, { ...a, interactionId: dial.interactionId, hold: true })).toEqual({ status: "refused", reason: "not_connected" });
    await deliver([status(customerSid!, "in-progress", { AnsweredTime: answeredAt() })]);
    expect(await holdCall(worker.engine, { ...a, interactionId: dial.interactionId, hold: true })).toEqual({ status: "ok", held: true });
  });

  it("an agent lost after the answer gets the existing hold and rescue", async () => {
    const { room, customerSid, customerLeg } = await placed();
    world.join(customerSid!, customerLeg);
    await deliver([status(customerSid!, "in-progress", { AnsweredTime: answeredAt() }), joinedCallback(customerSid!, customerLeg!, room.mediaSessionId, "2")]);
    await deliver([leftCallback(TX_AGENT.call, room.legId, room.mediaSessionId, "3", TX_AGENT.connection)]);
    expect(await events("interaction.orphaned")).toHaveLength(1);
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ cause: "rescue", state: "waiting" });
    await dispatchHolds(worker.engine, worker.gate, mutations().hold, reads());
    expect(world.participants.get(customerSid!)!.hold).toBe(true);
    expect((await db.select().from(holdSpans))[0]).toMatchObject({ cause: "reattach" });
  });
});

/**
 * Orchestrator ruling (Reliability A follow-up): Telnyx's 429 is answered at the gateway, before the
 * service (`EC-build/reliability-a/REPORT.md`), so a recording start refused with 429 never reached Telnyx: ES-4's
 * provider-rejection proof. It is `never-executed`, and the recording is planned again — instead of the start sitting
 * `uncertain` and the call going unrecorded.
 */
describe("a 429 on the recording start", () => {
  async function queuedCaller() {
    await ensureProfileB();
    await staffTenant("tnt_tx");
    world.addCall(TX.call);
    const res = await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()));
    const doc = await res.text();
    const mediaSessionId = /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(doc)![1];
    const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)![1];
    world.setFriendly(mediaSessionId); world.join(TX.call, legId);
    await deliver([joinedCallback(TX.call, legId, mediaSessionId, "1")]);
  }
  it("is never-executed (the provider's rejection), and the recording is planned again and started", async () => {
    await queuedCaller();
    world.mode["record-start"] = "rejected";
    await dispatchRecordingStarts(worker.engine, worker.gate, mutations().startRecording);
    const [first] = await byKind("recording.start");
    expect(first.state).toBe("failed");
    const [sub] = await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, first.id));
    expect(sub).toMatchObject({ knowledgeState: "never-executed", proofSource: "provider-rejection", responseClass: "rejected" });
    expect(await events("recording.start_replanned")).toEqual([expect.objectContaining({ rejectedCommandId: first.id, reason: "provider_rejected:429" })]);
    world.mode = {};
    await dispatchRecordingStarts(worker.engine, worker.gate, mutations().startRecording);
    const starts = await byKind("recording.start");
    expect(starts.map(c => c.state)).toEqual(["failed", "accepted"]);
    expect(world.effects.filter(x => x.kind === "record-start" && x.applied)).toHaveLength(1);
    await deliver();
    await applyPendingRecordingStatuses(worker.engine);
    expect((await db.select().from(recordings))).toEqual([expect.objectContaining({ state: "capturing" })]);
  });
  it("is planned again at most three times, then said once", async () => {
    await queuedCaller();
    world.mode["record-start"] = "rejected";
    for (let i = 0; i < 5; i++) await dispatchRecordingStarts(worker.engine, worker.gate, mutations().startRecording);
    expect((await byKind("recording.start")).map(c => c.state)).toEqual(["failed", "failed", "failed", "failed"]);
    expect(await events("alert.raised")).toEqual([expect.objectContaining({ kind: "recording_not_started", reason: "provider_rejected:429" })]);
  });
  it("any other failure still leaves the start uncertain — never re-sent (RP-5)", async () => {
    await queuedCaller();
    world.mode["record-start"] = "unapplied-5xx";
    await dispatchRecordingStarts(worker.engine, worker.gate, mutations().startRecording);
    await dispatchRecordingStarts(worker.engine, worker.gate, mutations().startRecording);
    expect((await byKind("recording.start")).map(c => c.state)).toEqual(["uncertain"]);
    expect(world.effects.filter(x => x.kind === "record-start")).toHaveLength(1);
  });
});
