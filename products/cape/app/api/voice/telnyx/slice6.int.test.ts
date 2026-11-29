import { after } from "next/server";
import { and, eq, sql as dsql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { callEvents, legs } from "@/lib/db/schema/engine";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { commands, commandSubmissions, operations } from "@/lib/db/schema/executor";
import { holdSpans, transferDestinations, transfers } from "@/lib/db/schema/hold-transfer";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { adapterBindings, observationInbox } from "@/lib/db/schema/observations";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { startFakeTelnyx, type FakeReply, type FakeRequest, type FakeTelnyx } from "@/lib/test/fake-telnyx";
import { telnyxRequest } from "@/lib/test/telnyx";
import { agentLegInstruction, conferenceEvent, inboundInstruction, TX, TX_AGENT } from "@/lib/test/telnyx-fixtures";
import { acquireEngineLease } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate } from "@/lib/executor/lease";
import { testIdentity } from "@/lib/test/worker";
import { acceptService, agentJoinService, decisionService, deviceTokenService } from "@/lib/worker/service";
import { planAgentJoin, planInboundCall } from "@/lib/voice/inbound";
import { configureVoicemail } from "@/lib/engine/voicemail";
import { claimSession } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { sweepTransfers, transferCall, type TransferTarget } from "@/lib/engine/transfer";
import { liveExternalLegsSql } from "@/lib/engine/external-transfer";
import { sweepDeadlines } from "@/lib/engine/deadlines";
import { listOffers, noteTransferAlerting } from "@/lib/agent/session";
import { dispatchCleanup, dispatchHolds, dispatchOriginations } from "@/lib/executor/cleanup";
import { reconcileUncertain } from "@/lib/executor/reconcile";
import { telnyxApi } from "@/lib/driver/telnyx/api";
import { telnyxDeviceCredentials } from "@/lib/driver/telnyx/device";
import { telnyxMutations } from "@/lib/driver/telnyx/executor";
import { telnyxReads } from "@/lib/driver/telnyx/reads";
import * as incoming from "./incoming/route";
import * as agentJoin from "./agent-join/route";
import * as conferenceStatus from "./conference-status/route";
import * as callStatusRoute from "./call-status/route";

/**
 * Telnyx slice 6, reproduce-first: transfers on TeXML (DR §5 row 6). Against a
 * loopback fake of the Telnyx API, every callback signed as Telnyx signs.
 *
 *  - **Internal** (agent → agent, agent → queue, a failed transfer's return):
 *    nothing driver-specific beyond slices 3–4 — the sender's leg ends by a
 *    Calls update, the caller is held by a Participants update proven by
 *    reading it back (G2), and the target's or returning agent's confirmed join
 *    unholds them.
 *  - **External** (TX-8 anchored): TeXML Participants create into the caller's
 *    conference (OpenAPI `DialTexmlConferenceParticipant`; TX-E5) with `Timeout`,
 *    `TimeLimit` = the destination's cap, our `leg_` id as `Label`, and its call
 *    status (`ringing`, the final status) on our Telnyx route. A lost response is
 *    found by that label (`GET …/Participants/{label}`), else by the Calls list.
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
const ACCT = `/v2/texml/Accounts/${TX.account}`;
const PARTICIPANTS = `${ACCT}/Conferences/${TX.conference}/Participants`;
const B_CALL = "v3:BeaLegBeaLegBeaLegBeaLeg_0123456789";
/** FROM DOCS, UNCONFIRMED: the external party's call id and the allowlisted number it is placed to. */
const EXT = "v3:ExternalLegExternalLegExt_0123456789abcdefghijklm", DEST = "+27215550100";

let fake: FakeTelnyx;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: Awaited<ReturnType<typeof acquireExecutorLease>>; gate: ExecutorGate };
let credentials: ReturnType<typeof telnyxDeviceCredentials>;
const AGENT_JOIN_URL = `${e.BASE_URL}/api/voice/telnyx/agent-join`;

/** The conference's participants as the fake holds them, by call id; `label` is what Participants create was given. */
let participants: Map<string, { hold: boolean; label: string | null; status: string }>;
/** Participants create's reply (OpenAPI 200 "New participant resource"); null = the default success. */
let createReply: ((req: FakeRequest) => FakeReply | Promise<FakeReply>) | null;
/** Calls fetched by id, and the Calls list (each `start_time` RFC 2822, as the live API answers). */
let calls: Map<string, string>;
let listed: Array<{ sid: string; to: string; from: string; status: string; start_time: string }>;
/** Review E7 C2/C3 knobs: the participant-by-label read's status (null = answer), and how long a Calls update takes. */
let labelReadStatus: number | null, callUpdateDelayMs: number;

