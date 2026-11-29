import { after } from "next/server";
import { eq, sql as sqlTag } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { admissions, callEvents, interactions, legs } from "@/lib/db/schema/engine";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { commands } from "@/lib/db/schema/executor";
import { consults, holdSpans, transferDestinations, transfers } from "@/lib/db/schema/hold-transfer";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { startTelnyxWorld, type Callback, type EffectKind, type TelnyxWorld } from "@/lib/test/telnyx-world";
import { telnyxRequest } from "@/lib/test/telnyx";
import { agentLegInstruction, callCompletedByCaller, conferenceEvent, inboundInstruction, TX, TX_AGENT } from "@/lib/test/telnyx-fixtures";
import { acquireEngineLease } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate, type ExecutorLease } from "@/lib/executor/lease";
import { testIdentity } from "@/lib/test/worker";
import { acceptService, agentJoinService, decisionService, deviceTokenService } from "@/lib/worker/service";
import { consultAction, consultColleague, leaveCall as leaveRelay, planAgentJoin, planInboundCall } from "@/lib/voice/inbound";
import { createSession } from "@/lib/auth/session";
import * as consultRoute from "@/app/api/agent/consult/route";
import * as statusRoute from "@/app/api/agent/status/route";
import { configureVoicemail } from "@/lib/engine/voicemail";
import { claimSession, hangUp, wrapUp } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { capHold, holdCall } from "@/lib/engine/hold";
import { sweepTransfers, transferCall, transferTargets } from "@/lib/engine/transfer";
import { cancelConsult, completeConsult, conferenceConsult, configureConsult, consultCall, leaveCall, readConsultView, sweepConsults } from "@/lib/engine/consult";
import { liveExternalLegsSql, recentExternalSql } from "@/lib/engine/external-transfer";
import { listOffers } from "@/lib/agent/session";
import { dispatchCleanup, dispatchHolds, dispatchOriginations } from "@/lib/executor/cleanup";
import { callDetail } from "@/lib/calls/query";
import { normalizePendingCallStatus } from "@/lib/driver/intake/call-status";
import { normalizePendingConference } from "@/lib/driver/intake/conference";
import { telnyxApi } from "@/lib/driver/telnyx/api";
import { telnyxDeviceCredentials } from "@/lib/driver/telnyx/device";
import { telnyxDriver } from "@/lib/driver/telnyx";
import { telnyxMutations } from "@/lib/driver/telnyx/executor";
import { telnyxCallStatusReader, telnyxConferenceReader } from "@/lib/driver/telnyx/fields";
import { telnyxReads } from "@/lib/driver/telnyx/reads";
import * as incoming from "./incoming/route";
import * as agentJoin from "./agent-join/route";
import * as conferenceStatus from "./conference-status/route";
import * as callStatusRoute from "./call-status/route";

/**
 * Stage 5f (plan 04 Phase 5): consult an outside number — red first, on the stateful Telnyx fake
 * (`lib/test/telnyx-world.ts`), every callback through the real signed routes.
 *
 * The consult's target is an allowlisted destination. It is dialled into the caller's own room while the agent STAYS
 * in it (C0 A1's "not while the sender is in the room" is lifted for a consult only), by the same `originateExternal`
 * as a blind external transfer: its caps, its fence, sent once. The caller is on the consult's hold meanwhile, and the
 * destination is dialled only once that hold is proven. Hand over is today's `external-anchored` transfer (TX-1, TX-2's
 * rescue and the cap apply unchanged); Back to caller ends the outside leg; Three-way unholds the caller. Decision D1:
 * the caller hanging up ends the consult.
 *
 * Engineering default (5f): the agent's line dropping mid-consult ENDS the outside leg — nobody is left in the room
 * with a stranger and a held caller — and the caller falls back exactly as a single agent's does (held, re-queued,
 * her 45 s re-attach window).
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
const A_CALL = TX_AGENT.call, A2_CALL = "v3:AnnAgainAnnAgainAnnAgain_012345678";
const DEST = "+27215550100";
let world: TelnyxWorld;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: ExecutorLease; gate: ExecutorGate };
let credentials: ReturnType<typeof telnyxDeviceCredentials>;
const AGENT_JOIN_URL = `${e.BASE_URL}/api/voice/telnyx/agent-join`;
let seq = 100;
const nextSeq = () => String(++seq);

beforeAll(async () => { world = await startTelnyxWorld(); });
afterAll(async () => {
  await world.close();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); world.reset();
  configureConsult({ assumeIsolation: false, assumeExternal: true });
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
afterEach(() => { configureConsult({ assumeIsolation: false, assumeExternal: false }); world.release(); });

const api = () => telnyxApi({ apiKey: KEY, base: world.url });
const mutations = () => telnyxMutations(api(), TX.account, e.BASE_URL);
const reads = () => telnyxReads(api(), TX.account, TX.app, TX_AGENT.connection);
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(x => x.payload);
const consult = async () => (await db.select().from(consults))[0];
const transfer = async () => (await db.select().from(transfers))[0];
const interaction = async () => (await db.select().from(interactions))[0];
const rescueVisits = async () => (await db.select().from(queueVisits)).filter(v => v.cause === "rescue");
const caller = () => world.participants.get(TX.call)!;
const effects = (kind: EffectKind) => world.effects.filter(x => x.kind === kind);
const holdsSentTo = (sid: string) => effects("hold").filter(x => x.callSid === sid).map(x => x.form.get("Hold"));
const terminated = () => effects("terminate").map(x => x.callSid);
const creates = () => effects("originate");
const admitted = async (legId: string) => (await db.select().from(admissions).where(eq(admissions.legId, legId)))[0]?.state;
const legState = async (legId: string) => (await db.select().from(legs).where(eq(legs.id, legId)))[0]?.state;
const originations = async () => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "participant.originate");

async function deliver(callbacks: Callback[] = world.drainCallbacks()) {
  for (const cb of callbacks) {
    const route = cb.route === "call-status" ? callStatusRoute : conferenceStatus;
    if (cb.route === "recording-status") continue;
    const res = await route.POST(telnyxRequest(`/api/voice/telnyx/${cb.route}`, cb.fields));
    expect(res.status).toBe(204);
  }
  await normalizePendingConference(telnyxConferenceReader([TX.app, TX_AGENT.connection]));
  await normalizePendingCallStatus(telnyxCallStatusReader([TX.app, TX_AGENT.connection]));
  await correlateInbox(worker.engine);
}
/** The executor's passes (ends, holds — read back — and originations), then whatever Telnyx says back. One dial a second
 * (`cps-token`): an earlier dial's second is made over first, so a second dial in one test goes now. */
