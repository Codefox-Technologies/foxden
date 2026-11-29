import { after } from "next/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { admissions, callEvents, legs } from "@/lib/db/schema/engine";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { commands, operations } from "@/lib/db/schema/executor";
import { holdSpans } from "@/lib/db/schema/hold-transfer";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { observationInbox } from "@/lib/db/schema/observations";
import { recordingSegments } from "@/lib/db/schema/recordings";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { startFakeTelnyx, type FakeTelnyx } from "@/lib/test/fake-telnyx";
import { telnyxRequest } from "@/lib/test/telnyx";
import { agentLegInstruction, conferenceEvent, inboundInstruction, recordingStatus, TX, TX_AGENT } from "@/lib/test/telnyx-fixtures";
import { acquireEngineLease } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate } from "@/lib/executor/lease";
import { testIdentity } from "@/lib/test/worker";
import { acceptService, agentJoinService, decisionService, deviceTokenService, menuService } from "@/lib/worker/service";
import { planAgentJoin, planInboundCall, planMenuChoice } from "@/lib/voice/inbound";
import { configureVoicemail, sweepQueueVisits } from "@/lib/engine/voicemail";
import { claimSession, hangUp } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { sweepDeadlines } from "@/lib/engine/deadlines";
import { applyPendingRecordingStatuses } from "@/lib/engine/recording";
import { HOLD_CAP_SECONDS, holdCall, sweepHoldCaps } from "@/lib/engine/hold";
import { callDetail } from "@/lib/calls/query";
import { listOffers } from "@/lib/agent/session";
import { dispatchHolds, dispatchRedirects } from "@/lib/executor/cleanup";
import { reconcileUncertain } from "@/lib/executor/reconcile";
import { TELNYX_API_ORIGIN, telnyxApi } from "@/lib/driver/telnyx/api";
import { telnyxDeviceCredentials } from "@/lib/driver/telnyx/device";
import { telnyxMutations } from "@/lib/driver/telnyx/executor";
import { connectTelnyx } from "@/lib/driver/telnyx";
import { telnyxReads } from "@/lib/driver/telnyx/reads";
import * as incoming from "./incoming/route";
import * as agentJoin from "./agent-join/route";
import * as conferenceStatus from "./conference-status/route";
import * as menuRoute from "./menu/route";
import * as recordingStatusRoute from "./recording-status/route";
import * as holdMusic from "./hold-music/route";
import * as holdAudio from "./hold-audio/route";

/**
 * Telnyx slice 4, reproduce-first: hold, the caller menu and max wait on TeXML
 * (DR §5 row 4; G2, G3). Against a loopback fake of the Telnyx API, signed as
 * Telnyx signs.
 *
 * Hold (G2): Telnyx sends no hold event, so a hold is effected only on READ
 * evidence — the participant fetched back after the update says `hold` is what
 * we asked for. A disagreeing or failed read leaves the command uncertain for
 * the RN-8 reconciler, never re-sent. A caller who lost their agent is held
 * AND put back in the queue (review E3 A1), so max wait bounds them either way.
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
let fake: FakeTelnyx;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: Awaited<ReturnType<typeof acquireExecutorLease>>; gate: ExecutorGate };
let credentials: ReturnType<typeof telnyxDeviceCredentials>;
const AGENT_JOIN_URL = `${e.BASE_URL}/api/voice/telnyx/agent-join`;
const PARTICIPANT = new RegExp(`^/v2/texml/Accounts/${TX.account}/Conferences/${TX.conference}/Participants/([^/]+)$`);

/** What the fake says the customer's participant is: `hold` as last updated, unless a test pins the read. */
let participant: { hold: boolean; status: number };
let readOverride: ((updated: boolean) => { status: number; hold?: boolean; state?: string }) | null;
/** How long the fake sits on a participant update before answering (Telnyx resolving our HoldUrl). */
let participantDelayMs = 0;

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
  // Media Storage as it answers live: `/v2/media/{name}` is the API's metadata, refused without the account's bearer.
  fake.on("GET", /^\/v2\/media\/([^/]+)$/, (req, m) => req.authorization ? { json: { data: { media_name: m[1], content_type: "application/xml" } } }
    : { status: 401, json: { errors: [{ code: "10009", title: "Authentication failed" }] } });
  // TeXML Participants update (OpenAPI `UpdateTexmlConferenceParticipant`) and fetch.
  fake.on("POST", PARTICIPANT, async req => {
    if (participantDelayMs) await new Promise(resolve => setTimeout(resolve, participantDelayMs));
    if (participant.status !== 200) return { status: participant.status };
    participant.hold = req.form.get("Hold") === "true";
    return { json: { call_sid: TX.call, conference_sid: TX.conference, hold: participant.hold, muted: false, status: "in-progress" } };
  });
  fake.on("GET", PARTICIPANT, () => {
    const pinned = readOverride?.(participant.hold);
    if (pinned && pinned.status !== 200) return { status: pinned.status };
    return { json: { call_sid: TX.call, conference_sid: TX.conference, hold: pinned?.hold ?? participant.hold, muted: false, status: pinned?.state ?? "in-progress" } };
  });
}