function serveTelnyx() {
  let n = 0;
  const store: Array<Record<string, string>> = [];
  fake.on("GET", /^\/v2\/telephony_credentials$/, req => ({ json: { data: store.filter(c => !req.query.has("filter[name]") || c.name === req.query.get("filter[name]")) } }));
  fake.on("POST", /^\/v2\/telephony_credentials$/, req => {
    const body = JSON.parse(req.body) as { name: string; expires_at: string; tag: string };
    const c = { id: `c${++n}0000000-0000-4000-8000-000000000000`.slice(0, 36), name: body.name, tag: body.tag, sip_username: `gencred${n}AbCdEf`,
      resource_id: `connection:${TX_AGENT.connection}`, expired: "false", expires_at: body.expires_at };
    store.push(c);
    return { status: 201, json: { data: c } };
  });
  fake.on("PATCH", /^\/v2\/telephony_credentials\/([^/]+)$/, (req, m) => {
    const c = store.find(x => x.id === m[1]);
    return c ? { json: { data: Object.assign(c, JSON.parse(req.body)) } } : { status: 404 };
  });
  fake.on("POST", /^\/v2\/telephony_credentials\/([^/]+)\/token$/, () => ({ status: 201, text: "eyJhbGciOiJIUzUxMiJ9.eyJzdWIiOiJ4In0.c2ln" }));
  fake.on("GET", /^\/v2\/credential_connections\/([^/]+)$/, () => ({ json: { data: { id: TX_AGENT.connection, webhook_event_url: AGENT_JOIN_URL,
    webhook_event_failover_url: "", webhook_api_version: "texml", sip_uri_calling_preference: "disabled",
    outbound: { call_parking_enabled: true, outbound_voice_profile_id: null } } } }));
  const find = (id: string) => participants.has(id) ? id : [...participants].find(([, p]) => p.label === id)?.[0] ?? null;
  const resource = (sid: string) => { const p = participants.get(sid)!; return { account_sid: TX.account, call_sid: sid, conference_sid: TX.conference,
    hold: p.hold, muted: false, status: p.status, end_conference_on_exit: sid === TX.call } };
  // TeXML Participants create (OpenAPI `DialTexmlConferenceParticipant`).
  fake.on("POST", new RegExp(`^${PARTICIPANTS}$`), async req => {
    if (createReply) return createReply(req);
    participants.set(EXT, { hold: false, label: req.form.get("Label"), status: "connecting" });
    return { json: resource(EXT) };
  });
  // TeXML Participants update and fetch, by call id or label (`{call_sid_or_participant_label}`).
  fake.on("POST", new RegExp(`^${PARTICIPANTS}/([^/]+)$`), (req, m) => {
    const sid = find(m[1]);
    if (!sid) return { status: 404 };
    participants.get(sid)!.hold = req.form.get("Hold") === "true";
    return { json: resource(sid) };
  });
  fake.on("GET", new RegExp(`^${PARTICIPANTS}/([^/]+)$`), (_req, m) => {
    if (labelReadStatus !== null && m[1].startsWith("leg_")) return { status: labelReadStatus };
    const sid = find(m[1]);
    return sid ? { json: resource(sid) } : { status: 404 };
  });
  fake.on("POST", new RegExp(`^${ACCT}/Calls/([^/]+)$`), async (_req, m) => {
    if (callUpdateDelayMs) await new Promise(resolve => setTimeout(resolve, callUpdateDelayMs));
    return { json: { sid: m[1], status: "completed" } };
  });
  fake.on("GET", new RegExp(`^${ACCT}/Calls/([^/]+)$`), (_req, m) => calls.has(m[1]) ? { json: { sid: m[1], status: calls.get(m[1]) } } : { status: 404 });
  fake.on("GET", new RegExp(`^${ACCT}/Calls$`), () => ({ json: { calls: listed, next_page_uri: null, page: 0, page_size: 20 } }));
}