async function settle() {
  const m = mutations();
  await dispatchCleanup(worker.engine, worker.gate, m.terminate);
  await dispatchHolds(worker.engine, worker.gate, m.hold, reads());
  await sql`UPDATE reservations SET window_start = window_start - interval '2 seconds' WHERE class = 'cps-token'`;
  await dispatchOriginations(worker.engine, worker.gate, m.originateIntoSession);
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
  const a = await agent();
  const leg = await joins(a, call, A_CALL);
  return { call, a, leg };
}
type OnCall = Awaited<ReturnType<typeof onCall>>;
async function destination(maxMinutes = 30, over: Partial<typeof transferDestinations.$inferInsert> = {}) {
  const id = over.id ?? "xtd_billingpartnerxx";
  await db.insert(transferDestinations).values({ id, tenantId: "tnt_tx", clientId: "cli_tx", label: "Billing partner", e164: DEST, maxMinutes, ...over });
  return id;
}
const askOut = (s: OnCall, destinationId: string, note: string | null = "Is the refund approved?") =>
  consultCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "external", destinationId }, note });
/** Ann consults the outside number: the caller is held (read-proven), then the destination is dialled into the room. */
async function dialling(maxMinutes = 30) {
  const s = await onCall();
  const r = await askOut(s, await destination(maxMinutes));
  if (r.status !== "accepted") throw new Error(`consult refused: ${r.reason}`);
  await settle();
  const ext = creates()[0]?.callSid;
  if (!ext) throw new Error("not dialled");
  return { ...s, consultId: r.consultId, ext, extLeg: (await consult()).targetLegId! };
}
type Dialling = Awaited<ReturnType<typeof dialling>>;
/** The outside leg's own call status, as Telnyx posts it to our call-status route. */
async function extStatus(s: Dialling, status: string) {
  const res = await callStatusRoute.POST(telnyxRequest("/api/voice/telnyx/call-status", {
    AccountSid: TX.account, CallInitiatedAt: "2026-10-15T09:00:00.000000Z", CallSid: s.ext, CallSidLegacy: s.ext, CallStatus: status,
    CallbackSource: "call-progress-events", CallerId: TX.number, ConnectionId: TX.app, From: TX.number, SequenceNumber: nextSeq(),
    Timestamp: "2026-10-15 09:00:02.000000Z", To: DEST,
    ...(status === "ringing" ? {} : { HangupCause: status === "busy" ? "user_busy" : status === "no-answer" ? "timeout" : "normal_clearing", HangupSource: "callee" }) }));
  expect(res.status).toBe(204);
  if (status !== "ringing") { world.calls.get(s.ext)!.status = status; world.participants.get(s.ext)!.status = "completed"; }
  await correlateInbox(worker.engine);
}
async function extJoins(s: Dialling) {
  world.calls.get(s.ext)!.status = "in-progress";
  world.participants.get(s.ext)!.status = "connected";
  await conference("participant-join", { CallSid: s.ext, ConnectionId: TX.app, FriendlyName: s.call.mediaSessionId, ParticipantLabel: s.extLeg, To: DEST });
}
async function extLeaves(s: Dialling) {
  world.participants.get(s.ext)!.status = "completed";
  await conference("participant-leave", { CallSid: s.ext, ConnectionId: TX.app, FriendlyName: s.call.mediaSessionId, ParticipantLabel: s.extLeg, To: DEST });
}
/** Ann talking to the outside party, the caller on the consult's hold. */
async function consultingOut(maxMinutes = 30) {
  const s = await dialling(maxMinutes);
  await extStatus(s, "ringing");
  await extJoins(s);
  return s;
}
const act = (who: Agent, consultId: string) => ({ ...who, consultId });
async function callerHangsUp(s: OnCall) {
  expect((await callStatusRoute.POST(telnyxRequest("/api/voice/telnyx/call-status", callCompletedByCaller()))).status).toBe(204);
  await conference("participant-leave", { FriendlyName: s.call.mediaSessionId, ParticipantLabel: s.call.legId });
  await conference("conference-end", { FriendlyName: s.call.mediaSessionId, ParticipantLabel: s.call.legId });
}

