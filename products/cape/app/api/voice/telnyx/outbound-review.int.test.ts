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
import { callerNumbers } from "@/lib/db/schema/never-stranded";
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
 * Stage 3a review fixes, reproduce-first (`EC-build/3a-outbound-skeleton/REVIEW.md`; the reviewer's proofs,
 * `review-proofs.int.test.ts`, turned into assertions of the right behaviour). Same setup as `outbound.int.test.ts`:
 * the stateful fake of the Telnyx API, every callback signed as Telnyx signs.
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
  await knownCustomers("tnt_tx", "cli_tx", ["+27821234567", "+27831234567", "+27215550100", "+27215550101"]);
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
const joinedCallback = (callSid: string, legId: string, mediaSessionId: string, seq: string, connection = TX.app, conferenceSid = TX.conference): Callback => ({ route: "conference-status",
  fields: conferenceEvent("participant-join", { CallSid: callSid, CallSidLegacy: callSid, ConnectionId: connection, FriendlyName: mediaSessionId,
    ParticipantLabel: legId, SequenceNumber: seq, ConferenceSid: conferenceSid }) });
const leftCallback = (callSid: string, legId: string, mediaSessionId: string, seq: string, connection = TX.app): Callback => ({ route: "conference-status",
  fields: conferenceEvent("participant-leave", { CallSid: callSid, CallSidLegacy: callSid, ConnectionId: connection, FriendlyName: mediaSessionId,
    ParticipantLabel: legId, SequenceNumber: seq }) });