beforeAll(async () => { fake = await startFakeTelnyx(); });
afterAll(async () => {
  await fake.close();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); fake.reset();
  participants = new Map([[TX.call, { hold: false, label: null, status: "connected" }]]);
  createReply = null; calls = new Map(); listed = []; labelReadStatus = null; callUpdateDelayMs = 0;
  serveTelnyx();
  const engine = await acquireEngineLease(testIdentity());
  const executor = await acquireExecutorLease(testIdentity(), engine, async () => false);
  const gate = new ExecutorGate(executor);
  worker = { engine, executor, gate };
  credentials = telnyxDeviceCredentials(telnyxApi({ apiKey: KEY, base: fake.url }), TX_AGENT.connection, AGENT_JOIN_URL);
  const config = { baseUrl: e.BASE_URL, accountSid: TX.account, planSecret: e.APP_SECRET };
  const plan = decisionService(engine, executor, config);
  const join = agentJoinService(engine, executor, { ...config, twimlAppSid: TX_AGENT.connection });
  vi.mocked(planInboundCall).mockImplementation(ctx => gate.run(() => plan(ctx.inboxId)));
  vi.mocked(planAgentJoin).mockImplementation(inboxId => gate.run(() => join(inboxId)));
  vi.mocked(after).mockImplementation(() => {});
  configureVoicemail(e.BASE_URL);
  await db.insert(tenants).values({ id: "tnt_tx", name: "Codefox" });
  await db.insert(clients).values({ id: "cli_tx", tenantId: "tnt_tx", name: "Codefox" });
  await db.insert(numbers).values({ id: "num_tx", e164: TX.number, tenantId: "tnt_tx", clientId: "cli_tx", label: "Telnyx line", driver: "telnyx" });
  await db.insert(calendars).values({ id: "cal_tx", tenantId: "tnt_tx", name: "Codefox", timeZone: "Africa/Johannesburg",
    weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" });
  const [today] = await sql<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS d`;
  await db.insert(calendarDays).values({ id: "cdy_force", calendarId: "cal_tx", date: today.d, kind: "open", reason: "test" });
});

/** `timeoutMs`: the client's default, for a test of a slow answer to scale down (unset, the real 2 s). */
const api = (timeoutMs?: number) => telnyxApi({ apiKey: KEY, base: fake.url, timeoutMs });
const mutations = (timeoutMs?: number) => telnyxMutations(api(timeoutMs), TX.account, e.BASE_URL);
const reads = () => telnyxReads(api(), TX.account, TX.app, TX_AGENT.connection);
/** The worker tick's executor passes, in its order. */
async function dispatch(timeoutMs?: number) {
  await dispatchCleanup(worker.engine, worker.gate, mutations(timeoutMs).terminate);
  await dispatchHolds(worker.engine, worker.gate, mutations(timeoutMs).hold, reads());
  await dispatchOriginations(worker.engine, worker.gate, mutations(timeoutMs).originateIntoSession);
}
const posts = (path: RegExp) => fake.requests.filter(r => r.method === "POST" && path.test(r.path)).map(r => ({ path: r.path, form: Object.fromEntries(r.form) }));
const callPosts = () => posts(new RegExp(`^${ACCT}/Calls/`));
const holdPosts = () => posts(new RegExp(`^${PARTICIPANTS}/`));
const creates = () => posts(new RegExp(`^${PARTICIPANTS}$`));
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(x => x.payload);
const transfer = async () => (await db.select().from(transfers))[0];
const holdOps = async () => (await db.select().from(operations)).filter(o => o.kind === "hold-customer" || o.kind === "unhold-customer").map(o => [o.kind, o.state]).sort();
const originations = async () => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "participant.originate");
const age = (column: string, seconds: number) => sql`UPDATE transfers SET ${sql(column)} = ${sql(column)} - ${seconds} * interval '1 second'`;

async function agent(email = "ann@example.com") {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name: email.split("@")[0] });
  const s = await claimSession(worker.engine, id, null);
  return { userId: id, ...s };
}
type Agent = Awaited<ReturnType<typeof agent>>;
async function waitingCaller() {
  await staffTenant("tnt_tx");
  const res = await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()));
  expect(res.status).toBe(200);
  const doc = await res.text();
  const mediaSessionId = /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(doc)![1];
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)![1];
  expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status", conferenceEvent("participant-join",
    { FriendlyName: mediaSessionId, ParticipantLabel: legId, SequenceNumber: "1" })))).status).toBe(204);
  await correlateInbox(worker.engine);
  const [offer] = await listOffers("tnt_tx");
  return { mediaSessionId, legId, interactionId: offer.interactionId };
}
type Caller = Awaited<ReturnType<typeof waitingCaller>>;
/** `who` accepts the call's offer for them (first answer, a transfer, a return, a queue visit) and their browser leg's join is confirmed. */
async function joins(who: Agent, call: Caller, callSid: string, seq: string) {
  const token = await deviceTokenService(credentials)({ ...who });
  if (token.status !== "issued") throw new Error(token.reason);
  const accepted = await acceptService(worker.engine)({ ...who, interactionId: call.interactionId });
  if (accepted.status !== "accepted") throw new Error(accepted.reason);
  const res = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(token.identity, accepted.joinToken,
    { CallSid: callSid, CallSidLegacy: callSid })));
  expect(res.status).toBe(200);
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(await res.text())![1];
  expect((await conference("participant-join", seq, { CallSid: callSid, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId, ParticipantLabel: legId })).status).toBe(204);
  await correlateInbox(worker.engine);
  return legId;
}
const conference = (event: string, seq: string, over: Record<string, string>) => conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status",
  conferenceEvent(event, { SequenceNumber: seq, CallSidLegacy: over.CallSid ?? TX.call, ...over })));
/** Ann talking to the caller. */
async function onCall() {
  const call = await waitingCaller();
  const a = await agent();
  const leg = await joins(a, call, TX_AGENT.call, "2");
  return { call, a, leg };
}
async function transferTo(s: { call: Caller; a: Agent }, target: TransferTarget, note: string | null = "Refund query") {
  const r = await transferCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target, note });
  if (r.status !== "accepted") throw new Error(r.reason);
  return r.transferId;
}
/** The executor ends Ann's leg and holds the caller; Telnyx reports her participant left (no reason, G3). */
async function senderLeaves(s: { call: Caller; leg: string }) {
  await dispatch();
  expect((await conference("participant-leave", "3", { CallSid: TX_AGENT.call, ConnectionId: TX_AGENT.connection, FriendlyName: s.call.mediaSessionId,
    ParticipantLabel: s.leg })).status).toBe(204);
  await correlateInbox(worker.engine);
}

describe("slice 6: internal transfer on Telnyx needs nothing beyond slices 3–4", () => {
  it("to an agent: the sender's leg ends (Calls update), the caller is held (read-proven), the target is offered it, and their join completes it and unholds", async () => {
    const s = await onCall();
    const b = await agent("bea@example.com");
    await transferTo(s, { kind: "agent", userId: b.userId });
    expect(await transfer()).toMatchObject({ kind: "agent", state: "offered", targetUserId: b.userId });
    fake.requests.length = 0;
    await dispatch();
    expect(callPosts()).toEqual([{ path: `${ACCT}/Calls/${TX_AGENT.call}`, form: { Status: "completed" } }]);
    expect(holdPosts()).toEqual([{ path: `${PARTICIPANTS}/${TX.call}`, form: { Hold: "true", HoldUrl: `${e.BASE_URL}/api/voice/telnyx/hold-music`, HoldMethod: "GET" } }]);
    expect(await holdOps()).toEqual([["hold-customer", "effected"]]);
    expect((await db.select().from(holdSpans))[0]).toMatchObject({ cause: "transfer" });
    // C0 A1: until Telnyx says Ann left, nobody else is let in.
    expect(await listOffers("tnt_tx", b.userId)).toEqual([]);
    await senderLeaves(s);
    // Her leave carries no reason on Telnyx, and is no drop: no orphan, no re-attach offer.
    expect(await events("interaction.orphaned")).toEqual([]);
    expect(await listOffers("tnt_tx", s.a.userId)).toEqual([]);
    expect(await listOffers("tnt_tx", b.userId)).toEqual([expect.objectContaining({ interactionId: s.call.interactionId, reattach: false,
      transfer: { fromName: "ann", note: "Refund query" } })]);
    await noteTransferAlerting(b.userId, [s.call.interactionId]);
    await joins(b, s.call, B_CALL, "4");
    expect(await transfer()).toMatchObject({ state: "completed", acceptedSessionId: b.agentSessionId });
    fake.requests.length = 0;
    await dispatch();
    expect(holdPosts()).toEqual([{ path: `${PARTICIPANTS}/${TX.call}`, form: { Hold: "false" } }]);
    expect(await holdOps()).toEqual([["hold-customer", "effected"], ["unhold-customer", "effected"]]);
    expect(participants.get(TX.call)!.hold).toBe(false);
    expect(await events("transfer.completed")).toEqual([expect.objectContaining({ kind: "agent", targetUserId: b.userId })]);
  });

});

// ---------------------------------------------------------------- external

async function destination(maxMinutes = 30) {
  await db.insert(transferDestinations).values({ id: "xtd_billingpartnerxx", tenantId: "tnt_tx", clientId: "cli_tx", label: "Billing partner", e164: DEST, maxMinutes });
  return "xtd_billingpartnerxx";
}
const extStatus = (status: string, seq: string, over: Record<string, string> = {}) => callStatusRoute.POST(telnyxRequest("/api/voice/telnyx/call-status", {
  AccountSid: TX.account, CallInitiatedAt: "2026-10-06T09:00:00.000000Z", CallSid: EXT, CallSidLegacy: EXT, CallStatus: status,
  CallbackSource: "call-progress-events", CallerId: TX.number, ConnectionId: TX.app, From: TX.number, SequenceNumber: seq,
  Timestamp: "2026-10-06 09:00:02.000000Z", To: DEST,
  ...(status === "ringing" ? {} : { HangupCause: status === "busy" ? "user_busy" : status === "no-answer" ? "timeout" : "normal_clearing", HangupSource: "callee" }),
  ...over }));
const externalLeg = async () => (await transfer()).externalLegId!;
/** Ann transfers the caller to the allowlisted destination, and leaves; the next pass dials. */
async function toExternal(maxMinutes = 30) {
  const s = await onCall();
  await transferTo(s, { kind: "external", destinationId: await destination(maxMinutes) });
  await senderLeaves(s);
  fake.requests.length = 0;
  await dispatch();
  return s;
}
function extJoin(s: { call: Caller }, legId: string | null, seq = "4") {
  const body = conferenceEvent("participant-join", { SequenceNumber: seq, CallSid: EXT, CallSidLegacy: EXT, ConnectionId: TX.app,
    FriendlyName: s.call.mediaSessionId, ParticipantLabel: legId ?? "", From: TX.number, To: DEST });
  if (!legId) delete body.ParticipantLabel;
  return conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status", body));
}

describe("slice 6: anchored external transfer on Telnyx (TX-8; TeXML Participants create, TX-E5)", () => {
  it("answered: one Participants create into the caller's conference — Timeout, TimeLimit = the cap, our label, status on our routes — then ringing, the join, completed and unheld", async () => {
    const s = await onCall();
    await transferTo(s, { kind: "external", destinationId: await destination(30) });
    fake.requests.length = 0;
    await dispatch();
    // Ann's leg ends and the caller is held; the destination is not dialled while she is still in the room (C0 A1).
    expect(callPosts().map(p => p.form)).toEqual([{ Status: "completed" }]);
    expect(creates()).toEqual([]);
    await senderLeaves(s);
    fake.requests.length = 0;
    await dispatch();
    const leg = await externalLeg();
    expect(creates()).toEqual([{ path: PARTICIPANTS, form: {
      To: DEST, From: TX.number, Label: leg, Timeout: "30", TimeLimit: "1800", Muted: "false", StartConferenceOnEnter: "false",
      EndConferenceOnExit: "false", Beep: "false", EarlyMedia: "false",
      StatusCallback: `${e.BASE_URL}/api/voice/telnyx/call-status`, StatusCallbackMethod: "POST", StatusCallbackEvent: "ringing completed",
      ConferenceStatusCallback: `${e.BASE_URL}/api/voice/telnyx/conference-status`, ConferenceStatusCallbackMethod: "POST",
      ConferenceStatusCallbackEvent: "start end join leave" } }]);
    // EX-17: the 200's call_sid is the binding; the command is accepted (a request taken, not an answer).
    const [cmd] = await originations();
    expect(cmd.state).toBe("accepted");
    expect((await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, leg), eq(adapterBindings.ourKind, "leg"))))
      .map(b => [b.driver, b.providerScope, b.providerId])).toEqual([["telnyx", TX.account, EXT]]);
    // Sent once: a second pass sends nothing.
    fake.requests.length = 0;
    await dispatch();
    expect(creates()).toEqual([]);

    expect((await extStatus("ringing", "1")).status).toBe(204);
    await correlateInbox(worker.engine);
    expect(await transfer()).toMatchObject({ state: "offered", alertedAt: expect.any(Date) });
    expect(await events("transfer.alerting")).toEqual([expect.objectContaining({ alertingPointBy: "external-ringing", externalLegId: leg })]);

    expect((await extJoin(s, leg)).status).toBe(204);
    await correlateInbox(worker.engine);
    expect(await transfer()).toMatchObject({ state: "completed", acceptedAt: expect.any(Date) });
    expect((await db.select().from(legs).where(eq(legs.id, leg)))[0].state).toBe("answered");
    fake.requests.length = 0;
    await dispatch();
    expect(holdPosts()).toEqual([{ path: `${PARTICIPANTS}/${TX.call}`, form: { Hold: "false" } }]);
    expect(await holdOps()).toEqual([["hold-customer", "effected"], ["unhold-customer", "effected"]]);
    expect(await events("transfer.completed")).toEqual([expect.objectContaining({ kind: "external-anchored", destinationId: "xtd_billingpartnerxx",
      maxSeconds: 1800 })]);
  });

  it("a join callback without a ParticipantLabel still attributes, by the bound call id", async () => {
    const s = await toExternal();
    await extJoin(s, null);
    await correlateInbox(worker.engine);
    expect(await transfer()).toMatchObject({ state: "completed" });
  });

  it("a destination's leg limit is its TimeLimit (2 min → 120 s)", async () => {
    await toExternal(2);
    expect(creates().map(c => c.form.TimeLimit)).toEqual(["120"]);
  });

  it("a create Telnyx answers in 3 s is accepted and bound, not abandoned at the client's 2 s default", async () => {
    const s = await onCall();
    await transferTo(s, { kind: "external", destinationId: await destination() });
    await senderLeaves(s);
    // senderLeaves dispatched before her leave; the create goes on this pass. Scaled down, so nothing waits seconds:
    // Telnyx answers in 300 ms, past a client default of 200 ms. The create still lands only because it names its own
    // timeout; that its timeout outlasts the 3 s is `lib/driver/telnyx/executor.test.ts`'s.
    createReply = async req => {
      await new Promise(resolve => setTimeout(resolve, 300));
      participants.set(EXT, { hold: false, label: req.form.get("Label"), status: "connecting" });
      return { json: { call_sid: EXT, conference_sid: TX.conference, status: "connecting" } };
    };
    await dispatch(200);
    expect((await originations()).map(c => c.state)).toEqual(["accepted"]);
  });

  // No answer, and a failure before it rang, get their causes from the shared engine (`lib/engine/external-transfer.int.test.ts`);
  // busy stays here, read from Telnyx's own call-status fields end to end.
  it("a final busy before it joined fails the transfer refused, and the caller comes back to the sender", async () => {
    const s = await toExternal();
    expect((await extStatus("busy", "2")).status).toBe(204);
    await correlateInbox(worker.engine);
    expect(await transfer()).toMatchObject({ state: "failed", failureCause: "refused", returnTarget: "originator", returnState: "offered" });
    expect(await events("transfer.failed")).toEqual([expect.objectContaining({ kind: "external-anchored", cause: "refused", providerStatus: "busy" })]);
    expect(await listOffers("tnt_tx", s.a.userId)).toEqual([expect.objectContaining({ interactionId: s.call.interactionId, returned: { cause: "refused" } })]);
  });

  it("Telnyx refuses the create (4xx, e.g. no outbound voice profile): never-executed, never re-sent, and the transfer fails setup at once", async () => {
    const s = await onCall();
    await transferTo(s, { kind: "external", destinationId: await destination() });
    createReply = () => ({ status: 403, json: { errors: [{ code: "10010", detail: "Outbound voice profile required" }] } });
    await senderLeaves(s);
    await dispatch();
    const [cmd] = await originations();
    expect(cmd.state).toBe("failed");
    expect((await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, cmd.id))).map(x => [x.responseClass, x.knowledgeState, x.proofSource]))
      .toEqual([["rejected", "never-executed", "provider-rejection"]]);
    fake.requests.length = 0;
    await dispatch();
    expect(creates()).toEqual([]);
    await sweepTransfers(worker.engine);
    expect(await transfer()).toMatchObject({ state: "failed", failureCause: "setup", returnState: "offered" });
    // Provably never originated: no termination, and the leg holds no concurrency slot.
    expect((await db.select().from(legs).where(eq(legs.id, await externalLeg())))[0]).toMatchObject({ state: "ended", endCause: "not-originated" });
  });

  it("a lost response (5xx): uncertain, never re-sent; callbacks wait; RN-8 finds the participant by our label, binds it, and the transfer completes", async () => {
    const s = await onCall();
    await transferTo(s, { kind: "external", destinationId: await destination() });
    createReply = req => { participants.set(EXT, { hold: false, label: req.form.get("Label"), status: "connecting" }); return { status: 502 }; };
    await senderLeaves(s);
    await dispatch();
    const leg = await externalLeg();
    const [cmd] = await originations();
    expect(cmd.state).toBe("uncertain");
    fake.requests.length = 0;
    await dispatch();
    expect(creates()).toEqual([]);
    // Its ringing arrives unbound and waits (not quarantined) while the origination is in flight.
    expect((await extStatus("ringing", "1")).status).toBe(204);
    await correlateInbox(worker.engine);
    const [ringing] = await db.select().from(observationInbox).where(eq(observationInbox.eventType, "call-status"));
    expect(ringing.state).toBe("pending");
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'`;
    fake.requests.length = 0;
    expect(await reconcileUncertain(worker.engine, worker.executor, reads())).toBe(1);
    expect(fake.requests.filter(r => r.method === "GET").map(r => r.path)).toEqual([`${PARTICIPANTS}/${leg}`]);
    expect((await originations())[0].state).toBe("accepted");
    expect(await events("origination.correlated")).toEqual([expect.objectContaining({ legId: leg, by: "participant-label" })]);
    expect((await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourId, leg), eq(adapterBindings.ourKind, "leg")))).map(b => b.providerId)).toEqual([EXT]);
    await extJoin(s, leg);
    await correlateInbox(worker.engine);
    expect(await transfer()).toMatchObject({ state: "completed" });
  });

  it("a lost response after the transfer failed: no participant by that label, the Calls list (PageSize ≤ 20) finds the one call, binds it, and ends it", async () => {
    const s = await onCall();
    await transferTo(s, { kind: "external", destinationId: await destination() });
    createReply = () => ({ status: 504 });
    await senderLeaves(s);
    await dispatch();
    const leg = await externalLeg();
    await age("initiated_at", 10.5);
    await sweepTransfers(worker.engine);
    expect(await transfer()).toMatchObject({ state: "failed", failureCause: "setup" });
    const start = new Date(Date.now() + 1000).toUTCString().replace("GMT", "+0000");
    listed = [{ sid: EXT, to: DEST, from: TX.number, status: "in-progress", start_time: start },
      // Not ours: before our first dispatch, and to another number.
      { sid: "v3:OldCallOldCallOldCallOld_0123456789", to: DEST, from: TX.number, status: "completed", start_time: "Mon, 05 Oct 2026 09:00:00 +0000" }];
    calls.set(EXT, "in-progress");
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'`;
    fake.requests.length = 0;
    expect(await reconcileUncertain(worker.engine, worker.executor, reads())).toBe(1);
    const list = fake.requests.find(r => r.method === "GET" && r.path === `${ACCT}/Calls`)!;
    expect(Object.fromEntries(list.query)).toMatchObject({ To: DEST, From: TX.number, PageSize: "20" });
    expect(list.query.get("StartTime>")).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/);
    expect(await events("origination.correlated")).toEqual([expect.objectContaining({ legId: leg, by: "call-list" })]);
    // The termination the failed transfer queued could not be sent unbound; bound now, it goes.
    fake.requests.length = 0;
    await dispatch();
    expect(callPosts()).toEqual([{ path: `${ACCT}/Calls/${EXT}`, form: { Status: "completed" } }]);
  });

  it("two unbound candidates in the Calls list bind nothing (ambiguous)", async () => {
    const s = await onCall();
    await transferTo(s, { kind: "external", destinationId: await destination() });
    createReply = () => ({ status: 504 });
    await senderLeaves(s);
    await dispatch();
    const start = new Date(Date.now() + 1000).toUTCString().replace("GMT", "+0000");
    listed = [EXT, "v3:OtherCallOtherCallOther_0123456789"].map(sid => ({ sid, to: DEST, from: TX.number, status: "in-progress", start_time: start }));
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'`;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect((await originations())[0].state).toBe("uncertain");
    expect(await db.select().from(adapterBindings).where(and(eq(adapterBindings.ourKind, "leg"), dsql`provider_id LIKE 'v3:%Other%'`))).toEqual([]);
  });

  it("TX-1: the caller hangs up while it rings — the transfer is cancelled, not failed, and the ringing leg is ended (Calls update)", async () => {
    const s = await toExternal();
    await extStatus("ringing", "1");
    await correlateInbox(worker.engine);
    // The room's end as the real calls delivered it: the caller's leave, then the conference's end, no reason on either.
    await conference("participant-leave", "5", { FriendlyName: s.call.mediaSessionId, ParticipantLabel: s.call.legId });
    await conference("conference-end", "6", { FriendlyName: s.call.mediaSessionId, ParticipantLabel: s.call.legId });
    await correlateInbox(worker.engine);
    await sweepTransfers(worker.engine);
    expect(await transfer()).toMatchObject({ state: "cancelled" });
    expect(await events("transfer.failed")).toEqual([]);
    fake.requests.length = 0;
    await dispatch();
    expect(callPosts()).toEqual([{ path: `${ACCT}/Calls/${EXT}`, form: { Status: "completed" } }]);
  });

  it("after it connected: the external party hanging up rescues the caller (held again, back on the queue); the cap ends the leg on our clock", async () => {
    const s = await toExternal(1);
    const leg = await externalLeg();
    await extStatus("ringing", "1");
    await extJoin(s, leg);
    await correlateInbox(worker.engine);
    await dispatch();
    await age("accepted_at", 61);
    await sweepTransfers(worker.engine);
    expect(await events("transfer.external_capped")).toHaveLength(1);
    fake.requests.length = 0;
    await dispatch();
    expect(callPosts()).toEqual([{ path: `${ACCT}/Calls/${EXT}`, form: { Status: "completed" } }]);
    await conference("participant-leave", "5", { CallSid: EXT, ConnectionId: TX.app, FriendlyName: s.call.mediaSessionId, ParticipantLabel: leg });
    await correlateInbox(worker.engine);
    // 5f review I2: nothing from the room says it is ending — the rescue waits ≈ 2 s for the sweep.
    expect(await events("interaction.rescued")).toEqual([]);
    await sql`UPDATE transfers SET external_ended_at = external_ended_at - interval '3 seconds'`;
    await sweepTransfers(worker.engine);
    expect(await events("interaction.rescued")).toEqual([expect.objectContaining({ cause: "transferee-departed" })]);
    expect((await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).map(v => v.state)).toEqual(["waiting"]);
    fake.requests.length = 0;
    await dispatch();
    expect(holdPosts().map(p => p.form.Hold)).toEqual(["true"]);
  });
});