// ------------------------------------------------------------------ the ask

describe("5f: the ask — held first, then the outside number is dialled into the room while Ann stays", () => {
  it("the caller is held for it (span consult); only once the hold reads back is the destination dialled — one create, our label, the cap — with Ann still in the room", async () => {
    const s = await onCall();
    const dest = await destination(30);
    const r = await askOut(s, dest);
    expect(r).toMatchObject({ status: "accepted" });
    expect(await consult()).toMatchObject({ targetKind: "external", destinationId: dest, targetUserId: null, state: "holding", maxSeconds: 300 });
    expect(await originations()).toEqual([]);
    await settle();
    expect(holdsSentTo(TX.call)).toEqual(["true"]);
    expect((await db.select().from(holdSpans)).map(x => x.cause)).toEqual(["consult"]);
    const c = await consult();
    expect(c).toMatchObject({ state: "offered", targetLegId: expect.stringMatching(/^leg_/), originateCommandId: expect.stringMatching(/^cmd_/) });
    // C0 A1 lifted for a consult only: Ann is still admitted and in the room, and the destination was dialled anyway.
    expect(await admitted(s.leg)).toBe("admitted");
    expect(creates()).toHaveLength(1);
    const form = Object.fromEntries(creates()[0].form);
    expect(form).toMatchObject({ To: DEST, From: TX.number, Label: c.targetLegId, Timeout: "30", TimeLimit: "1800", Muted: "false", EarlyMedia: "false" });
    const [cmd] = await originations();
    expect(cmd.desiredEffect).toMatchObject({ purpose: "external-consult", consultId: c.id, destinationId: dest, to: DEST, legId: c.targetLegId });
    expect(cmd.effectClass).toBe("generative-chargeable");
    // Sent once: another pass sends nothing.
    await settle();
    expect(creates()).toHaveLength(1);
    expect(await events("consult.initiated")).toEqual([expect.objectContaining({ targetKind: "external", destinationId: dest, destinationLabel: "Billing partner",
      targetUserId: null })]);
    // Nobody is offered a call Ann is on (the outside party is in it).
    const b = await agent("bea@example.com");
    expect(await listOffers("tnt_tx", b.userId)).toEqual([]);
  });

  it("the console's read: Calling, then Ringing, then connected — the caller still held, Ann still with them", async () => {
    const s = await dialling();
    expect(await readConsultView(s.a.userId)).toMatchObject({ role: "originator", state: "offered", targetKind: "external", withName: "Billing partner", alerting: false });
    await extStatus(s, "ringing");
    expect(await readConsultView(s.a.userId)).toMatchObject({ state: "offered", alerting: true });
    expect(await consult()).toMatchObject({ alertedAt: expect.any(Date) });
    await extJoins(s);
    expect(await consult()).toMatchObject({ state: "connected", connectedAt: expect.any(Date) });
    expect(await legState(s.extLeg)).toBe("answered");
    expect(await readConsultView(s.a.userId)).toMatchObject({ state: "connected", withName: "Billing partner" });
    await settle();
    expect(holdsSentTo(TX.call)).toEqual(["true"]);
    expect(caller().hold).toBe(true);
    expect(await admitted(s.leg)).toBe("admitted");
    expect(await events("consult.connected")).toEqual([expect.objectContaining({ legId: s.extLeg })]);
    // The call's detail names the outside leg by its destination.
    const detail = await callDetail({ id: s.a.userId, role: "member" }, s.call.interactionId);
    expect(detail!.timeline.find(x => x.type === "member.joined" && x.legRole === "external")?.who).toBe("Billing partner");
    expect(detail!.timeline.find(x => x.type === "consult.initiated")?.who).toBe("Billing partner");
  });

  it("a caller already on Ann's hold is not held twice; the destination is dialled in the same decision", async () => {
    const s = await onCall();
    expect(await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: true })).toEqual({ status: "ok", held: true });
    await settle();
    expect(await askOut(s, await destination())).toMatchObject({ status: "accepted" });
    expect(await consult()).toMatchObject({ state: "offered" });
    expect(await originations()).toHaveLength(1);
    await settle();
    expect(holdsSentTo(TX.call)).toEqual(["true"]);
    expect(creates()).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ refusals

describe("5f: what is refused before anything is decided", () => {
  it("a destination not on this client's allowlist (another client's, archived, unknown) — no hold, no row, no dial", async () => {
    const s = await onCall();
    await db.insert(clients).values({ id: "cli_other", tenantId: "tnt_tx", name: "Other" });
    const other = await destination(30, { id: "xtd_otherclientxxxx", clientId: "cli_other", label: "Other's partner" });
    const archived = await destination(30, { id: "xtd_archivedxxxxxxx", label: "Old partner", archivedAt: new Date(), archivedBy: s.a.userId });
    for (const id of [other, archived, "xtd_nosuchdestinatn"])
      expect(await askOut(s, id)).toEqual({ status: "refused", reason: "target_unavailable" });
    expect(await db.select().from(consults)).toEqual([]);
    expect(await db.select().from(holdSpans)).toEqual([]);
    expect(await originations()).toEqual([]);
    expect((await events("consult.external_refused")).map(p => p.reason)).toEqual(["destination", "destination", "destination"]);
  });

  it("unproven: refused (consult_external_unproven) before anything — and the console's token says so; a colleague consult is unaffected", async () => {
    configureConsult({ assumeIsolation: false, assumeExternal: false });
    const saved = telnyxDriver.consultsExternal;
    onTestFinished(() => { Object.assign(telnyxDriver, { consultsExternal: saved }); });
    Object.assign(telnyxDriver, { consultsExternal: { evidenceRef: null } });
    const s = await onCall();
    expect(await askOut(s, await destination())).toEqual({ status: "refused", reason: "consult_external_unproven" });
    expect(await db.select().from(consults)).toEqual([]);
    expect(await db.select().from(holdSpans)).toEqual([]);
    expect(await deviceTokenService(credentials)({ ...s.a })).toMatchObject({ status: "issued", consultExternal: "unproven" });
    // Its own evidence alone switches it on.
    Object.assign(telnyxDriver, { consultsExternal: { evidenceRef: "test: warm-external int_x" } });
    expect(await deviceTokenService(credentials)({ ...s.a })).not.toHaveProperty("consultExternal");
    expect(await askOut(s, "xtd_billingpartnerxx")).toMatchObject({ status: "accepted" });
  });

  it("the cap: its outside leg counts toward the client's live outside legs and the day's originations; a full cap is refused visibly", async () => {
    const s = await consultingOut();
    expect(await counts()).toEqual({ live: 1, recent: 1 });
    expect(await cancelConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
    // The client's leg-concurrency cap (the `06` §11 ledger, Settings → Calling) full: the next ask is refused, and says so.
    await sql`INSERT INTO reservation_scopes (class, scope_key, cap) VALUES ('leg-concurrency', 'client:cli_tx', 0)
      ON CONFLICT (class, scope_key) DO UPDATE SET cap = EXCLUDED.cap`;
    expect(await askOut(s, "xtd_billingpartnerxx")).toEqual({ status: "refused", reason: "outside_limit" });
    expect((await events("consult.external_refused")).map(p => p.reason)).toEqual(["concurrency"]);
    expect(await db.select().from(consults)).toHaveLength(1);
  });
});

const counts = async () => (await db.execute<{ live: number; recent: number }>(sqlTag`SELECT ${liveExternalLegsSql("cli_tx")} AS live,
  ${recentExternalSql("cli_tx")} AS recent`))[0];

// ------------------------------------------------------------------ Hand over, Back to caller, Three-way

describe("5f: Hand over is today's external-anchored transfer", () => {
  it("Ann's leg ends, the caller is unheld with the outside party; a completed external-anchored transfer timed from the answer, with the cap; Ann wraps up", async () => {
    const s = await consultingOut();
    const connectedAt = (await consult()).connectedAt!;
    expect(await completeConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
    await settle();
    expect(terminated()).toEqual([A_CALL]);
    expect(caller().hold).toBe(false);
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "handed-over" });
    expect(await transfer()).toMatchObject({ kind: "external-anchored", state: "completed", consultId: s.consultId, fromUserId: s.a.userId,
      fromLegId: s.leg, destinationId: "xtd_billingpartnerxx", externalLegId: s.extLeg, maxSeconds: 1800, acceptedAt: connectedAt });
    expect(await events("transfer.completed")).toEqual([expect.objectContaining({ kind: "external-anchored", consultId: s.consultId, warm: true,
      destinationLabel: "Billing partner", externalLegId: s.extLeg })]);
    expect(await admitted(s.extLeg)).toBe("admitted");
    expect(await rescueVisits()).toEqual([]);
    // One outside leg, one origination: the transfer the hand-over made counts neither twice.
    expect(await counts()).toEqual({ live: 1, recent: 1 });
    expect(await readConsultView(s.a.userId)).toMatchObject({ state: "completed", closeReason: "handed-over", targetKind: "external" });
    // Ann is in wrap-up; her Hang up (a console that had not noticed) does not end the caller's call.
    expect(await hangUp(worker.engine, { ...s.a, interactionId: s.call.interactionId })).toEqual({ status: "refused", reason: "not_on_call" });
    const c = await agent("cal@example.com");
    expect(Object.fromEntries((await transferTargets(db, "tnt_tx", c.userId)).map(x => [x.userId, x.state]))[s.a.userId]).toBe("busy");
    expect(await wrapUp(worker.engine, { ...s.a, interactionId: s.call.interactionId, outcome: "resolved", note: null })).toMatchObject({ status: "recorded" });
    // Her leg leaving is no lost agent: nothing re-queued.
    await drops(A_CALL, s.leg, s.call);
    expect(await rescueVisits()).toEqual([]);
    expect(await completeConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "refused", reason: "consult_closed" });
  });

  it("TX-2: the outside party hanging up after the hand-over rescues the caller (held again, back on the queue, age kept)", async () => {
    const s = await consultingOut();
    await completeConsult(worker.engine, act(s.a, s.consultId));
    await settle();
    await extLeaves(s);
    // 5f review I2: the room said nothing of ending — the rescue waits ≈ 2 s for the sweep.
    expect(await events("interaction.rescued")).toEqual([]);
    await sql`UPDATE transfers SET external_ended_at = external_ended_at - interval '3 seconds'`;
    await sweepTransfers(worker.engine);
    expect(await events("interaction.rescued")).toEqual([expect.objectContaining({ cause: "transferee-departed" })]);
    expect((await rescueVisits()).map(v => v.state)).toEqual(["waiting"]);
    await settle();
    expect(holdsSentTo(TX.call)).toEqual(["true", "false", "true"]);
  });

  it("TX-1: the caller hanging up after the hand-over ends the outside leg; the cap ends it on our clock", async () => {
    const s = await consultingOut(1);
    expect(await consult()).toMatchObject({ maxSeconds: 60 });
    await completeConsult(worker.engine, act(s.a, s.consultId));
    await settle();
    await sql`UPDATE transfers SET accepted_at = accepted_at - interval '61 seconds'`;
    await sweepTransfers(worker.engine);
    expect(await events("transfer.external_capped")).toHaveLength(1);
    await settle();
    expect(terminated()).toEqual([A_CALL, s.ext]);
  });

  it("TX-1: the caller hanging up after the hand-over ends the outside leg", async () => {
    const s = await consultingOut();
    await completeConsult(worker.engine, act(s.a, s.consultId));
    await settle();
    await callerHangsUp(s);
    expect((await interaction()).state).toBe("closed");
    await settle();
    expect(terminated()).toContain(s.ext);
    expect(await rescueVisits()).toEqual([]);
  });

  it("Hand over needs the outside party on the line", async () => {
    const s = await dialling();
    expect(await completeConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "refused", reason: "not_connected" });
    expect(await conferenceConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "refused", reason: "not_connected" });
    expect(await db.select().from(transfers)).toEqual([]);
  });
});