let agentDoc = "";
/** The agent's browser leg: the console connects with the dial's join token, exactly as on an accept; its join is reported unless `report` is false. */
async function agentJoins(who: Agent, dial: Dial, report = true, callSid = TX_AGENT.call, conferenceSid = TX.conference) {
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
  if (report) await deliver([joinedCallback(callSid, legId, mediaSessionId, "1", TX_AGENT.connection, conferenceSid)]);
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


import { liveOutboundSql } from "@/lib/engine/external-transfer";
import { sql as dsql } from "drizzle-orm";
import { sweepDeadlines } from "@/lib/engine/deadlines";
import { wrapUp } from "@/lib/engine/agent";

const live = async () => (await db.execute<{ n: number }>(dsql`SELECT ${liveOutboundSql("cli_tx")} AS n`))[0].n;
/** Every pending termination sent, Telnyx's callbacks for them lost, and RN-8's read of each call after its effect deadline. */
async function terminationsSettledByRead(lose: (cb: Callback) => boolean = () => true) {
  await dispatchCleanup(worker.engine, worker.gate, mutations().terminate);
  await deliver(world.drainCallbacks().filter(cb => !lose(cb)));
  await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE kind = 'terminate-obsolete-leg'`;
  await sweepDeadlines(worker.engine);
  await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '61 seconds', dispatched_at = dispatched_at - interval '61 seconds'`;
  await reconcileUncertain(worker.engine, worker.executor, reads());
}
const ringOut = () => sql`UPDATE outbound_attempts SET dispatched_at = dispatched_at - interval '41 seconds', dial_committed_at = dial_committed_at - interval '41 seconds'`;

describe("review 3a I1: a lost final call-status never leaves an outbound attempt open", () => {
  it("R-1: a customer leg our ring clean-up ended, every callback lost: Telnyx's read ends the leg and the attempt, cancelled by us; the slot is free", async () => {
    const { customerSid, customerLeg } = await placed();
    await deliver([status(customerSid!, "ringing")]);
    await ringOut();
    await sweepOutbound(worker.engine);
    await terminationsSettledByRead();
    expect(world.calls.get(customerSid!)?.status).toBe("completed");
    expect((await db.select().from(legs).where(eq(legs.id, customerLeg!)))[0].state).toBe("ended");
    expect(await attempt()).toMatchObject({ result: "cancelled-by-us", endedAt: expect.any(Date), placement: "placed" });
    expect(await live()).toBe(0);
  });

  it("R-1b: only the customer's final status lost: the call closes with the attempt's outcome, and the client can dial again", async () => {
    const { a, customerSid, room } = await placed();
    await deliver([status(customerSid!, "ringing")]);
    await ringOut();
    await sweepOutbound(worker.engine);
    await terminationsSettledByRead(cb => cb.route === "call-status" && cb.fields.CallSid === customerSid);
    await deliver([{ route: "conference-status", fields: conferenceEvent("conference-end", { FriendlyName: room.mediaSessionId, SequenceNumber: "50" }) }]);
    expect(await attempt()).toMatchObject({ result: "cancelled-by-us", endedAt: expect.any(Date) });
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed", outcome: "cancelled-by-us" });
    expect(await live()).toBe(0);
    expect(await dialDecision(worker.engine, { ...a, to: "0215550100", purpose: "service", source: "dialpad" })).toMatchObject({ status: "dialling" });
  });

  it("R-1c: an answered call whose final status is lost: the customer leaving ends the room, which settles the attempt answered and the call handled", async () => {
    const { customerSid, customerLeg, room } = await placed();
    world.join(customerSid!, customerLeg);
    await deliver([status(customerSid!, "in-progress", { AnsweredTime: answeredAt() }), joinedCallback(customerSid!, customerLeg!, room.mediaSessionId, "2")]);
    await deliver([leftCallback(customerSid!, customerLeg!, room.mediaSessionId, "3"),
      { route: "conference-status", fields: conferenceEvent("conference-end", { FriendlyName: room.mediaSessionId, SequenceNumber: "50" }) }]);
    expect(await attempt()).toMatchObject({ result: "answered", endedAt: expect.any(Date) });
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed", outcome: "handled" });
    expect(await live()).toBe(0);
    // The final status arriving late changes nothing.
    await deliver([status(customerSid!, "completed", { AnsweredTime: answeredAt(), SipHangupCause: "200" })]);
    expect(await attempt()).toMatchObject({ result: "answered" });
  });

  it("M5: the originate reconciler's 'found already over' keeps what we know — our own termination is cancelled-by-us, not failed", async () => {
    world.mode.originate = "applied-5xx";
    const { a, dial, customerSid } = await placed();
    world.mode = {};
    expect(await hangUp(worker.engine, { ...a, interactionId: dial.interactionId })).toEqual({ status: "ended" });
    world.calls.get(customerSid!)!.status = "completed";
    world.participants.delete(customerSid!);
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'`;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect(await attempt()).toMatchObject({ result: "cancelled-by-us", endedAt: expect.any(Date) });
  });
});

describe("review 3a I2: stale attempts never starve the sweep", () => {
  // The sweep reads a batch of 50 (`sweepOutbound`). Sixty open attempts with nothing due, older than the call: two hours
  // old, past any call's longest life (so the new dial to the number is not refused in_progress) and inside the sweep's
  // 3-hour window, so only its "something due" filter, applied before the batch's LIMIT, keeps them out of the way. Fifty
  // is the smallest number that starves the old sweep, and 60 is past it.
  it("R-2: with 60 stale open attempts older than the call, a fresh dial past its join limit is still ended", async () => {
    // One stale attempt is dialled the real way and left open by hand; the other 59 are copies of its call, room and attempt.
    const old = await dials(await agent("stale@example.com"));
    await sql`UPDATE join_tokens SET used_at = clock_timestamp() WHERE interaction_id = ${old.interactionId}`;
    await sql`UPDATE media_sessions SET kind = 'main-customer', state = 'ended' WHERE interaction_id = ${old.interactionId}`;
    await sql`UPDATE interactions SET state = 'closed', closed_at = clock_timestamp() WHERE id = ${old.interactionId}`;
    await sql`UPDATE outbound_attempts SET placement = 'placed', answered_at = clock_timestamp(), created_at = created_at - interval '2 hours' WHERE id = ${old.attemptId}`;
    // Stage 3d: a call over long ago has given its leg slot back (its leg ended); these are made by hand, so is that.
    await sql`UPDATE reservations SET state = 'released', released_at = clock_timestamp(), released_reason = 'test: a call made by hand' WHERE subject_ref = ${old.attemptId}`;
    const copies = (table: string, key: string, ids: string) => sql.unsafe(`INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table},
      to_jsonb(t) || jsonb_build_object(${ids}))).* FROM ${table} t, generate_series(1, 59) g WHERE t.${key} = $1`, [old.interactionId]);
    const stale = (prefix: string) => `'${prefix}_stale' || lpad(g::text, 11, '0')`;
    await copies("interactions", "id", `'id', ${stale("int")}`);
    await copies("media_sessions", "interaction_id", `'id', ${stale("med")}, 'interaction_id', ${stale("int")}`);
    await copies("outbound_attempts", "interaction_id", `'id', ${stale("att")}, 'interaction_id', ${stale("int")}`);
    expect((await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM outbound_attempts WHERE ended_at IS NULL AND created_at < clock_timestamp() - interval '1 hour'`)[0].n).toBe(60);
    const fresh = await agent("zed@example.com");
    const d = await dials(fresh);
    await sql`UPDATE outbound_attempts SET created_at = created_at - interval '11 seconds' WHERE id = ${d.attemptId}`;
    await sweepOutbound(worker.engine);
    const [a] = await db.select().from(outboundAttempts).where(eq(outboundAttempts.id, d.attemptId));
    expect(a).toMatchObject({ placement: "never-executed", result: "not-placed", resultDetail: "agent-not-joined" });
  });
});

describe("review 3a I3: never an answered customer with nobody in the room", () => {
  it("R-8: the agent drops while it rings and the customer answers before the next sweep: the customer leg is ended at once, never promoted or recorded", async () => {
    await ensureProfileB();
    const { room, customerSid, customerLeg } = await placed();
    await deliver([status(customerSid!, "ringing")]);
    await deliver([leftCallback(TX_AGENT.call, room.legId, room.mediaSessionId, "3", TX_AGENT.connection)]);
    // Her leave alone (no sweep yet) already ends the ringing customer leg.
    expect((await byKind("leg.terminate-obsolete")).map(c => c.desiredEffect.legId)).toContain(customerLeg);
    world.join(customerSid!, customerLeg);
    await deliver([status(customerSid!, "in-progress", { AnsweredTime: answeredAt() }), joinedCallback(customerSid!, customerLeg!, room.mediaSessionId, "4")]);
    await sweepOutbound(worker.engine);
    expect((await db.select().from(mediaSessions))[0].kind).toBe("outbound-prejoin");
    expect(await db.select().from(recordings)).toEqual([]);
    expect(await events("session.promoted")).toEqual([]);
    await dispatchCleanup(worker.engine, worker.gate, mutations().terminate);
    expect(world.effects.filter(x => x.kind === "terminate").map(x => x.callSid)).toContain(customerSid);
    await deliver([status(customerSid!, "completed", { AnsweredTime: answeredAt(), SipHangupCause: "200" })]);
    expect(await attempt()).toMatchObject({ result: "answered", resultDetail: "answered-without-agent" });
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed", outcome: "agent-lost" });
  });

  it("M1 (R-5): the answer-by-join fallback never fires after the agent hung up — no recording on a leg being torn down", async () => {
    await ensureProfileB();
    const { a, dial, room, customerSid, customerLeg } = await placed();
    world.join(customerSid!, customerLeg);
    await deliver([joinedCallback(customerSid!, customerLeg!, room.mediaSessionId, "2")]);
    expect(await hangUp(worker.engine, { ...a, interactionId: dial.interactionId })).toEqual({ status: "ended" });
    await sql`UPDATE observations SET received_at = received_at - interval '6 seconds' WHERE type = 'member.joined'`;
    await sweepOutbound(worker.engine);
    expect(await db.select().from(recordings)).toEqual([]);
    expect(await byKind("recording.start")).toEqual([]);
  });
});

describe("review 3a I4: caller history tells a call out from a call in", () => {
  it("R-3: an unanswered outbound call the agent wrapped up is not an answered contact; a not-placed dial is no contact at all", async () => {
    const { a, dial, customerSid } = await placed();
    await deliver([status(customerSid!, "ringing")]);
    await deliver([status(customerSid!, "busy", { SipHangupCause: "486" })]);
    // Plan 03 P2: an outbound call takes the outbound set (the console shows a busy call a result card, not a wrap-up).
    expect(await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "machine_no_message", note: null })).toMatchObject({ status: "recorded" });
    // A second dial to the same number that is refused at the fence (do not call, added in between): never placed.
    const b = await agent("bea@example.com");
    const d2 = await dials(b);
    // (Her own room: the fake world's one conference id is already Ann's.)
    await agentJoins(b, d2, true, "v3:BeaLegBeaLegBeaLegBeaLeg_0123456789", "7a1c0c55-2f6e-4a52-9d1b-3c8f0e2b9a10");
    await sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source) VALUES ('sup_dnc000000000009', 'tnt_tx', 'tenant', 'tnt_tx', ${CALLEE}, 'objection')`;
    await dispatch();
    expect((await db.select().from(outboundAttempts).where(eq(outboundAttempts.id, d2.attemptId)))[0].placement).toBe("never-executed");
    await sql`UPDATE suppression_entries SET removed_at = clock_timestamp(), removed_by = ${b.userId}`;
    await staffTenant("tnt_tx");
    world.addCall(TX.call);
    expect((await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction({ From: CALLEE, CallerId: CALLEE })))).status).toBe(200);
    const [inbound] = await db.select().from(interactions).where(eq(interactions.direction, "inbound"));
    const h = await callerHistory({ id: a.userId, role: "agent" }, inbound.id, { limit: 5, tapeDays: 90 });
    expect(h?.recent.map(r => [r.interactionId, r.direction, r.contact])).toEqual([[dial.interactionId, "outbound", "unanswered"]]);
    expect(h?.totals).toMatchObject({ contacts: 1, answered: 0, missed: 0 });
    expect(h?.tape?.map(t => t.contact)).toEqual(["unanswered"]);
  });

  it("an answered outbound call is an answered contact, marked outbound", async () => {
    const { a, dial, room, customerSid, customerLeg } = await placed();
    world.join(customerSid!, customerLeg);
    await deliver([status(customerSid!, "in-progress", { AnsweredTime: answeredAt() }), joinedCallback(customerSid!, customerLeg!, room.mediaSessionId, "2")]);
    await deliver([status(customerSid!, "completed", { AnsweredTime: answeredAt(), SipHangupCause: "200" })]);
    await staffTenant("tnt_tx");
    world.addCall(TX.call);
    await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction({ From: CALLEE, CallerId: CALLEE })));
    const [inbound] = await db.select().from(interactions).where(eq(interactions.direction, "inbound"));
    const h = await callerHistory({ id: a.userId, role: "agent" }, inbound.id, { limit: 5 });
    expect(h?.recent.map(r => [r.interactionId, r.direction, r.contact])).toEqual([[dial.interactionId, "outbound", "answered"]]);
    expect(h?.totals.answered).toBe(1);
  });
});