beforeAll(async () => { fake = await startFakeTelnyx(); });
afterAll(async () => {
  await fake.close();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); fake.reset();
  participant = { hold: false, status: 200 }; readOverride = null; participantDelayMs = 0;
  serveTelnyx();
  const engine = await acquireEngineLease(testIdentity());
  const executor = await acquireExecutorLease(testIdentity(), engine, async () => false);
  const gate = new ExecutorGate(executor);
  worker = { engine, executor, gate };
  credentials = telnyxDeviceCredentials(telnyxApi({ apiKey: KEY, base: fake.url }), TX_AGENT.connection, AGENT_JOIN_URL);
  const config = { baseUrl: e.BASE_URL, accountSid: TX.account, planSecret: e.APP_SECRET };
  const plan = decisionService(engine, executor, config);
  const join = agentJoinService(engine, executor, { ...config, twimlAppSid: TX_AGENT.connection });
  const menu = menuService(engine, executor, config);
  vi.mocked(planInboundCall).mockImplementation(ctx => gate.run(() => plan(ctx.inboxId)));
  vi.mocked(planAgentJoin).mockImplementation(inboxId => gate.run(() => join(inboxId)));
  vi.mocked(planMenuChoice).mockImplementation(inboxId => gate.run(() => menu(inboxId)));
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
const dispatch = (timeoutMs?: number) => dispatchHolds(worker.engine, worker.gate, mutations(timeoutMs).hold, reads());
const holdCommands = async () => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "member.hold").sort((a, b) => Number(a.decisionSeq - b.decisionSeq));
const holdOps = async () => (await db.select().from(operations)).filter(o => o.kind === "hold-customer" || o.kind === "unhold-customer");
const participantPosts = () => fake.requests.filter(r => r.method === "POST" && PARTICIPANT.test(r.path));
const participantReads = () => fake.requests.filter(r => r.method === "GET" && PARTICIPANT.test(r.path));
const leave = (seq: string, extra: Record<string, string>) => conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status",
  conferenceEvent("participant-leave", { SequenceNumber: seq, ...extra })));

/** A HoldUrl fetched as Telnyx's TeXML fetcher fetches it: a plain GET with no credentials. Cape's routes answer in-process, Telnyx's API is the fake. */
async function fetchAsTelnyx(url: string): Promise<Response> {
  if (url === `${e.BASE_URL}/api/voice/telnyx/hold-music`) return holdMusic.GET();
  if (url === `${e.BASE_URL}/api/voice/telnyx/hold-audio`) return holdAudio.GET();
  if (url.startsWith(TELNYX_API_ORIGIN)) return fetch(fake.url + url.slice(TELNYX_API_ORIGIN.length));
  throw new Error(`a HoldUrl nothing serves: ${url}`);
}
async function agent(email = "ann@example.com") {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name: email });
  const s = await claimSession(worker.engine, id, null);
  return { userId: id, ...s };
}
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
/** A staffed call with the agent's browser leg confirmed in the room. */
async function joined(callSid = TX_AGENT.call, seq = "2", existing?: { a: Awaited<ReturnType<typeof agent>>; call: Awaited<ReturnType<typeof waitingCaller>> }) {
  const call = existing?.call ?? await waitingCaller();
  const a = existing?.a ?? await agent();
  const token = await deviceTokenService(credentials)({ ...a });
  if (token.status !== "issued") throw new Error(token.reason);
  const accepted = await acceptService(worker.engine)({ ...a, interactionId: call.interactionId });
  if (accepted.status !== "accepted") throw new Error(accepted.reason);
  const res = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(token.identity, accepted.joinToken,
    { CallSid: callSid, CallSidLegacy: callSid })));
  expect(res.status).toBe(200);
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(await res.text())![1];
  const [leg] = await db.select().from(legs).where(eq(legs.id, legId));
  expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status", conferenceEvent("participant-join",
    { CallSid: callSid, CallSidLegacy: callSid, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId,
      ParticipantLabel: legId, SequenceNumber: seq })))).status).toBe(204);
  await correlateInbox(worker.engine);
  return { call, a, leg, credential: token };
}