describe("5f: Back to caller ends the outside leg", () => {
  it("after it answered: the outside leg is ended FIRST, then the caller is unheld with Ann (review M2), who may consult again", async () => {
    const s = await consultingOut();
    expect(await cancelConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
    // No unhold is even decided until the outside leg's end is seen: the outside party never hears the caller.
    expect((await db.select().from(commands)).filter(c => c.desiredEffect.kind === "member.hold" && c.desiredEffect.hold === false)).toEqual([]);
    await settle();
    await settle();
    expect(terminated()).toEqual([s.ext]);
    const order = world.effects.map(x => x.kind === "terminate" ? `end:${x.callSid}` : x.kind === "hold" ? `hold:${x.form.get("Hold")}` : null).filter(Boolean);
    expect(order.indexOf(`end:${s.ext}`)).toBeLessThan(order.lastIndexOf("hold:false"));
    expect(caller().hold).toBe(false);
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "back-to-caller" });
    expect(await admitted(s.extLeg)).toBe("refused");
    expect(await admitted(s.leg)).toBe("admitted");
    expect(await db.select().from(transfers)).toEqual([]);
    // Its own end afterwards decides nothing.
    await extLeaves(s);
    await extStatus(s, "completed");
    expect(await rescueVisits()).toEqual([]);
    expect(await events("consult.failed")).toEqual([]);
    expect(await askOut(s, "xtd_billingpartnerxx")).toMatchObject({ status: "accepted" });
  });

  it("while it still rings: the ringing leg is ended, then the caller is unheld", async () => {
    const s = await dialling();
    await extStatus(s, "ringing");
    expect(await cancelConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
    await settle();
    await settle();
    expect(terminated()).toEqual([s.ext]);
    expect(caller().hold).toBe(false);
  });

  it("before the dial went out (the hold not yet confirmed): nothing is ever dialled", async () => {
    const s = await onCall();
    const r = await askOut(s, await destination());
    if (r.status !== "accepted") throw new Error(r.reason);
    expect(await cancelConsult(worker.engine, act(s.a, r.consultId))).toEqual({ status: "ok" });
    await settle();
    expect(creates()).toEqual([]);
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "back-to-caller" });
  });

  it("the outside leg's end never seen (its termination stuck): the caller is unheld anyway 10 s on, never left held (review M2's backstop)", async () => {
    const s = await consultingOut();
    // Never applied, and answered 500 at once: the termination is left uncertain exactly as one held past the client's 5 s
    // (`dispatchCleanup` reads neither as a refusal), so the leg's end is never seen either way, with no wait.
    world.mode.terminate = "unapplied-5xx";
    expect(await cancelConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
    await settle();
    expect(caller().hold).toBe(true);
    await sql`UPDATE consults SET resolved_at = resolved_at - interval '11 seconds'`;
    await sweepConsults(worker.engine);
    world.mode.terminate = "apply";
    await settle();
    expect(caller().hold).toBe(false);
    expect(await events("consult.caller_unheld")).toEqual([expect.objectContaining({ after: "leg-end-not-seen" })]);
  });

  it("the 300 s bound (or the destination's cap, if shorter) ends it as Back to caller", async () => {
    const s = await consultingOut();
    await sql`UPDATE consults SET initiated_at = initiated_at - interval '301 seconds'`;
    await sweepConsults(worker.engine);
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "max-seconds" });
    await settle();
    await settle();
    expect(terminated()).toEqual([s.ext]);
    expect(caller().hold).toBe(false);
  });
});