describe("review 3a minor items", () => {
  it("M2 (R-6): CAPE_OUTBOUND switched off after the dial: the join commits nothing, nothing is placed", async () => {
    const a = await agent();
    const dial = await dials(a);
    configureOutbound({ on: false, selfDialE164: null });
    await agentJoins(a, dial);
    await dispatch();
    expect(originates()).toEqual([]);
    expect(await attempt()).toMatchObject({ placement: "never-executed", result: "not-placed", resultDetail: "outbound-off" });
  });

  it("M2: switched off between the join and the dispatch: the fence refuses, never sent", async () => {
    await placed(false);
    configureOutbound({ on: false, selfDialE164: null });
    await dispatch();
    expect(originates()).toEqual([]);
    expect(await attempt()).toMatchObject({ placement: "never-executed", result: "not-placed" });
  });

  it("M6 (R-4): the dialler reads the call's history only while it is hers — not after her leg ended (transferred away, reloaded)", async () => {
    const { a, dial, room, customerSid, customerLeg } = await placed();
    world.join(customerSid!, customerLeg);
    await deliver([status(customerSid!, "in-progress", { AnsweredTime: answeredAt() }), joinedCallback(customerSid!, customerLeg!, room.mediaSessionId, "2")]);
    expect(await offeredOrOwnCall("tnt_tx", a.userId, dial.interactionId)).toBe(true);
    await sql`UPDATE legs SET state = 'ended' WHERE role = 'agent'`;
    expect((await db.select().from(interactions))[0].state).toBe("live");
    expect(await offeredOrOwnCall("tnt_tx", a.userId, dial.interactionId)).toBe(false);
  });
});