describe("slice 4: Hold on Telnyx — participant update, effected only on read evidence (G2)", () => {
  it("a hold update Telnyx answers in 2.5 s (real call 1 Oct 2026) is accepted and effected, not abandoned at the client's 2 s default", async () => {
    const { call, a } = await joined();
    // Scaled down, so nothing waits seconds: Telnyx answers in 300 ms, past a client default of 200 ms. The hold still
    // lands only because it names its own timeout; that its timeout outlasts the real 2.5 s is
    // `lib/driver/telnyx/executor.test.ts`'s.
    participantDelayMs = 300;
    expect(await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true })).toEqual({ status: "ok", held: true });
    await dispatch(200);
    const [cmd] = await holdCommands();
    expect([cmd.state, cmd.failureReason]).toEqual(["accepted", null]);
    expect(participantReads()).toHaveLength(1);
    expect((await holdOps())[0]).toMatchObject({ kind: "hold-customer", state: "effected", effectObservation: "member.held.read" });
  });
  it("Hold → POST Hold=true with our hold music → the participant read back says held → effected; Resume the same way", async () => {
    const { call, a, credential } = await joined();
    expect(credential).not.toHaveProperty("holds");
    expect(await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true })).toEqual({ status: "ok", held: true });
    fake.requests.length = 0;
    await dispatch();
    const posts = participantPosts();
    expect(posts.map(r => r.path)).toEqual([`/v2/texml/Accounts/${TX.account}/Conferences/${TX.conference}/Participants/${TX.call}`]);
    expect(Object.fromEntries(posts[0].form)).toEqual({ Hold: "true", HoldUrl: `${e.BASE_URL}/api/voice/telnyx/hold-music`, HoldMethod: "GET" });
    expect(participantReads()).toHaveLength(1);
    const [cmd] = await holdCommands();
    expect(cmd.state).toBe("accepted");
    const [op] = await holdOps();
    expect(op).toMatchObject({ kind: "hold-customer", state: "effected", effectObservation: "member.held.read" });
    const [span] = await db.select().from(holdSpans);
    expect(span.heldConfirmedAt).not.toBeNull();
    expect(span.heldAt).toBeNull(); // requested-at / confirmed-by-read-at, never a provider-asserted time
    const held = (await db.select().from(callEvents).where(eq(callEvents.interactionId, call.interactionId))).filter(x => x.type === "member.held");
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ timingQuality: "unknown", payload: expect.objectContaining({ evidence: "read-after-write" }) });

    // Nothing is sent twice: a second pass finds nothing pending.
    fake.requests.length = 0;
    await dispatch();
    expect(fake.requests).toEqual([]);

    expect(await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: false })).toEqual({ status: "ok", held: false });
    await dispatch();
    expect(Object.fromEntries(participantPosts()[0].form)).toEqual({ Hold: "false" });
    expect((await holdOps()).map(o => [o.kind, o.state])).toEqual(expect.arrayContaining([["hold-customer", "effected"], ["unhold-customer", "effected"]]));
    const [closed] = await db.select().from(holdSpans);
    expect(closed).toMatchObject({ closeReason: "unheld" });
    expect(closed.unheldConfirmedAt).not.toBeNull();
  });

  it("7 Oct 2026 regression: the HoldUrl is a document Telnyx can fetch with no credentials, and so is the audio it loops", async () => {
    const { call, a } = await joined();
    const instance = connectTelnyx({ ...e, CAPE_TELNYX_API_BASE: fake.url })!;
    expect(await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true })).toEqual({ status: "ok", held: true });
    fake.requests.length = 0;
    await dispatchHolds(worker.engine, worker.gate, instance.mutations.hold, reads());
    expect((await holdOps())[0]).toMatchObject({ kind: "hold-customer", state: "effected" });
    const doc = await fetchAsTelnyx(participantPosts()[0].form.get("HoldUrl")!);
    expect(doc.status).toBe(200);
    const play = /<Play loop="\d+">([^<]+)<\/Play>/.exec(await doc.text());
    expect(play).not.toBeNull();
    const audio = await fetchAsTelnyx(play![1]);
    expect([audio.status, audio.headers.get("content-type")]).toEqual([200, "audio/wav"]);
  });

  it("a read that disagrees leaves the hold uncertain (never effected, never re-sent); the RN-8 read that finds it held effects it", async () => {
    const { call, a } = await joined();
    readOverride = () => ({ status: 200, hold: false });
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true });
    await dispatch();
    expect((await holdCommands()).map(c => [c.state, c.failureReason])).toEqual([["uncertain", "hold_read_disagrees"]]);
    expect((await holdOps())[0].state).toBe("in_flight");
    expect((await db.select().from(holdSpans))[0].heldConfirmedAt).toBeNull();
    fake.requests.length = 0;
    await dispatch();
    expect(participantPosts()).toEqual([]);

    // RN-8's 10 s lookup reads the participant again; it is held now.
    readOverride = null;
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'`;
    expect(await reconcileUncertain(worker.engine, worker.executor, reads())).toBe(1);
    expect(participantPosts()).toEqual([]);
    expect((await holdCommands())[0].state).toBe("accepted");
    expect((await holdOps())[0].state).toBe("effected");
    expect((await db.select().from(holdSpans))[0].heldConfirmedAt).not.toBeNull();
  });

  it("a failed update (5xx) is uncertain and never repeated; nothing is read for a request the provider did not take", async () => {
    const { call, a } = await joined();
    participant.status = 500;
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true });
    await dispatch();
    expect((await holdCommands()).map(c => c.state)).toEqual(["uncertain"]);
    expect(participantReads()).toEqual([]); // no effect to read for a request the provider did not take
    fake.requests.length = 0;
    await dispatch();
    expect(fake.requests).toEqual([]);
  });

  it("E3 C1: a read of a participant whose status is `completed` (it has left, and reads hold:false) is absent-now, never an unhold's proof", async () => {
    const { call, a } = await joined();
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true });
    await dispatch();
    readOverride = () => ({ status: 200, hold: false, state: "completed" });
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: false });
    await dispatch();
    expect((await holdCommands()).map(c => [c.desiredEffect.hold, c.state, c.failureReason])).toEqual([[true, "accepted", null], [false, "uncertain", "hold_read_absent"]]);
  });

  it.each([[503, "hold_effect_unread"], [404, "hold_read_absent"]] as const)("an accepted update whose read-back answers %i is uncertain (%s); the operation keeps waiting", async (status, reason) => {
    const { call, a } = await joined();
    readOverride = () => ({ status });
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true });
    await dispatch();
    expect((await holdCommands()).map(c => [c.state, c.failureReason])).toEqual([["uncertain", reason]]);
    expect((await holdOps())[0].state).toBe("in_flight");
    fake.requests.length = 0;
    await dispatch();
    expect(participantPosts()).toEqual([]);
  });

  it("auto-hold after an agent refresh: the lost leg holds the caller (read-proven) and re-queues them; the re-attached agent's join answers the visit and unholds", async () => {
    const { call, a, leg } = await joined();
    expect((await leave("3", { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, ConnectionId: TX_AGENT.connection,
      FriendlyName: call.mediaSessionId, ParticipantLabel: leg.id })).status).toBe(204);
    await correlateInbox(worker.engine);
    expect((await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).map(v => v.state)).toEqual(["waiting"]);
    await dispatch();
    expect(Object.fromEntries(participantPosts()[0].form)).toMatchObject({ Hold: "true" });
    expect((await holdOps()).map(o => [o.kind, o.state])).toEqual([["hold-customer", "effected"]]);
    expect((await db.select().from(holdSpans))[0]).toMatchObject({ cause: "reattach" });
    expect((await listOffers("tnt_tx")).map(o => o.interactionId)).toEqual([call.interactionId]);

    // The reloaded console re-attaches: its confirmed join unholds the caller.
    const second = "v3:SecondLegSecondLegSecond_0123";
    await joined(second, "4", { a, call });
    fake.requests.length = 0;
    await dispatch();
    expect(Object.fromEntries(participantPosts()[0].form)).toEqual({ Hold: "false" });
    expect((await holdOps()).map(o => [o.kind, o.state]).sort()).toEqual([["hold-customer", "effected"], ["unhold-customer", "effected"]]);
    // The re-attach answered the rescue visit, so max wait no longer applies.
    expect((await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).map(v => [v.state, v.exitReason])).toEqual([["left", "answered"]]);
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '1 hour'`;
    await sweepQueueVisits(worker.engine);
    expect((await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect")).toEqual([]);
  });

  it("a superseded console (a new claim) holds the caller on Telnyx now, and re-queues them (E3 A1)", async () => {
    const { a } = await joined();
    await claimSession(worker.engine, a.userId, null);
    await dispatch();
    expect((await holdOps()).map(o => [o.kind, o.state])).toEqual([["hold-customer", "effected"]]);
    expect((await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).map(v => v.state)).toEqual(["waiting"]);
  });

  it("E3 A1: a PROVEN reattach hold with nobody coming back → max wait redirects the held caller to voicemail at 120 s", async () => {
    const { call, leg } = await joined();
    await leave("3", { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId, ParticipantLabel: leg.id });
    await correlateInbox(worker.engine);
    await dispatch();
    expect((await holdOps()).map(o => [o.kind, o.state])).toEqual([["hold-customer", "effected"]]);
    expect(participant.hold).toBe(true);
    const rescued = (await db.select().from(callEvents)).filter(x => x.type === "interaction.rescued");
    expect(rescued.map(x => x.payload)).toEqual([expect.objectContaining({ cause: "agent-lost" })]);
    // 119 s: still waiting, still held.
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '119 seconds' WHERE cause = 'rescue'`;
    await sweepQueueVisits(worker.engine);
    expect((await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect")).toEqual([]);
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '2 seconds' WHERE cause = 'rescue'`;
    await sweepQueueVisits(worker.engine);
    fake.on("POST", /^\/v2\/texml\/Accounts\/[^/]+\/Calls\/[^/]+$/, () => ({ json: { sid: TX.call } }));
    fake.requests.length = 0;
    await dispatchRedirects(worker.engine, worker.gate, mutations().redirect);
    expect(fake.requests.filter(r => r.method === "POST").map(r => r.form.get("Texml"))).toEqual([expect.stringContaining("<Record")]);
    expect((await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).map(v => [v.state, v.exitReason])).toEqual([["left", "timed-out"]]);
  });

  it("a lost agent's hold never proven by its deadline: the caller is already re-queued; max wait redirects to voicemail past the uncertain hold", async () => {
    const { call, leg } = await joined();
    readOverride = () => ({ status: 200, hold: false });
    await leave("3", { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId, ParticipantLabel: leg.id });
    await correlateInbox(worker.engine);
    await dispatch();
    expect((await holdCommands()).map(c => c.state)).toEqual(["uncertain"]);
    expect(await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).toHaveLength(1);
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE kind = 'hold-customer'`;
    await sweepDeadlines(worker.engine);
    expect((await holdOps())[0]).toMatchObject({ state: "failed", failureReason: "effect_deadline_exceeded" });
    const visits = await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"));
    expect(visits.map(v => [v.state, v.maxWaitSeconds])).toEqual([["waiting", 120]]);
    const rescued = (await db.select().from(callEvents)).filter(x => x.type === "interaction.rescued");
    expect(rescued.map(x => x.payload)).toEqual([expect.objectContaining({ cause: "agent-lost" })]);
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '121 seconds' WHERE cause = 'rescue'`;
    await sweepQueueVisits(worker.engine);
    fake.on("POST", /^\/v2\/texml\/Accounts\/[^/]+\/Calls\/[^/]+$/, () => ({ json: { sid: TX.call } }));
    fake.requests.length = 0;
    await dispatchRedirects(worker.engine, worker.gate, mutations().redirect);
    // The unproven hold is still uncertain — and does not fence the redirect out (it would strand the caller).
    expect((await holdCommands()).map(c => c.state)).toEqual(["uncertain"]);
    expect(fake.requests.filter(r => r.method === "POST").map(r => r.form.get("Texml"))).toEqual([expect.stringContaining("<Record")]);
    expect((await db.select().from(callEvents)).filter(x => x.type === "voicemail.redirect_refused")).toEqual([]);
  });

  it("an agent's own Hold that fails its deadline does NOT re-queue: the agent is still on the call", async () => {
    const { call, a } = await joined();
    readOverride = () => ({ status: 200, hold: false });
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true });
    await dispatch();
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE kind = 'hold-customer'`;
    await sweepDeadlines(worker.engine);
    expect(await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).toEqual([]);
  });

  it("the hold music: a TeXML document looping our own generated WAV, both public and bounded", async () => {
    const doc = await (await holdMusic.GET()).text();
    expect(doc).toBe(`<?xml version="1.0" encoding="UTF-8"?><Response><Play loop="900">${e.BASE_URL}/api/voice/telnyx/hold-audio</Play></Response>`);
    // B3: a finite count (Telnyx documents `loop="0"` as "indefinitely" only for `ringTone`) that outlasts the hold cap twice over.
    expect(900 * 8).toBeGreaterThanOrEqual(2 * HOLD_CAP_SECONDS);
    const wav = await holdAudio.GET();
    expect(wav.headers.get("content-type")).toBe("audio/wav");
    const body = Buffer.from(await wav.arrayBuffer());
    expect(body.subarray(0, 4).toString()).toBe("RIFF");
    expect(body.readUInt32LE(24)).toBe(8000);
    expect(body.length).toBeLessThan(200_000);
  });
});