describe("5f: Three-way with the outside party", () => {
  it("the caller is unheld and three talk; the outside party hanging up leaves Ann with the caller (no rescue)", async () => {
    const s = await consultingOut();
    expect(await conferenceConsult(worker.engine, act(s.a, s.consultId))).toEqual({ status: "ok" });
    await settle();
    expect(await consult()).toMatchObject({ state: "conferenced" });
    expect(caller().hold).toBe(false);
    await extLeaves(s);
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "three-way-ended", leftByUserId: null });
    expect(await readConsultView(s.a.userId)).toMatchObject({ closeReason: "three-way-ended", leftBy: null });
    expect(await admitted(s.leg)).toBe("admitted");
    expect(await rescueVisits()).toEqual([]);
    expect(await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: true })).toEqual({ status: "ok", held: true });
  });

  it("Ann leaves the three-way (Leave call, or Hang up): the caller stays with the outside party — an external-anchored transfer", async () => {
    const s = await consultingOut();
    await conferenceConsult(worker.engine, act(s.a, s.consultId));
    await settle();
    expect(await hangUp(worker.engine, { ...s.a, interactionId: s.call.interactionId })).toEqual({ status: "ended" });
    await settle();
    expect(terminated()).toEqual([A_CALL]);
    expect(world.calls.get(TX.call)!.status).toBe("in-progress");
    expect(caller().hold).toBe(false);
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "three-way-ended", leftByUserId: s.a.userId });
    expect(await transfer()).toMatchObject({ kind: "external-anchored", state: "completed", consultId: s.consultId });
    expect(await readConsultView(s.a.userId)).toMatchObject({ leftBy: "me" });
  });

  it("Ann's Leave while only consulting is a Hand over (the caller is never left on hold with nobody to resume)", async () => {
    const s = await consultingOut();
    expect(await leaveCall(worker.engine, { ...s.a, interactionId: s.call.interactionId })).toEqual({ status: "left" });
    await settle();
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "handed-over" });
    expect(caller().hold).toBe(false);
    expect(await transfer()).toMatchObject({ kind: "external-anchored", state: "completed" });
  });
});