describe("review E7: the external leg's loose ends on Telnyx", () => {
  const FOREIGN = { ConnectionId: "5555555555" };
  const live = async () => (await db.execute<{ n: number }>(dsql`SELECT ${liveExternalLegsSql("cli_tx")} AS n`))[0].n;

  it("C1: callbacks naming a ConnectionId not ours — the caller comes back, Cape hangs the leg up, and once Telnyx reads the call ended the leg holds no concurrency slot", async () => {
    const s = await toExternal();
    const leg = await externalLeg();
    // Its ringing and final status are signed by Telnyx but name another connection: refused attribution (quarantined).
    await extStatus("ringing", "1", FOREIGN);
    await correlateInbox(worker.engine);
    await age("initiated_at", 10.5);
    await sweepTransfers(worker.engine);
    expect(await transfer()).toMatchObject({ state: "failed", failureCause: "setup", returnTarget: "originator", returnState: "offered" });
    expect(await listOffers("tnt_tx", s.a.userId)).toEqual([expect.objectContaining({ interactionId: s.call.interactionId })]);
    fake.requests.length = 0;
    await dispatch();
    expect(callPosts()).toEqual([{ path: `${ACCT}/Calls/${EXT}`, form: { Status: "completed" } }]);
    await extStatus("completed", "2", FOREIGN);
    await correlateInbox(worker.engine);
    expect((await db.select().from(legs).where(eq(legs.id, leg)))[0].state).not.toBe("ended");
    expect(await live()).toBe(1);
    // The hang-up's effect never arrives on our route; its deadline opens the record, and RN-8 reads the call.
    calls.set(EXT, "completed");
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE kind = 'terminate-obsolete-leg'`;
    await sweepDeadlines(worker.engine);
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '61 seconds', dispatched_at = dispatched_at - interval '61 seconds'`;
    fake.requests.length = 0;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect(fake.requests.filter(r => r.method === "GET").map(r => r.path)).toContain(`${ACCT}/Calls/${EXT}`);
    expect((await db.select().from(legs).where(eq(legs.id, leg)))[0]).toMatchObject({ state: "ended", endInitiator: "unknown" });
    expect(await live()).toBe(0);
    expect(await events("transfer.external_leg_settled_by_read")).toEqual([expect.objectContaining({ legId: leg, callStatus: "completed" })]);
  });

  it("C1: a call Telnyx no longer knows (404) settles the same way", async () => {
    await toExternal();
    const leg = await externalLeg();
    await age("initiated_at", 10.5);
    await sweepTransfers(worker.engine);
    await dispatch();
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE kind = 'terminate-obsolete-leg'`;
    await sweepDeadlines(worker.engine);
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '61 seconds', dispatched_at = dispatched_at - interval '61 seconds'`;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect((await db.select().from(legs).where(eq(legs.id, leg)))[0].state).toBe("ended");
    expect(await live()).toBe(0);
  });

  it("C1: a call Telnyx still reads as up keeps its slot — the read settles nothing", async () => {
    await toExternal();
    const leg = await externalLeg();
    await age("initiated_at", 10.5);
    await sweepTransfers(worker.engine);
    await dispatch();
    calls.set(EXT, "in-progress");
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE kind = 'terminate-obsolete-leg'`;
    await sweepDeadlines(worker.engine);
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '61 seconds', dispatched_at = dispatched_at - interval '61 seconds'`;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect((await db.select().from(legs).where(eq(legs.id, leg)))[0].state).not.toBe("ended");
    expect(await live()).toBe(1);
  });

  it("C2: the participant-by-label read failing (5xx) falls through to the Calls list, which binds the one call", async () => {
    const s = await onCall();
    await transferTo(s, { kind: "external", destinationId: await destination() });
    createReply = () => ({ status: 504 });
    await senderLeaves(s);
    await dispatch();
    const leg = await externalLeg();
    labelReadStatus = 500;
    listed = [{ sid: EXT, to: DEST, from: TX.number, status: "in-progress", start_time: new Date(Date.now() + 1000).toUTCString().replace("GMT", "+0000") }];
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'`;
    fake.requests.length = 0;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect(fake.requests.filter(r => r.method === "GET").map(r => r.path)).toEqual([`${PARTICIPANTS}/${leg}`, PARTICIPANTS, `${ACCT}/Calls`]);
    expect((await originations())[0].state).toBe("accepted");
    expect(await events("origination.correlated")).toEqual([expect.objectContaining({ legId: leg, by: "call-list" })]);
  });

  it("C3: ending an external leg Telnyx answers in 3 s is accepted, not left uncertain at the client's 2 s default", async () => {
    const s = await toExternal();
    await extStatus("ringing", "1");
    await correlateInbox(worker.engine);
    await conference("participant-leave", "5", { FriendlyName: s.call.mediaSessionId, ParticipantLabel: s.call.legId });
    await conference("conference-end", "6", { FriendlyName: s.call.mediaSessionId, ParticipantLabel: s.call.legId });
    await correlateInbox(worker.engine);
    // Scaled down, as the create above: a 300 ms answer past a 200 ms client default; the 3 s is executor.test.ts's.
    callUpdateDelayMs = 300;
    const leg = await externalLeg();
    await dispatch(200);
    const ends = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "leg.terminate-obsolete" && c.desiredEffect.legId === leg);
    expect(ends.map(c => c.state)).toEqual(["accepted"]);
  });
});