describe("review E3 B2: hold/unhold on a leg resolve by last intent, and an unproven hold never blocks the next", () => {
  const agentLeaves = (call: { mediaSessionId: string }, legId: string) =>
    leave("3", { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId, ParticipantLabel: legId });
  const second = "v3:SecondLegSecondLegSecond_0123";

  it("(a) an unhold decided while the reattach hold is unproven is SENT; a late read of the stale hold changes nothing; Resume is never dead", async () => {
    const { call, a, leg } = await joined();
    readOverride = () => ({ status: 200, hold: false }); // the first reads lag
    await agentLeaves(call, leg.id);
    await correlateInbox(worker.engine);
    await dispatch();
    expect((await holdCommands()).map(c => c.state)).toEqual(["uncertain"]);
    readOverride = null;
    await joined(second, "4", { a, call }); // the console re-attaches within seconds
    fake.requests.length = 0;
    await dispatch();
    expect(participantPosts().map(r => r.form.get("Hold"))).toEqual(["false"]);
    expect(participant.hold).toBe(false);
    expect((await holdCommands()).map(c => [c.desiredEffect.hold, c.state])).toEqual([[true, "uncertain"], [false, "accepted"]]);
    expect((await holdOps()).find(o => o.kind === "unhold-customer")!.state).toBe("effected");
    expect((await db.select().from(holdSpans))[0].closeReason).toBe("unheld");
    // RN-8 re-reads the stale hold later: not held, so it is not settled and nothing is sent.
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '61 seconds', dispatched_at = dispatched_at - interval '61 seconds'`;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    fake.requests.length = 0;
    await dispatch();
    expect(participantPosts()).toEqual([]);
    // Hold → Resume still works on the re-attached call.
    expect(await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true })).toEqual({ status: "ok", held: true });
    await dispatch();
    expect(await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: false })).toEqual({ status: "ok", held: false });
    await dispatch();
    expect(participantPosts().map(r => r.form.get("Hold"))).toEqual(["true", "false"]);
    expect(participant.hold).toBe(false);
  });

  it("(a') a stale hold proven late by RN-8 after its unhold took is settled as a command but does not re-open the span", async () => {
    const { call, a, leg } = await joined();
    readOverride = () => ({ status: 200, hold: false });
    await agentLeaves(call, leg.id);
    await correlateInbox(worker.engine);
    await dispatch();
    await joined(second, "4", { a, call });
    await dispatch(); // the unhold: read says false (pinned) → effected
    readOverride = () => ({ status: 200, hold: true }); // a contradictory late read of the stale hold
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'`;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect((await holdCommands()).map(c => [c.desiredEffect.hold, c.state])).toEqual([[true, "accepted"], [false, "accepted"]]);
    expect((await db.select().from(callEvents)).filter(x => x.type === "member.held")).toEqual([]);
    expect((await db.select().from(holdSpans))[0].closeReason).toBe("unheld");
  });

  it("(b) a hold that is never proven (unresolved) does not fence out the rescue agent's unhold", async () => {
    const { call, a, leg } = await joined();
    readOverride = () => ({ status: 200, hold: false }); // held, but the read never says so
    await agentLeaves(call, leg.id);
    await correlateInbox(worker.engine);
    await dispatch();
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second'`;
    await sweepDeadlines(worker.engine);
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '31 minutes', dispatched_at = dispatched_at - interval '31 minutes'`;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect((await holdCommands()).map(c => c.state)).toEqual(["unresolved"]);
    await joined(second, "4", { a, call });
    fake.requests.length = 0;
    await dispatch();
    expect(participantPosts().map(r => r.form.get("Hold"))).toEqual(["false"]);
    expect((await holdCommands()).map(c => [c.desiredEffect.hold, c.state])).toEqual([[true, "unresolved"], [false, "accepted"]]);
  });

  it("(c) Resume while the Hold is still unsent supersedes it: the hold is cancelled, only Hold=false is sent", async () => {
    const { call, a } = await joined();
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true });
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: false });
    fake.requests.length = 0;
    await dispatch();
    expect(participantPosts().map(r => r.form.get("Hold"))).toEqual(["false"]);
    expect((await holdCommands()).map(c => [c.desiredEffect.hold, c.state, c.failureReason])).toEqual([
      [true, "cancelled", "superseded_by_later_hold_intent"], [false, "accepted", null]]);
    expect((await holdOps()).map(o => [o.kind, o.state]).sort()).toEqual([["hold-customer", "cancelled"], ["unhold-customer", "effected"]]);
    expect((await db.select().from(holdSpans))[0].closeReason).toBe("unheld");
    // A cancelled hold's operation is not failed later by the deadline sweep.
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second'`;
    await sweepDeadlines(worker.engine);
    expect((await holdOps()).find(o => o.kind === "hold-customer")!.state).toBe("cancelled");
  });

  it("(d) a Resume whose unhold never took is not a no-op: pressing it again asks again", async () => {
    const { call, a } = await joined();
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true });
    await dispatch();
    readOverride = () => ({ status: 200, hold: true }); // the unhold does not take
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: false });
    await dispatch();
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE kind = 'unhold-customer'`;
    await sweepDeadlines(worker.engine);
    readOverride = null;
    fake.requests.length = 0;
    expect(await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: false })).toEqual({ status: "ok", held: false });
    await dispatch();
    expect(participantPosts().map(r => r.form.get("Hold"))).toEqual(["false"]);
    expect((await holdCommands()).map(c => [c.desiredEffect.hold, c.state])).toEqual([[true, "accepted"], [false, "uncertain"], [false, "accepted"]]);
  });
});

describe("founder ruling 30 Sep: an agent's hold lasts at most HOLD_CAP_SECONDS (Telnyx)", () => {
  it("at the cap the call is taken from the agent and the held caller is re-queued (max wait → voicemail); the console is told", async () => {
    expect(HOLD_CAP_SECONDS).toBe(3600);
    const { call, a, leg } = await joined();
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true });
    await dispatch();
    expect(participant.hold).toBe(true);
    // 59 minutes: nothing.
    await sql`UPDATE hold_spans SET requested_at = requested_at - interval '59 minutes'`;
    await sweepHoldCaps(worker.engine);
    expect((await db.select().from(callEvents)).filter(x => x.type === "hold.capped")).toEqual([]);
    await sql`UPDATE hold_spans SET requested_at = requested_at - interval '1 minute'`;
    await sweepHoldCaps(worker.engine);
    await sweepHoldCaps(worker.engine); // once only
    const capped = (await db.select().from(callEvents)).filter(x => x.type === "hold.capped");
    expect(capped.map(x => x.payload)).toEqual([expect.objectContaining({ holdCapSeconds: 3600, agentLegIds: [leg.id], reason: "hold_cap_reached" })]);
    expect((await db.select().from(admissions).where(eq(admissions.legId, leg.id)))[0].state).toBe("refused");
    expect((await db.select().from(commands)).filter(c => c.desiredEffect.kind === "leg.terminate-obsolete").map(c => c.desiredEffect.legId)).toEqual([leg.id]);
    expect((await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).map(v => [v.state, v.maxWaitSeconds])).toEqual([["waiting", 120]]);
    expect((await db.select().from(callEvents)).filter(x => x.type === "interaction.rescued").map(x => x.payload))
      .toEqual([expect.objectContaining({ cause: "hold-cap" })]);
    // Still held: no unhold was decided.
    expect((await holdCommands()).map(c => c.desiredEffect.hold)).toEqual([true]);
    // The agent's console: not theirs to re-attach, their Hang up does not end the caller, Hold says not_your_call, the detail says why.
    await leave("3", { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId, ParticipantLabel: leg.id });
    await correlateInbox(worker.engine);
    expect((await listOffers("tnt_tx", a.userId)).map(o => [o.interactionId, o.reattach])).toEqual([[call.interactionId, false]]);
    expect(await hangUp(worker.engine, { ...a, interactionId: call.interactionId })).toEqual({ status: "refused", reason: "not_on_call" });
    expect(await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: false })).toEqual({ status: "refused", reason: "not_your_call" });
    const detail = await callDetail({ id: a.userId, role: "agent" }, call.interactionId);
    expect(detail?.takenAway).toBe("hold-cap");
    expect(detail?.timeline.map(t => t.type)).toContain("hold.capped");
    // Nobody answers: max wait redirects the held caller to voicemail.
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '121 seconds' WHERE cause = 'rescue'`;
    await sweepQueueVisits(worker.engine);
    fake.on("POST", /^\/v2\/texml\/Accounts\/[^/]+\/Calls\/[^/]+$/, () => ({ json: { sid: TX.call } }));
    fake.requests.length = 0;
    await dispatchRedirects(worker.engine, worker.gate, mutations().redirect);
    expect(fake.requests.filter(r => r.method === "POST").map(r => r.form.get("Texml"))).toEqual([expect.stringContaining("<Record")]);
  });

  it("an agent who answers the capped caller from the queue unholds them", async () => {
    const { call, a } = await joined();
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true });
    await dispatch();
    await sql`UPDATE hold_spans SET requested_at = requested_at - interval '61 minutes'`;
    await sweepHoldCaps(worker.engine);
    await leave("3", { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId,
      ParticipantLabel: (await db.select().from(legs).where(eq(legs.role, "agent")))[0].id });
    await correlateInbox(worker.engine);
    const b = await agent("bea@example.com");
    await joined("v3:SecondLegSecondLegSecond_0123", "4", { a: b, call });
    fake.requests.length = 0;
    await dispatch();
    expect(participantPosts().map(r => r.form.get("Hold"))).toEqual(["false"]);
    expect(participant.hold).toBe(false);
    expect((await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).map(v => [v.state, v.exitReason])).toEqual([["left", "answered"]]);
  });

  it("a reattach hold is never capped (max wait bounds it)", async () => {
    const { call, leg } = await joined();
    await leave("3", { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId, ParticipantLabel: leg.id });
    await correlateInbox(worker.engine);
    await dispatch();
    await sql`UPDATE hold_spans SET requested_at = requested_at - interval '2 hours'`;
    await sweepHoldCaps(worker.engine);
    expect((await db.select().from(callEvents)).filter(x => x.type === "hold.capped")).toEqual([]);
  });

  it("a hold the agent resumed is never capped", async () => {
    const { call, a } = await joined();
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true });
    await dispatch();
    await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: false });
    await dispatch();
    await sql`UPDATE hold_spans SET requested_at = requested_at - interval '2 hours'`;
    await sweepHoldCaps(worker.engine);
    expect((await db.select().from(callEvents)).filter(x => x.type === "hold.capped")).toEqual([]);
  });
});