// ------------------------------------------------------------------ edges

describe("5f: the caller hangs up mid-consult (decision D1)", () => {
  it("while talking to the outside party: the consult ends with the room, the outside leg is ended, Ann goes to wrap-up, nothing re-queued", async () => {
    const s = await consultingOut();
    await callerHangsUp(s);
    expect((await interaction()).state).toBe("closed");
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "caller-hung-up" });
    await settle();
    expect(terminated()).toContain(s.ext);
    expect(await rescueVisits()).toEqual([]);
    expect(await readConsultView(s.a.userId)).toMatchObject({ state: "cancelled", closeReason: "caller-hung-up" });
    expect(await wrapUp(worker.engine, { ...s.a, interactionId: s.call.interactionId, outcome: "resolved", note: null })).toMatchObject({ status: "recorded" });
  });

  it("while it still rings: the ringing leg ends with the call", async () => {
    const s = await dialling();
    await extStatus(s, "ringing");
    await callerHangsUp(s);
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "caller-hung-up" });
    await settle();
    expect(terminated()).toContain(s.ext);
  });
});

describe("5f: the outside party doesn't come on (TX-11) — the caller stays held and Ann resumes", () => {
  it("busy: failed (refused), the leg already over, the caller still held with Ann; a leave before the status decides nothing", async () => {
    const s = await dialling();
    // As Twilio and Telnyx can: the never-joined participant's leave lands before its final status.
    await extLeaves(s);
    expect(await consult()).toMatchObject({ state: "offered" });
    await extStatus(s, "busy");
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "refused" });
    expect(await events("consult.failed")).toEqual([expect.objectContaining({ cause: "refused", providerStatus: "busy" })]);
    expect(await readConsultView(s.a.userId)).toMatchObject({ state: "failed", failureCause: "refused", targetKind: "external" });
    expect(await admitted(s.leg)).toBe("admitted");
    expect(await rescueVisits()).toEqual([]);
    await settle();
    expect(caller().hold).toBe(true);
    expect(terminated()).toEqual([]);
    expect(await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: false })).toEqual({ status: "ok", held: false });
    await settle();
    expect(caller().hold).toBe(false);
  });

  it("no answer: the provider's no-answer fails it no-answer; or, rung 20 s with no answer, the engine's timer does and ends the leg", async () => {
    const s = await dialling();
    await extStatus(s, "ringing");
    await extStatus(s, "no-answer");
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "no-answer" });
    await settle();
    expect(caller().hold).toBe(true);
  });

  it("no answer on the engine's clock: 20 s after it rang, failed no-answer; the ringing leg is ended", async () => {
    const s = await dialling();
    await extStatus(s, "ringing");
    await sql`UPDATE consults SET alerted_at = alerted_at - interval '21 seconds'`;
    await sweepConsults(worker.engine);
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "no-answer" });
    await settle();
    expect(terminated()).toEqual([s.ext]);
    expect(caller().hold).toBe(true);
    expect(await events("agent.miss_counted")).toEqual([]);
  });

  it("never rang inside 10 s: failed setup", async () => {
    const s = await dialling();
    await sql`UPDATE consults SET initiated_at = initiated_at - interval '11 seconds'`;
    await sweepConsults(worker.engine);
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "setup" });
    await settle();
    expect(terminated()).toEqual([s.ext]);
  });

  it("the outside party hangs up while consulting: failed target-left; the caller stays held with Ann, never re-queued", async () => {
    const s = await consultingOut();
    await extLeaves(s);
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "target-left" });
    expect(await rescueVisits()).toEqual([]);
    expect(await events("interaction.rescued")).toEqual([]);
    expect(await admitted(s.leg)).toBe("admitted");
    await settle();
    expect(caller().hold).toBe(true);
  });

  it("the fence: a destination archived after the ask is not dialled — the consult fails setup at once, the caller still held", async () => {
    const s = await onCall();
    const r = await askOut(s, await destination());
    if (r.status !== "accepted") throw new Error(r.reason);
    const m = mutations();
    await dispatchHolds(worker.engine, worker.gate, m.hold, reads());
    expect(await consult()).toMatchObject({ state: "offered" });
    await sql`UPDATE transfer_destinations SET archived_at = clock_timestamp(), archived_by = ${s.a.userId}`;
    await dispatchOriginations(worker.engine, worker.gate, m.originateIntoSession);
    expect(creates()).toEqual([]);
    expect((await originations())[0]).toMatchObject({ state: "failed" });
    await sweepConsults(worker.engine);
    expect(await consult()).toMatchObject({ state: "failed", failureCause: "setup" });
    expect(caller().hold).toBe(true);
  });
});

describe("5f: Ann's line drops mid-consult", () => {
  it("she reloads while talking to the outside party: the outside leg is ended, the caller falls back (held, re-queued); her new console re-attaches and resumes", async () => {
    const s = await consultingOut();
    const a2 = { userId: s.a.userId, ...await claimSession(worker.engine, s.a.userId, null, true) };
    await settle();
    expect(terminated().sort()).toEqual([A_CALL, s.ext].sort());
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "originator-lost" });
    expect(await admitted(s.extLeg)).toBe("refused");
    expect(caller().hold).toBe(true);
    expect(await rescueVisits()).toHaveLength(1);
    expect(await events("interaction.orphaned")).toEqual([expect.objectContaining({ cause: "consult-agents-lost" })]);
    expect(await readConsultView(s.a.userId)).toMatchObject({ state: "cancelled", closeReason: "originator-lost", targetKind: "external" });
    expect(await listOffers("tnt_tx", a2.userId)).toEqual([expect.objectContaining({ interactionId: s.call.interactionId })]);
    await joins(a2, s.call, A2_CALL);
    await settle();
    expect(caller().hold).toBe(false);
  });

  it("review I1: her line drops in a THREE-WAY with the outside party — the caller stays with them: handed over, not cut off and re-queued", async () => {
    const s = await consultingOut();
    await conferenceConsult(worker.engine, act(s.a, s.consultId));
    await settle();
    await drops(A_CALL, s.leg, s.call);
    await settle();
    expect(await consult()).toMatchObject({ state: "completed", closeReason: "three-way-ended", leftByUserId: s.a.userId });
    expect(await transfer()).toMatchObject({ kind: "external-anchored", state: "completed", consultId: s.consultId, externalLegId: s.extLeg });
    expect(await events("interaction.orphaned")).toEqual([]);
    expect(await rescueVisits()).toEqual([]);
    expect(terminated()).not.toContain(s.ext);
    expect(caller().hold).toBe(false);
    expect(await admitted(s.extLeg)).toBe("admitted");
  });

  it("her line drops while it still rings: the dial is called off; the caller takes the lost-agent path", async () => {
    const s = await dialling();
    await drops(A_CALL, s.leg, s.call);
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "originator-lost" });
    expect(await rescueVisits()).toHaveLength(1);
    await settle();
    expect(terminated()).toContain(s.ext);
  });

  it("the hold cap cancels an open outside consult and ends its leg as it takes the call", async () => {
    const s = await consultingOut();
    const [span] = await db.select().from(holdSpans);
    await sql`UPDATE hold_spans SET requested_at = requested_at - interval '3601 seconds'`;
    const { decide } = await import("@/lib/engine/decide");
    await decide(worker.engine, d => capHold(d, span.id));
    expect(await consult()).toMatchObject({ state: "cancelled", closeReason: "hold-cap" });
    expect(await admitted(s.extLeg)).toBe("refused");
    await settle();
    expect(terminated()).toContain(s.ext);
  });
});