describe("slice 4: the caller menu on TeXML (<Gather>)", () => {
  async function menuNumber() {
    await staffTenant("tnt_tx");
    await db.update(numbers).set({ menuTemplate: "menu", menuSettings: { prompt: "For sales press 1. To leave a message press 2.",
      options: [{ digit: "1", label: "Sales", target: { kind: "queue" } }, { digit: "2", label: "Message", target: { kind: "voicemail" } }], timeoutSeconds: 7 } })
      .where(eq(numbers.id, "num_tx"));
    const res = await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()));
    expect(res.status).toBe(200);
    return res.text();
  }
  const choose = (over: Record<string, string>) => menuRoute.POST(telnyxRequest("/api/voice/telnyx/menu",
    { AccountSid: TX.account, CallSid: TX.call, CallSidLegacy: TX.call, From: TX.caller, To: TX.number, ...over }));

  it("a staffed menu-routed number answers with the Gather, its action and the no-input Redirect on /api/voice/telnyx/menu", async () => {
    const action = `${e.BASE_URL}/api/voice/telnyx/menu`;
    expect(await menuNumber()).toBe(`<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="dtmf" numDigits="1" timeout="7" action="${action}" method="POST"><Say voice="Polly.Ayanda-Neural">For sales press 1. To leave a message press 2.</Say></Gather><Redirect method="POST">${action}</Redirect></Response>`);
    expect((await db.select().from(commands)).map(c => c.desiredEffect.kind)).toEqual(["menu.answer"]);
  });

  it("digit 1 → the queue join (TeXML conference); the menu command is effected by the request; a second request is refused", async () => {
    await menuNumber();
    const res = await choose({ Digits: "1" });
    expect(res.status).toBe(200);
    const doc = await res.text();
    expect(doc).toContain("<Conference");
    expect(doc).toContain(`${e.BASE_URL}/api/voice/telnyx/conference-status`);
    const menu = (await db.select().from(commands)).find(c => c.desiredEffect.kind === "menu.answer")!;
    expect(menu.state).toBe("accepted");
    const chosen = (await db.select().from(callEvents)).filter(x => x.type === "menu.chosen");
    expect(chosen.map(x => x.payload)).toEqual([expect.objectContaining({ result: "chosen", digit: "1" })]);
    expect((await choose({ Digits: "1" })).status).toBe(409);
  });

  it("digit 2 → Cape's voicemail (mono WAV, Telnyx callbacks)", async () => {
    await menuNumber();
    const doc = await (await choose({ Digits: "2" })).text();
    expect(doc).toContain(`<Record`);
    expect(doc).toContain(`channels="single"`);
    expect(doc).toContain(`recordingStatusCallback="${e.BASE_URL}/api/voice/telnyx/recording-status?segment=`);
  });

  it("no input: the trailing <Redirect>'s fetch (instruction fields, no Digits) → the queue, as on Twilio", async () => {
    await menuNumber();
    // The trailing <Redirect> fetch carries the instruction fields and no Digits.
    const noInput = await choose({ CallStatus: "in-progress", ConnectionId: TX.app, Direction: "inbound" });
    expect(noInput.status).toBe(200);
    expect(await noInput.text()).toContain("<Conference");
    const chosen = (await db.select().from(callEvents)).filter(x => x.type === "menu.chosen");
    expect(chosen.map(x => x.payload)).toEqual([expect.objectContaining({ result: "no-input", target: { kind: "queue" } })]);
  });

  it("refuses before any decision: unsigned, another account, another TeXML app, a non-v3 call id, two Digits", async () => {
    await menuNumber();
    expect((await menuRoute.POST(telnyxRequest("/api/voice/telnyx/menu", { AccountSid: TX.account, CallSid: TX.call, Digits: "1" }, { signature: null }))).status).toBe(403);
    for (const over of <Record<string, string>[]>[{ AccountSid: "00000000-0000-4000-8000-000000000000" }, { ConnectionId: "5555555555" }, { CallSid: "CA" + "0".repeat(32) }]) {
      expect((await choose({ Digits: "1", ...over })).status, JSON.stringify(over)).toBe(403);
    }
    const twoDigits = telnyxRequest("/api/voice/telnyx/menu",
      [["AccountSid", TX.account], ["CallSid", TX.call], ["Digits", "1"], ["Digits", "2"]] as unknown as Record<string, string>);
    expect((await menuRoute.POST(twoDigits)).status).toBe(403);
    expect((await db.select().from(callEvents)).filter(x => x.type === "menu.chosen")).toEqual([]);
    expect((await db.select().from(observationInbox).where(eq(observationInbox.eventType, "instruction-request:menu"))).length).toBeGreaterThan(0);
  });
});