describe("5f: switched on by its own runs (the house proof rule)", () => {
  it("Telnyx's consultsExternal cites warm-external and its busy and no-answer runs; with no seam the token offers outside numbers and the ask goes", async () => {
    configureConsult({ assumeIsolation: false, assumeExternal: false });
    expect(telnyxDriver.consultsExternal).toEqual({ evidenceRef: expect.stringMatching(/^harness warm-external run, 15 Oct 2026 \(Telnyx\): held first.*Busy \(failed refused.*no answer \(failed no-answer/) });
    const s = await onCall();
    expect(await deviceTokenService(credentials)({ ...s.a })).not.toHaveProperty("consultExternal");
    expect(await askOut(s, await destination())).toMatchObject({ status: "accepted" });
  });
});

describe("5f: the console's route", () => {
  const base = e.BASE_URL;
  const post = (path: string, body: unknown) => new Request(`${base}${path}`, { method: "POST",
    headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });
  const signIn = async (who: { userId: string }) => { auth.token = (await createSession(db, who.userId, {})).token; };
  const ref = (who: Agent) => ({ agentSessionId: who.agentSessionId, generation: who.generation });

  it("Consult an outside number → 202; the status read carries it by its label; a typed number is never accepted", async () => {
    const s = await onCall();
    const dest = await destination();
    await signIn(s.a);
    const typed = await consultRoute.POST(post("/api/agent/consult", { ...ref(s.a), interactionId: s.call.interactionId,
      target: { kind: "external", e164: "+27215550100" } }));
    expect(typed.status).toBe(400);
    const res = await consultRoute.POST(post("/api/agent/consult", { ...ref(s.a), interactionId: s.call.interactionId,
      target: { kind: "external", destinationId: dest } }));
    expect(res.status).toBe(202);
    await settle();
    const status = await (await statusRoute.GET(new Request(`${base}/api/agent/status?agentSessionId=${s.a.agentSessionId}&generation=${s.a.generation}`))).json();
    expect(status.consult).toMatchObject({ role: "originator", state: "offered", targetKind: "external", withName: "Billing partner" });
    // A blind transfer is refused while it is open.
    expect(await transferCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "external", destinationId: dest }, note: null }))
      .toEqual({ status: "refused", reason: "consult_open" });
  });
});