describe("slice 4: max wait (120 s) → voicemail on Telnyx (G3)", () => {
  it("the redirect is sent once as Calls update Texml; recording.capturing effects it; a lost response is never repeated", async () => {
    const call = await waitingCaller();
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '121 seconds'`;
    await sweepQueueVisits(worker.engine);
    const [visit] = await db.select().from(queueVisits);
    expect(visit).toMatchObject({ state: "left", exitReason: "timed-out", next: "voicemail", maxWaitSeconds: 120 });
    // The provider's response is lost (a 5xx): uncertain, and never sent again.
    let calls = 0;
    fake.on("POST", /^\/v2\/texml\/Accounts\/[^/]+\/Calls\/[^/]+$/, () => (++calls === 1 ? { status: 502 } : { json: { sid: TX.call } }));
    await dispatchRedirects(worker.engine, worker.gate, mutations().redirect);
    await dispatchRedirects(worker.engine, worker.gate, mutations().redirect);
    await sweepQueueVisits(worker.engine);
    await dispatchRedirects(worker.engine, worker.gate, mutations().redirect);
    expect(calls).toBe(1);
    const redirect = (await db.select().from(commands)).find(c => c.desiredEffect.kind === "call.redirect")!;
    expect(redirect.state).toBe("uncertain");
    // The voicemail document ran after all: its recording starts (G3: the only effect evidence on Telnyx).
    const [seg] = await db.select().from(recordingSegments);
    const res = await recordingStatusRoute.POST(telnyxRequest(`/api/voice/telnyx/recording-status?segment=${seg.id}`, recordingStatus("in-progress")));
    expect(res.status).toBe(204);
    await applyPendingRecordingStatuses(worker.engine);
    const [after] = await db.select().from(commands).where(eq(commands.id, redirect.id));
    expect(after.state).toBe("accepted");
    expect((await db.select().from(operations).where(eq(operations.id, redirect.operationId)))[0].state).toBe("effected");
    expect(call.interactionId).toBeTruthy();
  });
});
