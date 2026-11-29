import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "next/server";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { callEvents } from "@/lib/db/schema/engine";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { commands, commandSubmissions, operations, unresolvedExecutions } from "@/lib/db/schema/executor";
import { transferDestinations, transfers } from "@/lib/db/schema/hold-transfer";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { adapterBindings, observationInbox } from "@/lib/db/schema/observations";
import { recordingSegments, recordings } from "@/lib/db/schema/recordings";
import { executorInventories, reconciliationLookups } from "@/lib/db/schema/reconciliation";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { knownCustomers } from "@/lib/test/outbound";
import { staffTenant } from "@/lib/test/staff";
import { startTelnyxWorld, type Callback, type EffectKind, type EffectMode, type TelnyxWorld } from "@/lib/test/telnyx-world";
import { telnyxRequest } from "@/lib/test/telnyx";
import { agentLegInstruction, conferenceEvent, inboundInstruction, TX, TX_AGENT } from "@/lib/test/telnyx-fixtures";
import { acquireEngineLease, heartbeatEngine } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate, heartbeatExecutor, type ExecutorLease } from "@/lib/executor/lease";
import { testIdentity } from "@/lib/test/worker";
import { acceptService, agentJoinService, decisionService, deviceTokenService, menuService } from "@/lib/worker/service";
import { planAgentJoin, planInboundCall, planMenuChoice } from "@/lib/voice/inbound";
import { configureVoicemail, sweepQueueVisits } from "@/lib/engine/voicemail";
import { claimSession } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { holdCall } from "@/lib/engine/hold";
import { sweepTransfers, transferCall } from "@/lib/engine/transfer";
import { sweepDeadlines } from "@/lib/engine/deadlines";
import { applyPendingRecordingStatuses, ensureProfileB } from "@/lib/engine/recording";
import { agentLeg, listOffers } from "@/lib/agent/session";
import { configureOutbound, dialDecision, sweepOutbound } from "@/lib/engine/outbound";
import { outboundAttempts } from "@/lib/db/schema/outbound";
import { dispatchCleanup, dispatchHolds, dispatchOriginations, dispatchRecordingStarts, dispatchRedirects } from "@/lib/executor/cleanup";
import { readInventory, takeoverRecovery } from "@/lib/executor/inventory";
import { readEarlyJoins, reconcileUncertain } from "@/lib/executor/reconcile";
import { listUnresolved } from "@/lib/executor/unresolved-list";
import { normalizePendingCallStatus } from "@/lib/driver/intake/call-status";
import { normalizePendingConference } from "@/lib/driver/intake/conference";
import { telnyxApi, type TelnyxApi } from "@/lib/driver/telnyx/api";
import { telnyxDeviceCredentials } from "@/lib/driver/telnyx/device";
import { telnyxMutations } from "@/lib/driver/telnyx/executor";
import { telnyxCallStatusReader, telnyxConferenceReader } from "@/lib/driver/telnyx/fields";
import { telnyxReads } from "@/lib/driver/telnyx/reads";
import { telnyxRecordingDelete, telnyxRecordingDownload } from "@/lib/driver/telnyx/recording";
import { importCompletedSegments } from "@/lib/recording/import";
import { deleteProviderCopies } from "@/lib/recording/provider-copy";
import { importOutageVoicemails } from "@/lib/recording/outage";
import { telnyxOutageListing } from "@/lib/driver/telnyx/outage";
import { syncFile, writeFileDurably } from "@/lib/recording/durable";
import { synthWav } from "@/lib/recording/wav";
import type { ProviderMutations, ProviderReads } from "@/lib/driver/types";
import * as incoming from "./incoming/route";
import * as agentJoin from "./agent-join/route";
import * as conferenceStatus from "./conference-status/route";
import * as callStatusRoute from "./call-status/route";
import * as recordingStatusRoute from "./recording-status/route";
import * as menuRoute from "./menu/route";

/**
 * Telnyx slice 7, reproduce-first: recovery and crash cells on TeXML (DR §5
 * row 7), against a STATEFUL loopback fake of the Telnyx API
 * (`lib/test/telnyx-world.ts`) that enforces the live API's page size of 20.
 *
 * A crash is modelled where it bites: in the executor's HTTP client. The dying
 * executor's `TelnyxApi` stops at the scripted request — before sending it,
 * after it reached the provider (applied or not, no answer), or after the 2xx
 * came back — and from then on never resolves anything, so none of its later
 * code runs: no outcome commit, no read-back, no second request. That is what
 * SIGKILL does to a process; the engine's lease lives on here (an
 * executor-only kill), and `scripts/experiments/crash.ts --driver telnyx` runs
 * the same cells with real processes and real SIGKILLs.
 *
 * Then a successor takes the executor lease on the instance proof (FX-4), runs
 * the takeover inventory beside its tick (`takeoverRecovery`), and the RN-8
 * reconciler's last step. What every cell asserts:
 *  - nothing is sent twice: the provider sees the effect at most once, and the
 *    successor never re-sends it;
 *  - nothing is lost: an effect the provider applied ends `accepted` — found
 *    by its callback or, when that was lost, by the inventory's read — and one
 *    it never applied ends `unresolved` with an open record on the admin
 *    worklist, never `never-executed` and never `accepted`;
 *  - dispatch resumes once the inventory completes;
 *  - the caller is never stranded — per kind, below.
 */
const saved = vi.hoisted(() => {
  const keep = { CAPE_VOICE_DRIVER: process.env.CAPE_VOICE_DRIVER, TELNYX_ACCOUNT_SID: process.env.TELNYX_ACCOUNT_SID };
  process.env.CAPE_VOICE_DRIVER = "telnyx";
  process.env.TELNYX_ACCOUNT_SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"; // = TX.account
  return keep;
});
vi.mock("@/lib/voice/inbound", () => ({ planInboundCall: vi.fn(), planAgentJoin: vi.fn(), planMenuChoice: vi.fn(), reportInboundDelivery: vi.fn() }));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));
// Review EA B4/B5: pass-through spies, so a test can see when our copy is made durable (and act at that moment).
vi.mock("@/lib/recording/durable", async original => {
  const real = await original<typeof import("@/lib/recording/durable")>();
  return { ...real, syncFile: vi.fn(real.syncFile), writeFileDurably: vi.fn(real.writeFileDurably) };
});

const e = env();
const KEY = "cape-integration-test-telnyx-key";
const T = `/v2/texml/Accounts/${TX.account}`;
const DEST = "+27215550100";
let world: TelnyxWorld;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: ExecutorLease; gate: ExecutorGate };
let credentials: ReturnType<typeof telnyxDeviceCredentials>;
const AGENT_JOIN_URL = `${e.BASE_URL}/api/voice/telnyx/agent-join`;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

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
  // The document services are the engine's (the RPC the web tier calls): they outlive an executor-only kill.
  const plan = decisionService(engine, executor, config);
  const join = agentJoinService(engine, executor, { ...config, twimlAppSid: TX_AGENT.connection });
  vi.mocked(planInboundCall).mockImplementation(ctx => gate.run(() => plan(ctx.inboxId)));
  vi.mocked(planAgentJoin).mockImplementation(inboxId => gate.run(() => join(inboxId)));
  const menu = menuService(engine, executor, config);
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
  // Stage 3c review I1: the numbers these tests dial are known customers, so a Service call's basis holds.
  await knownCustomers("tnt_tx", "cli_tx", ["+27821234567", "+27831234567", "+27215550100", "+27215550101"]);
});
afterEach(() => { world.release(); });

const api = () => telnyxApi({ apiKey: KEY, base: world.url });
const mutationsOf = (a: TelnyxApi) => telnyxMutations(a, TX.account, e.BASE_URL);
const readsOf = (a: TelnyxApi) => telnyxReads(a, TX.account, TX.app, TX_AGENT.connection);
const reads = () => readsOf(api());
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(x => x.payload);
const byKind = async (kind: string) => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === kind)
  .sort((a, b) => Number(a.decisionSeq - b.decisionSeq) || a.decisionOrdinal - b.decisionOrdinal);
const command = async (id: string) => (await db.select().from(commands).where(eq(commands.id, id)))[0];
const effects = (kind: EffectKind) => world.effects.filter(x => x.kind === kind);

/** The worker's buffered-callback pass (its tick, and the inventory's step 3). */
async function applyBuffered(engine = worker.engine) {
  await normalizePendingConference(telnyxConferenceReader([TX.app, TX_AGENT.connection]));
  await normalizePendingCallStatus(telnyxCallStatusReader([TX.app, TX_AGENT.connection]));
  await correlateInbox(engine);
  await applyPendingRecordingStatuses(engine);
}
/** The callbacks Telnyx sent for what it applied, through the real signed routes (Next is up; the worker may not be). */
async function deliver(callbacks: Callback[] = world.drainCallbacks()) {
  for (const cb of callbacks) {
    const route = cb.route === "call-status" ? callStatusRoute : cb.route === "conference-status" ? conferenceStatus : recordingStatusRoute;
    const res = await route.POST(telnyxRequest(`/api/voice/telnyx/${cb.route}${cb.query ? `?${cb.query}` : ""}`, cb.fields));
    expect(res.status).toBe(204);
  }
}

// ------------------------------------------------------------------ calls

async function agent(email = "ann@example.com") {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name: email.split("@")[0] });
  return { userId: id, ...await claimSession(worker.engine, id, null) };
}
type Agent = Awaited<ReturnType<typeof agent>>;
/** The inbound document, handed to Telnyx; the caller is in the room (the world) but its join is not yet reported. */
async function inboundDocument() {
  await staffTenant("tnt_tx");
  world.addCall(TX.call);
  const res = await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()));
  expect(res.status).toBe(200);
  const doc = await res.text();
  const mediaSessionId = /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(doc)![1];
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)![1];
  world.setFriendly(mediaSessionId);
  world.join(TX.call, legId);
  return { mediaSessionId, legId, doc };
}
const joinedCallback = (callSid: string, legId: string, mediaSessionId: string, seq: string, connection = TX.app): Callback => ({ route: "conference-status",
  fields: conferenceEvent("participant-join", { CallSid: callSid, CallSidLegacy: callSid, ConnectionId: connection, FriendlyName: mediaSessionId,
    ParticipantLabel: legId, SequenceNumber: seq }) });
async function waitingCaller() {
  const doc = await inboundDocument();
  await deliver([joinedCallback(TX.call, doc.legId, doc.mediaSessionId, "1")]);
  await correlateInbox(worker.engine);
  const [offer] = await listOffers("tnt_tx");
  return { ...doc, interactionId: offer.interactionId };
}
type Caller = Awaited<ReturnType<typeof waitingCaller>>;
let lastAgentDoc = "";
/** The agent's browser leg: its document, and (unless `report` is false) its join. */
async function joins(who: Agent, call: Caller, callSid = TX_AGENT.call, seq = "2", report = true) {
  const token = await deviceTokenService(credentials)({ ...who });
  if (token.status !== "issued") throw new Error(token.reason);
  const accepted = await acceptService(worker.engine)({ ...who, interactionId: call.interactionId });
  if (accepted.status !== "accepted") throw new Error(accepted.reason);
  world.addCall(callSid, { connection: TX_AGENT.connection, to: "cape-agent-join", from: token.identity });
  const res = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(token.identity, accepted.joinToken,
    { CallSid: callSid, CallSidLegacy: callSid })));
  expect(res.status).toBe(200);
  lastAgentDoc = await res.text();
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(lastAgentDoc)![1];
  world.join(callSid, legId);
  if (report) { await deliver([joinedCallback(callSid, legId, call.mediaSessionId, seq, TX_AGENT.connection)]); await correlateInbox(worker.engine); }
  return legId;
}
async function onCall() {
  const call = await waitingCaller();
  const a = await agent();
  const leg = await joins(a, call);
  return { call, a, leg };
}

// ------------------------------------------------------------------ crash

type Point = "before-send" | "at-provider" | "after-response";
type Match = (method: string, path: string, form?: Record<string, string>) => boolean;
/**
 * The dying executor's HTTP client. The first request `at` matches is where
 * the process dies: `before-send` never sends it (X4: the pre-send mark is
 * committed, the request never leaves); `at-provider` sends it and dies
 * without an answer (X5; the world's mode says whether it was applied);
 * `after-response` dies once the answer is in (X8: before the outcome commit).
 * From then on nothing resolves and nothing more is sent.
 */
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
      else if (point === "at-provider") {
        const before = world.effects.length + world.reads.length;
        void fn(path, ...rest).catch(() => {});
        // It has reached the provider once the world records it.
        for (let i = 0; i < 500 && world.effects.length + world.reads.length === before; i++) await sleep(5);
        died.resolve();
      } else { await fn(path, ...rest).catch(() => {}); died.resolve(); }
      return forever();
    };
  }
  const dying = { get: wrap("GET", real.get), postForm: wrap("POST", real.postForm), getUri: wrap("GET", real.getUri),
    postJson: wrap("POST", real.postJson), patchJson: wrap("PATCH", real.patchJson), delete: wrap("DELETE", real.delete),
    postText: wrap("POST", real.postText) } as unknown as TelnyxApi;
  return { api: dying, died: died.promise };
}

/** The successor: the executor lease on the instance proof (FX-4), then the takeover inventory beside its tick. */
async function takeover() {
  const next = await acquireExecutorLease(testIdentity(2), worker.engine, async id => id === testIdentity());
  expect(next.recoveryRequired).toBe(true);
  const recovery = takeoverRecovery(worker.engine, next, reads(), { retryMs: 0, applyBuffered: () => applyBuffered() });
  const until = Date.now() + 8000;
  let last: unknown = null;
  while (next.recoveryRequired && Date.now() < until) {
    await heartbeatEngine(worker.engine); await heartbeatExecutor(next); // the tick
    last = await recovery.step() ?? last;
    if (next.recoveryRequired) await sleep(5);
  }
  if (next.recoveryRequired) throw new Error(`recovery did not complete: ${JSON.stringify(last)}`);
  return { next, gate: new ExecutorGate(next) };
}
/** RN-8's last step falls due (first dispatch 31 min ago), deadlines have passed, and the reconciler runs. */
async function lastStep(next: ExecutorLease) {
  await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE state IN ('planned', 'in_flight')`;
  await sweepDeadlines(worker.engine);
  await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '31 minutes', dispatched_at = dispatched_at - interval '31 minutes'`;
  await reconcileUncertain(worker.engine, next, reads());
}

interface Case {
  /** The command kind under test and the provider mutation that carries it. */
  kind: string;
  effect: EffectKind;
  /** Leaves exactly one pending command of `kind`; returns what the stranded check needs. */
  arrange(): Promise<Record<string, unknown>>;
  /** The worker tick's dispatch pass for this kind, on the given client. */
  dispatch(gate: ExecutorGate, m: ProviderMutations, r: ProviderReads): Promise<void>;
  /** The request the executor dies at. */
  at: Match;
  /** After recovery and RN-8: the caller is not stranded, and anything kind-specific. */
  stranded(ctx: Record<string, unknown>, applied: boolean, next: { next: ExecutorLease; gate: ExecutorGate }): Promise<void>;
}

const isCall = (sid: string) => (method: string, path: string, form?: Record<string, string>) =>
  method === "POST" && path === `${T}/Calls/${sid}` && !!form;

const CASES: Record<string, Case> = {
  /** The obsolete leg ended (FX-20): a convergent cleanup. A late join of the customer, its generation moved on. */
  terminate: {
    kind: "leg.terminate-obsolete", effect: "terminate",
    async arrange() {
      const doc = await inboundDocument();
      await sql`UPDATE interactions SET routing_generation = 2`;
      await deliver([joinedCallback(TX.call, doc.legId, doc.mediaSessionId, "1")]);
      await correlateInbox(worker.engine);
      return doc;
    },
    dispatch: (gate, m) => dispatchCleanup(worker.engine, gate, m.terminate),
    at: (method, path, form) => isCall(TX.call)(method, path, form) && form?.Status === "completed",
    async stranded(_ctx, applied) {
      // Convergent: the leg is over once the provider ended it; a leg never ended is an open, surfaced record.
      if (applied) expect(world.calls.get(TX.call)!.status).toBe("completed");
    },
  },
  /** The agent's Hold (slice 4): proven only by reading the participant back (G2). */
  hold: {
    kind: "member.hold", effect: "hold",
    async arrange() {
      const s = await onCall();
      expect(await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: true })).toEqual({ status: "ok", held: true });
      return s;
    },
    dispatch: (gate, m, r) => dispatchHolds(worker.engine, gate, m.hold, r),
    at: (method, path) => method === "POST" && path === `${T}/Conferences/${TX.conference}/Participants/${TX.call}`,
    async stranded(ctx, _applied, { gate }) {
      // Resume is never dead after a crash: the agent's unhold is sent by the successor and proven by its read.
      const s = ctx as Awaited<ReturnType<typeof onCall>>;
      expect(await holdCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, hold: false })).toEqual({ status: "ok", held: false });
      await dispatchHolds(worker.engine, gate, mutationsOf(api()).hold, reads());
      const holds = await byKind("member.hold");
      expect(holds.at(-1)).toMatchObject({ state: "accepted" });
      expect(world.participants.get(TX.call)!.hold).toBe(false);
    },
  },
  /** An anchored external transfer's origination (slice 6): generative-chargeable, never repeated (RN-5). */
  originate: {
    kind: "participant.originate", effect: "originate",
    async arrange() {
      const s = await onCall();
      await db.insert(transferDestinations).values({ id: "xtd_billingpartnerxx", tenantId: "tnt_tx", clientId: "cli_tx", label: "Billing partner", e164: DEST, maxMinutes: 30 });
      const r = await transferCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "external", destinationId: "xtd_billingpartnerxx" }, note: null });
      if (r.status !== "accepted") throw new Error(r.reason);
      // The sender's leg ends and the caller is held, by the (healthy) executor; then the origination is due.
      const m = mutationsOf(api());
      await dispatchCleanup(worker.engine, worker.gate, m.terminate);
      await dispatchHolds(worker.engine, worker.gate, m.hold, reads());
      await deliver();
      await correlateInbox(worker.engine);
      return s;
    },
    dispatch: (gate, m) => dispatchOriginations(worker.engine, gate, m.originateIntoSession),
    at: (method, path) => method === "POST" && path === `${T}/Conferences/${TX.conference}/Participants`,
    async stranded(ctx, applied, { gate }) {
      const s = ctx as Awaited<ReturnType<typeof onCall>>;
      // Nothing re-dials, whatever the successor's passes do.
      await dispatchOriginations(worker.engine, gate, mutationsOf(api()).originateIntoSession);
      expect(effects("originate").length).toBeLessThanOrEqual(1);
      const [t] = await db.select().from(transfers);
      if (applied) {
        // Found by our label and bound: the far end's callbacks attribute, so its ringing and answer drive the transfer.
        const [leg] = await db.select().from(adapterBindings).where(eq(adapterBindings.ourId, t.externalLegId!));
        expect(leg?.providerId).toBe(effects("originate")[0].callSid);
      } else {
        // Never placed: the setup timer fails the transfer and the caller comes back to the sender (TX-6).
        await sql`UPDATE transfers SET initiated_at = initiated_at - interval '11 seconds'`;
        await sweepTransfers(worker.engine);
        expect((await db.select().from(transfers))[0]).toMatchObject({ state: "failed", failureCause: "setup", returnTarget: "originator", returnState: "offered" });
        expect(await listOffers("tnt_tx", s.a.userId)).toEqual([expect.objectContaining({ interactionId: s.call.interactionId })]);
      }
    },
  },
  /**
   * Plan 03 P1: an outbound call's customer, dialled into the agent's room (`purpose: outbound-customer`) — the same
   * sent-once origination, so the same rule: never dialled twice, and a leg placed but never bound is found by its
   * label (the takeover inventory, RN-8). The attempt follows: placed once found, `unknown` and counted when not.
   */
  outbound: {
    kind: "participant.originate", effect: "originate",
    async arrange() {
      configureOutbound({ on: true, selfDialE164: null });
      const a = await agent();
      const dial = await dialDecision(worker.engine, { ...a, to: "082 123 4567", purpose: "service", source: "dialpad" });
      if (dial.status !== "dialling") throw new Error(dial.reason);
      const token = await deviceTokenService(credentials)({ ...a });
      if (token.status !== "issued") throw new Error(token.reason);
      world.addCall(TX_AGENT.call, { connection: TX_AGENT.connection, to: "cape-agent-join", from: token.identity });
      const res = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(token.identity, dial.joinToken)));
      const doc = await res.text();
      const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)![1], mediaSessionId = /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(doc)![1];
      world.setFriendly(mediaSessionId); world.join(TX_AGENT.call, legId);
      await deliver([joinedCallback(TX_AGENT.call, legId, mediaSessionId, "1", TX_AGENT.connection)]);
      await correlateInbox(worker.engine);
      return { a, dial };
    },
    dispatch: (gate, m) => dispatchOriginations(worker.engine, gate, m.originateIntoSession),
    at: (method, path) => method === "POST" && path === `${T}/Conferences/${TX.conference}/Participants`,
    async stranded(_ctx, applied, { gate }) {
      try {
        // Nothing re-dials, whatever the successor's passes do.
        await dispatchOriginations(worker.engine, gate, mutationsOf(api()).originateIntoSession);
        expect(effects("originate").length).toBeLessThanOrEqual(1);
        await sweepOutbound(worker.engine);
        const [attempt] = await db.select().from(outboundAttempts);
        if (applied) {
          const [leg] = await db.select().from(adapterBindings).where(eq(adapterBindings.ourId, attempt.legId!));
          expect(leg?.providerId).toBe(effects("originate")[0].callSid);
          expect(attempt.placement).toBe("placed");
        } else {
          // Counted (ES-25): it may have executed, as far as anyone can prove.
          expect(attempt.placement).toBe("unknown");
        }
        // The agent is never left in her room for good: nobody answered, so ring + 15 s ends it.
        await sql`UPDATE outbound_attempts SET dispatched_at = dispatched_at - interval '41 seconds', dial_committed_at = dial_committed_at - interval '41 seconds'`;
        await sweepOutbound(worker.engine);
        expect(await events("outbound.ring_cleanup")).toHaveLength(1);
        expect(await events("agent.withdrawn_leg_terminating")).toHaveLength(1);
      } finally { configureOutbound({ on: false, selfDialE164: null }); }
    },
  },
  /** Profile B (slice 5): the customer's own call recorded, started once (RP-5). */
  "record-start": {
    kind: "recording.start", effect: "record-start",
    async arrange() {
      await ensureProfileB();
      return waitingCaller();
    },
    dispatch: (gate, m) => dispatchRecordingStarts(worker.engine, gate, m.startRecording),
    at: (method, path) => method === "POST" && path === `${T}/Calls/${TX.call}/Recordings.json`,
    async stranded(ctx, applied) {
      // A recording never strands anyone; what matters is that the audio Telnyx holds is bound to its plan, and nothing else is.
      const [rec] = await db.select().from(recordings);
      const [seg] = await db.select().from(adapterBindings).where(eq(adapterBindings.ourKind, "recording_segment"));
      if (applied) { expect(seg?.providerId).toBe(effects("record-start")[0].recordingSid); expect(rec.state).toBe("capturing"); }
      else expect(seg).toBeUndefined();
      expect(ctx).toBeTruthy();
    },
  },
  /** Max wait → voicemail (MW-1): the caller's call redirected into the enumerated document (irreversible-external). */
  redirect: {
    kind: "call.redirect", effect: "redirect",
    async arrange() {
      const call = await waitingCaller();
      await sql`UPDATE queue_visits SET entered_at = entered_at - interval '121 seconds'`;
      await sweepQueueVisits(worker.engine);
      return call;
    },
    dispatch: (gate, m) => dispatchRedirects(worker.engine, gate, m.redirect),
    at: (method, path, form) => isCall(TX.call)(method, path, form) && !!form?.Texml,
    async stranded(ctx, applied, { gate }) {
      const call = ctx as Caller;
      if (applied) {
        // The caller is in voicemail, and the message is the redirect's segment.
        const [vm] = await db.select().from(recordings).where(eq(recordings.interactionId, call.interactionId));
        expect(vm.state).toBe("capturing");
        expect(await events("voicemail.redirect_resend_decided")).toEqual([]);
      } else {
        // Never executed: the caller is still in the room, with no agent path left (the visit timed out), and
        // the uncertain redirect itself is never repeated (ES-13). The founder's ruling (review EA A2,
        // finding F1): the RN-8 read that finds them still there, with no voicemail recording, decides ONE re-send.
        expect(world.participants.get(TX.call)!.status).toBe("connected");
        const [visit] = await db.select().from(queueVisits);
        expect(visit).toMatchObject({ state: "left", exitReason: "timed-out" });
        expect(effects("redirect").some(x => x.applied)).toBe(false);
        expect(await events("voicemail.redirect_resend_decided")).toEqual([expect.objectContaining({ reason: "redirect_not_taken", callerInRoom: true })]);
        expect(await events("alert.raised")).toEqual([]);
        await dispatchRedirects(worker.engine, gate, mutationsOf(api()).redirect);
        await dispatchRedirects(worker.engine, gate, mutationsOf(api()).redirect);
        expect(effects("redirect").filter(x => x.applied)).toHaveLength(1);
        expect(world.participants.get(TX.call)!.status).toBe("completed");
      }
    },
  },
  /**
   * The same redirect with profile B recording the caller (review E7 B2): the
   * redirect first stops that recording, then updates the call. The executor
   * dies at the update, so the stop has always gone out.
   */
  "redirect-after-stop": {
    kind: "call.redirect", effect: "redirect",
    async arrange() {
      await ensureProfileB();
      const call = await waitingCaller();
      await dispatchRecordingStarts(worker.engine, worker.gate, mutationsOf(api()).startRecording);
      await deliver(); await applyPendingRecordingStatuses(worker.engine);
      await sql`UPDATE queue_visits SET entered_at = entered_at - interval '121 seconds'`;
      await sweepQueueVisits(worker.engine);
      return { call, profileB: effects("record-start")[0].recordingSid! };
    },
    dispatch: (gate, m) => dispatchRedirects(worker.engine, gate, m.redirect),
    at: (method, path, form) => isCall(TX.call)(method, path, form) && !!form?.Texml,
    async stranded(ctx, applied) {
      const { profileB } = ctx as { call: Caller; profileB: string };
      // The stop went out before the executor died, whatever happened to the update.
      expect(effects("record-stop").map(x => x.recordingSid)).toEqual([profileB]);
      expect(world.recordings.get(profileB)!.status).toBe("completed");
      // The voicemail segment is bound only to the voicemail's own recording, never to profile B's.
      const vmBinding = (await db.select().from(adapterBindings).where(eq(adapterBindings.ourKind, "recording_segment"))).map(b => b.providerId);
      expect(vmBinding).toEqual(applied ? expect.arrayContaining([profileB, effects("redirect")[0].recordingSid]) : [profileB]);
      if (!applied) expect(world.participants.get(TX.call)!.status).toBe("connected");
    },
  },
};

const ALL_POINTS: Array<{ point: Point; mode: EffectMode; applied: boolean; callbacks: "delivered" | "lost" | "none" }> = [
  { point: "before-send", mode: "apply", applied: false, callbacks: "none" },
  { point: "at-provider", mode: "stall", applied: false, callbacks: "none" },
  { point: "at-provider", mode: "applied-stall", applied: true, callbacks: "delivered" },
  { point: "at-provider", mode: "applied-stall", applied: true, callbacks: "lost" },
  { point: "after-response", mode: "apply", applied: true, callbacks: "delivered" },
  { point: "after-response", mode: "apply", applied: true, callbacks: "lost" },
];
const CELLS = Object.keys(CASES).flatMap(name => ALL_POINTS.map(p => ({ name, ...p })))
  // A hold has no callback (G2): its only evidence is a read, so "delivered" and "lost" are the same cell.
  .filter(c => !(c.name === "hold" && c.callbacks === "delivered"));

describe.sequential("slice 7: E8/E9 crash cells on Telnyx — every dispatched kind × where the executor dies", () => {
  it.each(CELLS)("$name: dies $point (provider: $mode; callbacks $callbacks)", async ({ name, point, mode, applied, callbacks }) => {
    const c = CASES[name];
    const ctx = await c.arrange();
    const [pending] = await byKind(c.kind);
    expect(pending?.state).toBe("pending");
    const sentBefore = effects(c.effect).length;
    world.mode[c.effect] = mode;
    // The executor dies mid-dispatch.
    const dying = dyingApi(api(), c.at, point);
    void c.dispatch(worker.gate, mutationsOf(dying.api), readsOf(dying.api));
    await dying.died;
    expect((await command(pending.id)).state).toBe("submitted");
    const sentAtCrash = effects(c.effect).length - sentBefore;
    expect(sentAtCrash).toBe(point === "before-send" ? 0 : 1);
    if (callbacks === "delivered") await deliver(); else world.drainCallbacks();
    // The successor.
    const successor = await takeover();
    const [inv] = await db.select().from(executorInventories).where(eq(executorInventories.outcome, "completed"));
    expect(inv).toMatchObject({ executorEpoch: 2, complete: { calls: true, conferences: true } });
    expect(await events("executor.dispatch_resumed")).toHaveLength(1);
    // Its own passes run: the uncertain command is never sent again.
    world.mode = {};
    await c.dispatch(successor.gate, mutationsOf(api()), reads());
    await lastStep(successor.next);
    expect(effects(c.effect).length - sentBefore).toBe(sentAtCrash);
    // Nothing is lost, nothing is claimed.
    const final = await command(pending.id);
    const subs = await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, pending.id));
    expect(subs).toHaveLength(1);
    expect(subs[0].knowledgeState).not.toBe("never-executed");
    if (applied) expect(final.state).toBe("accepted");
    else {
      expect(final.state).toBe("unresolved");
      const [record] = await db.select().from(unresolvedExecutions).where(eq(unresolvedExecutions.commandId, pending.id));
      expect(record.disposition).toBe("open");
      expect((await listUnresolved()).some(r => r.id === record.id)).toBe(true);
      expect(await events("execution.unresolved")).toEqual(expect.arrayContaining([expect.objectContaining({ commandId: pending.id })]));
    }
    if (c.kind === "participant.originate") {
      // Plan 03 P4 (RSV-6, RSV-8, RSV-10): the leg and spend were committed with the `submitted` mark, and no crash,
      // lost answer or takeover releases them — no cell gives a never-executed proof. An unresolved origination keeps
      // both committed: the spend unsettled until a bill or a person, the slot until the leg is seen to end.
      const rsv = await sql<{ class: string; state: string }[]>`SELECT class, state FROM reservations WHERE command_id = ${pending.id} AND class <> 'cps-token' ORDER BY class`;
      expect(rsv.map(r => r.class)).toEqual(["leg-concurrency", "spend"]);
      expect(rsv[1].state).toBe("committed");
      expect(rsv[0].state).toEqual(applied ? expect.stringMatching(/^(committed|settled)$/) : "committed");
    }
    // Found by callback, or — when it was lost — by the takeover inventory's read.
    if (applied && callbacks === "lost") {
      expect((await db.select().from(reconciliationLookups).where(eq(reconciliationLookups.commandId, pending.id))).map(l => [l.trigger, l.result]))
        .toContainEqual(["inventory", "found"]);
    }
    await c.stranded(ctx, applied, successor);
  });
});

// --------------------------------------------------------- document joins

describe("slice 7: a document join (member.join) across a crash on Telnyx", () => {
  it("the document was handed over and the executor died before the join was applied: its buffered callback settles it at the cut; the caller is queued and offered", async () => {
    const doc = await inboundDocument();
    const [join] = await byKind("member.join");
    expect(join.state).toBe("submitted");
    await deliver([joinedCallback(TX.call, doc.legId, doc.mediaSessionId, "1")]); // Next persisted it while the worker was down
    await takeover();
    expect(await command(join.id)).toMatchObject({ state: "accepted" });
    expect((await db.select().from(operations).where(eq(operations.id, join.operationId)))[0].state).toBe("effected");
    expect(await listOffers("tnt_tx")).toHaveLength(1);
  });
  it("every callback was lost, so no room was ever bound: the read finds the room by our name and the caller in it, so max wait can still take them to voicemail", async () => {
    await inboundDocument();
    const [join] = await byKind("member.join");
    const { gate } = await takeover();
    expect((await db.select().from(reconciliationLookups).where(eq(reconciliationLookups.commandId, join.id))).map(l => [l.result, l.detail]))
      .toEqual([["found", expect.objectContaining({ conferenceSid: TX.conference, roomBound: false })]]);
    expect((await command(join.id)).state).toBe("accepted");
    expect(await db.select().from(adapterBindings).where(eq(adapterBindings.ourKind, "media_session"))).toEqual([]); // read, never bound
    // Not stranded: the queue visit opened with the join; at max wait the successor sends the redirect,
    // which an uncertain join on the caller's leg would have fenced out (resource_execution_uncertain).
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '121 seconds'`;
    await sweepQueueVisits(worker.engine);
    await dispatchRedirects(worker.engine, gate, mutationsOf(api()).redirect);
    expect(effects("redirect")).toHaveLength(1);
    expect(world.participants.get(TX.call)!.status).toBe("completed");
  });
  it("full review I-1: a caller join no read can settle no longer fences out max wait's redirect (it stranded them: an alert after 5 refusals)", async () => {
    await inboundDocument();
    world.participants.delete(TX.call); // the room cannot be found: the join stays uncertain
    world.calls.get(TX.call)!.status = "in-progress";
    const { gate } = await takeover();
    const [join] = await byKind("member.join");
    expect((await command(join.id)).state).toBe("uncertain");
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '121 seconds'`;
    await sweepQueueVisits(worker.engine);
    await dispatchRedirects(worker.engine, gate, mutationsOf(api()).redirect);
    expect(effects("redirect")).toHaveLength(1);
    expect(await events("voicemail.redirect_refused")).toEqual([]);
    expect(await events("alert.raised")).toEqual([]);
  });
  it("an agent's join whose callback was lost, in a room already bound: the inventory finds the member and accepts the command", async () => {
    const call = await waitingCaller();
    const a = await agent();
    await joins(a, call, TX_AGENT.call, "2", false);
    const agentJoin = (await byKind("member.join")).find(c => c.agentSessionGeneration !== null)!;
    expect(agentJoin.state).toBe("submitted");
    await takeover();
    expect(await command(agentJoin.id)).toMatchObject({ state: "accepted" });
    expect((await db.select().from(reconciliationLookups).where(eq(reconciliationLookups.commandId, agentJoin.id))).map(l => [l.trigger, l.result]))
      .toEqual([["inventory", "found"]]);
  });
  it("the web tier never answered Telnyx (the plan committed, the document lost): the caller's call ends in the fallback; the join closes by policy, nothing is planned twice", async () => {
    await inboundDocument();
    world.participants.delete(TX.call); // Telnyx got no document: no conference
    const [join] = await byKind("member.join");
    const { next } = await takeover();
    // A redelivered instruction fetch for the same call is refused, never planned twice.
    expect((await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()))).status).not.toBe(200);
    expect(await byKind("member.join")).toHaveLength(1);
    world.calls.get(TX.call)!.status = "completed";
    await lastStep(next);
    expect(await command(join.id)).toMatchObject({ state: "unresolved", failureReason: "leg_ended_effect_unobserved" });
  });
});

describe("slice 7: the other document kinds, and the recording stop, across a crash on Telnyx", () => {
  it("voicemail.answer (closed hours) whose recording callbacks were lost: the inventory lists the call's recordings and binds the voicemail", async () => {
    await sql`UPDATE calendar_days SET kind = 'closed' WHERE id = 'cdy_force'`;
    world.addCall(TX.call);
    expect((await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()))).status).toBe(200);
    const [answer] = await byKind("voicemail.answer");
    const [seg] = await db.select().from(recordingSegments);
    // Telnyx ran the document: its <Record> is recording. Every callback is lost.
    world.recordings.set(TX.recording, { callSid: TX.call, status: "in-progress", source: "RecordVerb", channels: 1, segment: seg.id });
    await takeover();
    expect(await command(answer.id)).toMatchObject({ state: "accepted" });
    const [bound] = await db.select().from(adapterBindings).where(eq(adapterBindings.ourKind, "recording_segment"));
    expect([bound.ourId, bound.providerId]).toEqual([seg.id, TX.recording]);
  });

  async function menuCall() {
    await staffTenant("tnt_tx");
    await db.update(numbers).set({ menuTemplate: "menu", menuSettings: { prompt: "For sales press 1.",
      options: [{ digit: "1", label: "Sales", target: { kind: "queue" } }], timeoutSeconds: 7 } }).where(eq(numbers.id, "num_tx"));
    world.addCall(TX.call);
    expect((await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()))).status).toBe(200);
    return (await byKind("menu.answer"))[0];
  }
  it("menu.answer: the caller's choice reaching the successor settles it; nothing is planned twice", async () => {
    const menu = await menuCall();
    const { next, gate } = await takeover();
    expect((await command(menu.id)).state).toBe("uncertain"); // the menu's evidence is its own request, not a provider read
    const svc = menuService(worker.engine, next, { baseUrl: e.BASE_URL, accountSid: TX.account, planSecret: e.APP_SECRET });
    vi.mocked(planMenuChoice).mockImplementation(inboxId => gate.run(() => svc(inboxId)));
    const res = await menuRoute.POST(telnyxRequest("/api/voice/telnyx/menu", { AccountSid: TX.account, CallSid: TX.call, CallSidLegacy: TX.call,
      From: TX.caller, To: TX.number, Digits: "1" }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<Conference");
    expect(await command(menu.id)).toMatchObject({ state: "accepted" });
    expect(await byKind("menu.answer")).toHaveLength(1);
  });
  it("menu.answer: a caller who hung up during the menu closes it by policy once Telnyx says the call is over", async () => {
    const menu = await menuCall();
    const { next } = await takeover();
    world.calls.get(TX.call)!.status = "completed";
    await lastStep(next);
    expect(await command(menu.id)).toMatchObject({ state: "unresolved", failureReason: "leg_ended_effect_unobserved" });
    expect((await db.select().from(unresolvedExecutions).where(eq(unresolvedExecutions.commandId, menu.id)))[0].disposition).toBe("closed-by-policy");
  });

  it.each(["stall", "applied-stall"] as const)("the executor dies at the profile-B stop before voicemail (provider: %s): the redirect was never sent, and is never sent by the successor", async mode => {
    const ctx = await CASES["redirect-after-stop"].arrange() as { call: Caller; profileB: string };
    const [redirect] = await byKind("call.redirect");
    world.mode["record-stop"] = mode;
    const dying = dyingApi(api(), (method, path) => method === "POST" && path === `${T}/Calls/${TX.call}/Recordings/${ctx.profileB}.json`, "at-provider");
    void dispatchRedirects(worker.engine, worker.gate, mutationsOf(dying.api).redirect);
    await dying.died;
    world.drainCallbacks();
    const { next, gate } = await takeover();
    world.mode = {};
    await dispatchRedirects(worker.engine, gate, mutationsOf(api()).redirect);
    await lastStep(next);
    expect(effects("redirect")).toHaveLength(0);
    expect(world.recordings.get(ctx.profileB)!.status).toBe(mode === "stall" ? "in-progress" : "completed");
    expect(await command(redirect.id)).toMatchObject({ state: "unresolved" });
    expect((await db.select().from(unresolvedExecutions).where(eq(unresolvedExecutions.commandId, redirect.id)))[0].disposition).toBe("open");
    // Finding F1: the caller is still in the room with no agent path. The founder's ruling: the RN-8 read
    // that finds them there decides one re-send, and it takes them to voicemail.
    expect(world.participants.get(TX.call)!.status).toBe("connected");
    expect(await events("voicemail.redirect_resend_decided")).toEqual([expect.objectContaining({ previousCommandId: redirect.id })]);
    await dispatchRedirects(worker.engine, gate, mutationsOf(api()).redirect);
    expect(effects("redirect")).toHaveLength(1);
    expect(world.participants.get(TX.call)!.status).toBe("completed");
  });
});

// ------------------------------------------------- the takeover inventory

describe("slice 7: the takeover inventory on Telnyx reads (FX-6/FX-7), beside the tick (review E7 C4)", () => {
  /**
   * Two commands in flight at the crash, both done at Telnyx and neither
   * answered: the caller's profile-B recording start (its response never came)
   * and an agent's join document (its callback lost). And busy lines: 25 other
   * live calls on the TeXML app, more than one page of 20.
   */
  async function inFlight() {
    await ensureProfileB();
    const call = await waitingCaller();
    world.mode = { "record-start": "applied-stall" };
    const dying = dyingApi(api(), (method, path) => method === "POST" && path.endsWith("/Recordings.json"), "at-provider");
    void dispatchRecordingStarts(worker.engine, worker.gate, mutationsOf(dying.api).startRecording);
    await dying.died;
    await joins(await agent(), call, TX_AGENT.call, "2", false);
    world.drainCallbacks();
    for (let i = 0; i < 25; i++) world.addCall(`v3:Other${String(i).padStart(20, "0")}`);
    return call;
  }

  it("beside the tick: the same slow reads complete while the tick keeps both leases and its sweeps; then dispatch reopens", async () => {
    await inFlight();
    const next = await acquireExecutorLease(testIdentity(2), worker.engine, async id => id === testIdentity());
    // Telnyx answers the reads waiting at every second tick, so each read outlasts a whole tick, and the walk (seven
    // reads) many, while each stays inside the client's own 2 s read timeout. A step that waited on a read would hold
    // the tick until that timeout gave up on it, and the inventory would fail.
    world.holdReads();
    const recovery = takeoverRecovery(worker.engine, next, reads(), { applyBuffered: () => applyBuffered() });
    const started = Date.now();
    let ticks = 0, stepMs = 0;
    while (next.recoveryRequired && Date.now() - started < 25_000) {
      // One tick: renew, sweep, step. A step never waits on the provider.
      await heartbeatEngine(worker.engine); await heartbeatExecutor(next);
      await sweepDeadlines(worker.engine); await sweepQueueVisits(worker.engine);
      const t = Date.now();
      await recovery.step();
      stepMs = Math.max(stepMs, Date.now() - t);
      ticks++;
      if (ticks % 2 === 0) { world.releaseReads(); world.holdReads(); } // the reads waiting now are answered; the next ones wait
      await sleep(200);
    }
    world.releaseReads();
    expect(next.recoveryRequired).toBe(false);
    expect(await events("executor.inventory_failed")).toEqual([]); // the reads completed, on the first attempt
    expect(stepMs).toBeLessThan(800); // and no step held the tick for one of them
    expect(ticks).toBeGreaterThan(10);
    const [inv] = await db.select().from(executorInventories).where(eq(executorInventories.outcome, "completed"));
    // 27 live calls on the TeXML app and the agents' connection, paged at 20; one live conference, its empty next page ends the walk.
    expect(inv).toMatchObject({ complete: { calls: true, conferences: true }, pages: { calls: 3, conferences: 2 }, commandsExamined: 2, commandsAccepted: 2 });
    expect((inv.seen as { calls: { count: number } }).calls.count).toBe(27);
    // Every list read asked for at most 20 (the fake answers 422 above that).
    for (const r of world.reads) {
      const size = r.query.get("PageSize") ?? r.query.get("page[size]");
      if (size !== null) expect(Number(size)).toBeLessThanOrEqual(20);
    }
    // Both were done at Telnyx: found by read, and accepted.
    expect((await byKind("recording.start"))[0].state).toBe("accepted");
    expect((await byKind("member.join")).map(c => c.state)).toEqual(["accepted", "accepted"]);
    expect(await new ExecutorGate(next).run(async () => "send")).toBe("send");
  }, 40_000);

  it("a read API that is down keeps dispatch closed and says why; the next attempt after the retry wait reopens it", async () => {
    await inFlight();
    const next = await acquireExecutorLease(testIdentity(2), worker.engine, async id => id === testIdentity());
    world.readsDown = true;
    let now = 0;
    const recovery = takeoverRecovery(worker.engine, next, reads(), { retryMs: 10_000, now: () => now, applyBuffered: () => applyBuffered() });
    expect(await recovery.step()).toBeNull(); // reads started beside the tick
    let failed = null;
    for (let i = 0; i < 200 && !failed; i++) { await sleep(5); failed = await recovery.step(); }
    expect(failed).toMatchObject({ outcome: "failed", reason: "telnyx_api_503" });
    expect(await events("executor.inventory_failed")).toHaveLength(1);
    await expect(new ExecutorGate(next).run(async () => "send")).rejects.toThrow("executor_inventory_required");
    world.readsDown = false;
    expect(await recovery.step()).toBeNull(); // still waiting out the retry
    now += 10_000;
    for (let i = 0; i < 400 && next.recoveryRequired; i++) { await recovery.step(); await sleep(5); }
    expect(next.recoveryRequired).toBe(false);
    expect(await events("executor.dispatch_resumed")).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ TX-E6

describe("slice 7 / TX-E6: duplicate labels and first-participant terms — what Cape relies on", () => {
  /**
   * Telnyx documents neither which participant's conference terms a room keeps
   * (Twilio: the first's) nor what a second participant with the same label
   * does (DR G10). Cape relies on neither: every way in repeats the same
   * callback terms, every label is the joining leg's own id (a primary key, so
   * Cape never puts two participants with one label in a room), and a callback
   * is attributed only when its CallSid binding AND its label agree. These
   * tests pin those three, so whatever TX-E6 finds on a real call, nothing
   * here depends on it.
   */
  const attr = (doc: string, name: string) => new RegExp(`<Conference[^>]* ${name}="([^"]*)"`).exec(doc)?.[1];

  it("every way into the room repeats the same callback terms (CL-3), and labels each member with its own leg id", async () => {
    const call = await waitingCaller();
    const agentLeg = await joins(await agent(), call);
    const customerDoc = call.doc, agentDoc = lastAgentDoc;
    for (const [doc, leg] of [[customerDoc, call.legId], [agentDoc, agentLeg]] as const) {
      expect(attr(doc, "statusCallback")).toBe(`${e.BASE_URL}/api/voice/telnyx/conference-status`);
      expect(attr(doc, "statusCallbackMethod")).toBe("POST");
      expect(attr(doc, "statusCallbackEvent")).toBe("start end join leave speaker");
      expect(attr(doc, "participantLabel")).toBe(leg);
    }
    // The external create documents only `start end join leave`: the events every correctness path reads (session start/end,
    // member join/leave) are in both; `speaker` facts are recorded, never decided on.
    const { externalParticipantForm } = await import("@/lib/driver/telnyx/originate");
    const ext = externalParticipantForm({ baseUrl: e.BASE_URL, to: DEST, from: TX.number, label: "leg_externalxxxxxxx", ringTimeoutSeconds: 30, maxSeconds: 1800 });
    expect([ext.ConferenceStatusCallback, ext.ConferenceStatusCallbackMethod, ext.ConferenceStatusCallbackEvent, ext.Label])
      .toEqual([`${e.BASE_URL}/api/voice/telnyx/conference-status`, "POST", "start end join leave", "leg_externalxxxxxxx"]);
    expect(call.legId).not.toBe(agentLeg);
  });

  it("a callback is ours only when its CallSid binding and its label agree: a duplicate label on another call, or our call under another label, is quarantined", async () => {
    const call = await waitingCaller();
    const before = (await db.select().from(observationInbox)).length;
    const STRANGER = "v3:StrangerStrangerStrangerStr_0123456789";
    await deliver([joinedCallback(STRANGER, call.legId, call.mediaSessionId, "7"), joinedCallback(TX.call, "leg_someoneelsexxxxx", call.mediaSessionId, "8")]);
    await correlateInbox(worker.engine);
    const rows = (await db.select().from(observationInbox).orderBy(observationInbox.id)).slice(before);
    expect(rows.map(r => r.state)).toEqual(["quarantined", "quarantined"]);
    // The caller's own join stays the one effect.
    expect((await db.select().from(operations)).filter(o => o.kind === "admit-customer-leg").map(o => o.state)).toEqual(["effected"]);
  });

  it.each(["first", "last"] as const)("a participant read by label that names a CallSid already another leg's binds nothing (Telnyx picks the %s of two)", async pick => {
    const s = await onCall();
    await db.insert(transferDestinations).values({ id: "xtd_billingpartnerxx", tenantId: "tnt_tx", clientId: "cli_tx", label: "Billing partner", e164: DEST, maxMinutes: 30 });
    const r = await transferCall(worker.engine, { ...s.a, interactionId: s.call.interactionId, target: { kind: "external", destinationId: "xtd_billingpartnerxx" }, note: null });
    if (r.status !== "accepted") throw new Error(r.reason);
    const m = mutationsOf(api());
    await dispatchCleanup(worker.engine, worker.gate, m.terminate);
    await dispatchHolds(worker.engine, worker.gate, m.hold, reads());
    await deliver(); await correlateInbox(worker.engine);
    // The create is lost (a 5xx after Telnyx placed it) …
    world.mode.originate = "applied-5xx";
    await dispatchOriginations(worker.engine, worker.gate, m.originateIntoSession);
    const [orig] = await byKind("participant.originate");
    expect(orig.state).toBe("uncertain");
    const placed = effects("originate")[0].callSid!;
    // … and Telnyx also answers that label with Ann's (ended, bound) call — hypothetical: TX-E6 is undocumented.
    world.participants.set(TX_AGENT.call, { ...world.participants.get(TX_AGENT.call)!, label: String(orig.desiredEffect.legId), status: "connected",
      joinedAt: 0 });
    world.participants.get(placed)!.joinedAt = Date.now();
    world.labelPick = pick;
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '11 seconds', dispatched_at = dispatched_at - interval '11 seconds'`;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    const [bound] = await db.select().from(adapterBindings).where(eq(adapterBindings.ourId, String(orig.desiredEffect.legId)));
    if (pick === "first") {
      // The read named Ann's call, already bound to her leg: refused, nothing bound, still uncertain — never a guess.
      expect(bound).toBeUndefined();
      expect((await command(orig.id)).state).toBe("uncertain");
    } else {
      expect(bound?.providerId).toBe(placed);
      expect((await command(orig.id)).state).toBe("accepted");
    }
    expect(effects("originate")).toHaveLength(1);
  });
});

// ------------------------------------------------- provider copy deletion

describe("slice 7: the provider's copy of a recording (DR §6 question 8), behind CAPE_PROVIDER_RECORDING_DELETE", () => {
  /**
   * A closed-hours voicemail on Telnyx, imported and verified: Telnyx holds the
   * recording (the world), we hold its WAV in `dir`.
   */
  async function importedVoicemail(opts: { importIt?: boolean; body?: Buffer } = {}) {
    await sql`UPDATE calendar_days SET kind = 'closed' WHERE id = 'cdy_force'`;
    world.addCall(TX.call);
    expect((await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()))).status).toBe(200);
    const [seg] = await db.select().from(recordingSegments);
    world.recordings.set(TX.recording, { callSid: TX.call, status: "completed", source: "RecordVerb", channels: 1, segment: seg.id });
    for (const status of ["in-progress", "completed"]) await deliver([{ route: "recording-status", query: `segment=${seg.id}`, fields: { AccountSid: TX.account,
      CallSid: TX.call, CallSidLegacy: TX.call, ConnectionId: TX.app, RecordingChannels: "1", RecordingSid: TX.recording, RecordingSource: "RecordVerb",
      RecordingStatus: status, ...(status === "completed" ? { RecordingDuration: "5" } : {}) } }]);
    await applyPendingRecordingStatuses(worker.engine);
    const dir = await mkdtemp(path.join(tmpdir(), "cape-t7-"));
    if (opts.importIt !== false) {
      const body = opts.body ?? synthWav(5, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)]);
      await importCompletedSegments(worker.engine, { storageDir: dir,
        downloadRecording: telnyxRecordingDownload(api(), TX.account, async () => ({ status: 200, body })) });
    }
    return { seg: (await db.select().from(recordingSegments))[0], dir };
  }
  const pass = (dir: string) => deleteProviderCopies(worker.engine, { deleteRecording: telnyxRecordingDelete(api(), TX.account), storageDir: dir });
  const deletes = () => world.effects.filter(x => x.kind === "recording-delete");
  /** Review EA B3: a kept or failed copy is retried after a back-off (2^attempts minutes); let it elapse. */
  const backedOff = () => sql`UPDATE recording_segments SET provider_delete_attempted_at = provider_delete_attempted_at - interval '1 day'`;

  it("after a verified import: one DELETE of that recording, recorded on the segment and in the call's log; never asked again", async () => {
    const { seg, dir } = await importedVoicemail();
    expect(seg).toMatchObject({ importState: "imported", providerDeletedAt: null });
    expect(await pass(dir)).toEqual({ deleted: 1, absent: 0, kept: 0, failed: 0 });
    const asked = world.fake.requests.filter(r => r.method === "DELETE");
    expect(asked.map(r => [r.path, r.authorization])).toEqual([[`${T}/Recordings/${TX.recording}.json`, `Bearer ${KEY}`]]);
    expect(world.recordings.has(TX.recording)).toBe(false);
    expect((await db.select().from(recordingSegments))[0]).toMatchObject({ importState: "imported", providerDeletedAt: expect.any(Date),
      storageKey: seg.storageKey, sha256: seg.sha256 });
    expect(await events("recording.provider_copy_deleted")).toEqual([expect.objectContaining({ segmentId: seg.id, providerRecordingId: TX.recording,
      provider: "telnyx", result: "deleted", sha256: seg.sha256 })]);
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 0, failed: 0 });
    expect(deletes()).toHaveLength(1);
  });

  it("never before our copy exists: a pending import, and a failed one (the provider's may be the only copy), are left alone", async () => {
    const { dir } = await importedVoicemail({ importIt: false });
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 0, failed: 0 });
    await importCompletedSegments(worker.engine, { storageDir: dir,
      downloadRecording: telnyxRecordingDownload(api(), TX.account, async () => ({ status: 200, body: synthWav(5, [() => 0, () => 0]) })), attempts: 1 });
    expect((await db.select().from(recordingSegments))[0].importState).toBe("failed"); // two channels for a mono profile
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 0, failed: 0 });
    expect(deletes()).toHaveLength(0);
  });

  it("keeps the provider's copy when ours is gone or no longer hashes to what the import verified, and under legal hold", async () => {
    const { seg, dir } = await importedVoicemail();
    const file = path.join(dir, seg.storageKey!);
    await writeFile(file, Buffer.from("not the audio we verified"));
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 1, failed: 0 });
    await rm(file);
    await backedOff();
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 1, failed: 0 });
    expect(deletes()).toHaveLength(0);
    expect((await events("recording.provider_copy_kept")).map(x => x.reason)).toEqual(["local_copy_mismatch", "local_copy_missing"]);
    // Restored, but held: still kept, and not even considered.
    await writeFile(file, synthWav(5, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)]));
    await sql`UPDATE recordings SET legal_hold = 'yes'`;
    await backedOff();
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 0, failed: 0 });
    await sql`UPDATE recordings SET legal_hold = 'no'`;
    expect(await pass(dir)).toMatchObject({ deleted: 1 });
  });

  it("a failed delete deletes nothing on our side and is asked again after its back-off; one Telnyx did but whose answer was lost is a 404 next time, recorded as already gone", async () => {
    const { dir } = await importedVoicemail();
    world.mode["recording-delete"] = "stall";
    world.readDelayMs = 0;
    const timedOut = deleteProviderCopies(worker.engine, { deleteRecording: telnyxRecordingDelete(telnyxApi({ apiKey: KEY, base: world.url, timeoutMs: 200 }), TX.account),
      storageDir: dir });
    expect(await timedOut).toEqual({ deleted: 0, absent: 0, kept: 0, failed: 1 });
    expect((await db.select().from(recordingSegments))[0]).toMatchObject({ providerDeletedAt: null, providerDeleteAttempts: 1 });
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 0, failed: 0 }); // backing off
    await backedOff();
    world.mode["recording-delete"] = "applied-5xx";
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 0, failed: 1 });
    expect(world.recordings.has(TX.recording)).toBe(false); // Telnyx did delete it
    world.mode = {};
    await backedOff();
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 1, kept: 0, failed: 0 });
    expect(await events("recording.provider_copy_deleted")).toEqual([expect.objectContaining({ result: "absent" })]);
  });

  // ---- review EA B3–B5 (what had to hold before the founder could turn it on; on by default since the ruling)
  it("B3: twenty older copies that cannot be deleted (our file gone) back off and are surfaced, instead of starving a newer verified one", async () => {
    const { seg, dir } = await importedVoicemail();
    await sql`INSERT INTO recording_segments (id, recording_id, profile_id, declared_channels, channel_map, import_state, storage_key, sha256, created_at)
      SELECT 'rsg_old' || lpad(i::text, 13, '0'), recording_id, profile_id, declared_channels, channel_map, 'imported',
        'recordings/gone-' || i || '.wav', repeat('0', 64), created_at - interval '1 hour'
      FROM recording_segments, generate_series(1, 20) i WHERE id = ${seg.id}`;
    await sql`INSERT INTO adapter_bindings (id, driver, provider_scope, provider_id, our_kind, our_id)
      SELECT 'bnd_old' || lpad(i::text, 13, '0'), 'telnyx', ${TX.account}, 'gone-' || i, 'recording_segment', 'rsg_old' || lpad(i::text, 13, '0')
      FROM generate_series(1, 20) i`;
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 20, failed: 0 });
    expect(await events("recording.provider_copy_kept")).toHaveLength(20);
    expect((await events("recording.provider_copy_kept"))[0]).toMatchObject({ reason: "local_copy_missing", attempts: 1 });
    // The next pass is not blocked by them: the newer, verified copy is deleted.
    expect(await pass(dir)).toEqual({ deleted: 1, absent: 0, kept: 0, failed: 0 });
    expect(world.recordings.has(TX.recording)).toBe(false);
    expect(deletes().map(d => d.recordingSid)).toEqual([TX.recording]);
  });

  it("B4: our copy is fsynced (file and directory) when it is imported, and again before the provider's copy is deleted", async () => {
    vi.mocked(writeFileDurably).mockClear(); vi.mocked(syncFile).mockClear();
    const { seg, dir } = await importedVoicemail();
    const file = path.join(dir, seg.storageKey!);
    expect(vi.mocked(writeFileDurably).mock.calls.map(c => c[0])).toEqual([file]);
    let syncedBeforeDelete: string[] | null = null;
    world.onEffect = effect => { if (effect.kind === "recording-delete") syncedBeforeDelete = vi.mocked(syncFile).mock.calls.map(c => c[0]); };
    expect(await pass(dir)).toMatchObject({ deleted: 1 });
    expect(syncedBeforeDelete).toEqual([path.resolve(file)]);
  });

  it("review EB B4: a recording on the account that is not ours — another instance's fallback voicemail to the same number — is never imported while the number is on its app, and never deleted", async () => {
    // Ours: a closed-hours voicemail this instance planned (the ruling deletes Telnyx's copy once ours is verified).
    const { dir } = await importedVoicemail({ importIt: false });
    const OTHER_CALL = "v3:OtherInstanceOtherInstanceOtherInstance01", OTHER_REC = "0d1e2f30-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
    world.addCall(OTHER_CALL, { status: "completed", connection: "9876543210", to: TX.number, from: TX.caller, startTime: new Date(Date.now() - 60 * 60_000) });
    world.recordings.set(OTHER_REC, { callSid: OTHER_CALL, status: "completed", source: "RecordVerb", channels: 1, segment: null });
    const listing = telnyxOutageListing(api(), TX.account, TX.app, e.BASE_URL);
    // The number is on the other instance's TeXML app: its calls are not ours to list.
    world.numberConnections.set(TX.number, "9876543210");
    expect(await importOutageVoicemails(worker.engine, listing, { lookbackHours: 24 })).toEqual({ callsSeen: 0, recordingsSeen: 0, recovered: 0, outageImported: 0, callsKnown: 0, capped: [] });
    expect(world.fake.requests.filter(r => r.path === `${T}/Calls`)).toEqual([]);
    // Moved to our app inside the lookback (the residue) — which changes the number's record after that call started: imported as an
    // outage voicemail, but nothing proves Telnyx routed that call to us (decision D23), so its provider copy is kept.
    world.numberConnections.clear();
    world.numberUpdatedAt.set(TX.number, new Date(Date.now() - 30 * 60_000));
    expect(await importOutageVoicemails(worker.engine, listing, { lookbackHours: 24 })).toMatchObject({ outageImported: 1 });
    expect(await events("voicemail.outage_imported")).toEqual([expect.objectContaining({ routedHere: false })]);
    await importCompletedSegments(worker.engine, { storageDir: dir, downloadRecording: telnyxRecordingDownload(api(), TX.account,
      async () => ({ status: 200, body: synthWav(5, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)]) })) });
    expect((await db.select().from(recordingSegments)).map(x => x.importState)).toEqual(["imported", "imported"]);
    expect(await pass(dir)).toEqual({ deleted: 1, absent: 0, kept: 0, failed: 0 });
    expect(deletes().map(d => d.recordingSid)).toEqual([TX.recording]);
    expect(world.recordings.has(OTHER_REC)).toBe(true);
    await backedOff();
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 0, failed: 0 });
  });

  // ---- decision D23 (founder): an outage voicemail's copy goes too — when Telnyx's own records prove the call was ours
  const OUTAGE_CALL = "v3:FallbackBinFallbackBinFallbackBinFallback01", OUTAGE_REC = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
  /** A voicemail the fallback Bin took while we were down, ten minutes ago, found by outage recovery and (unless told not to) imported. */
  async function outageVoicemail(opts: { importIt?: boolean; call?: string; rec?: string; dir?: string } = {}) {
    const call = opts.call ?? OUTAGE_CALL, rec = opts.rec ?? OUTAGE_REC;
    world.addCall(call, { status: "completed", to: TX.number, from: TX.caller, startTime: new Date(Date.now() - 10 * 60_000) });
    world.recordings.set(rec, { callSid: call, status: "completed", source: "RecordVerb", channels: 1, segment: null });
    expect(await importOutageVoicemails(worker.engine, telnyxOutageListing(api(), TX.account, TX.app, e.BASE_URL), { lookbackHours: 24 }))
      .toMatchObject({ outageImported: 1 });
    const dir = opts.dir ?? await mkdtemp(path.join(tmpdir(), "cape-t7-"));
    if (opts.importIt !== false) await importCompletedSegments(worker.engine, { storageDir: dir, downloadRecording: telnyxRecordingDownload(api(), TX.account,
      async () => ({ status: 200, body: synthWav(5, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)]) })) });
    const [b] = await db.select().from(adapterBindings).where(eq(adapterBindings.providerId, rec));
    return { seg: (await db.select().from(recordingSegments).where(eq(recordingSegments.id, b.ourId)))[0], dir };
  }

  it("D23: an outage voicemail on a call Telnyx routed to this instance — the number on our app and unchanged since the call started, the app ours (its voice URL) and unchanged — loses Telnyx's copy after its verified import, recorded as a planned one's is", async () => {
    const { seg, dir } = await outageVoicemail({ importIt: false });
    expect(await events("voicemail.outage_imported")).toEqual([expect.objectContaining({ segmentId: seg.id, routedHere: true })]);
    expect(seg).toMatchObject({ importState: "pending", outageRoutedHere: true });
    // Never before our copy exists.
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 0, failed: 0 });
    await importCompletedSegments(worker.engine, { storageDir: dir, downloadRecording: telnyxRecordingDownload(api(), TX.account,
      async () => ({ status: 200, body: synthWav(5, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)]) })) });
    expect((await db.select().from(recordingSegments))[0].importState).toBe("imported");
    vi.mocked(syncFile).mockClear();
    expect(await pass(dir)).toEqual({ deleted: 1, absent: 0, kept: 0, failed: 0 });
    expect(vi.mocked(syncFile)).toHaveBeenCalledTimes(1); // fsynced again before the provider was asked
    expect(world.fake.requests.filter(r => r.method === "DELETE").map(r => r.path)).toEqual([`${T}/Recordings/${OUTAGE_REC}.json`]);
    expect(world.recordings.has(OUTAGE_REC)).toBe(false);
    expect(await events("recording.provider_copy_deleted")).toEqual([expect.objectContaining({ segmentId: seg.id, providerRecordingId: OUTAGE_REC,
      provider: "telnyx", result: "deleted" })]);
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 0, failed: 0 });
    expect(deletes()).toHaveLength(1);
  });

  it("D23 keeps every guarantee a planned recording has: legal hold keeps the copy, a lost local copy keeps it, and one Telnyx already deleted is recorded as gone", async () => {
    const { seg, dir } = await outageVoicemail();
    await sql`UPDATE recordings SET legal_hold = 'yes'`;
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 0, failed: 0 });
    await sql`UPDATE recordings SET legal_hold = 'no'`;
    const file = path.join(dir, seg.storageKey!);
    const audio = await readFile(file);
    await rm(file);
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 1, failed: 0 });
    await writeFile(file, audio);
    world.recordings.delete(OUTAGE_REC); // Telnyx deleted it itself meanwhile
    await backedOff();
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 1, kept: 0, failed: 0 });
    expect((await db.select().from(recordingSegments))[0].providerDeletedAt).toEqual(expect.any(Date));
  });

  it("D23: without that proof an outage voicemail is imported and keeps Telnyx's copy — the app's voice URL is another instance's, the app was changed after the call, or it was imported before D23", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "cape-t7-"));
    world.app.voiceUrl = "https://staging.example.invalid/api/voice/telnyx/incoming";
    const a = await outageVoicemail({ dir, call: "v3:VoiceUrlElsewhereVoiceUrlElsewhereVoiceU01", rec: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d" });
    world.app = { voiceUrl: null, updatedAt: new Date(Date.now() - 5 * 60_000) };
    const b = await outageVoicemail({ dir, call: "v3:AppChangedAfterAppChangedAfterAppChange01", rec: "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e" });
    expect([a.seg.outageRoutedHere, b.seg.outageRoutedHere]).toEqual([false, false]);
    world.app = { voiceUrl: null, updatedAt: new Date(Date.now() - 24 * 60 * 60_000) };
    const c = await outageVoicemail({ dir });
    expect(c.seg.outageRoutedHere).toBe(true);
    await sql`UPDATE recording_segments SET outage_routed_here = NULL WHERE id = ${c.seg.id}`; // an outage import from before 0022
    expect((await db.select().from(recordingSegments)).map(x => x.importState)).toEqual(["imported", "imported", "imported"]);
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 0, failed: 0 });
    expect(deletes()).toEqual([]);
    await sql`UPDATE recording_segments SET outage_routed_here = true WHERE id = ${c.seg.id}`;
    expect(await pass(dir)).toEqual({ deleted: 1, absent: 0, kept: 0, failed: 0 });
    expect(deletes().map(d => d.recordingSid)).toEqual([OUTAGE_REC]);
  });

  it("B5: the legal hold is re-read under the recording's lock at delete time — a hold placed after the row was selected keeps the provider's copy", async () => {
    const { dir } = await importedVoicemail();
    // The hold lands while the pass is reading our copy, after it selected the row.
    vi.mocked(syncFile).mockImplementationOnce(async file => {
      await sql`UPDATE recordings SET legal_hold = 'yes'`;
      const real = await vi.importActual<typeof import("@/lib/recording/durable")>("@/lib/recording/durable");
      await real.syncFile(file);
    });
    expect(await pass(dir)).toEqual({ deleted: 0, absent: 0, kept: 1, failed: 0 });
    expect(deletes()).toEqual([]);
    expect(world.recordings.has(TX.recording)).toBe(true);
    expect((await db.select().from(recordingSegments))[0].providerDeletedAt).toBeNull();
  });
});

// ------------------------------------------------- review EA: A1, A2, B1, B2, C1, C2

describe("review EA: a join found by read, max wait, and the never-stranded redirect", () => {
  const agentJoinOf = async () => (await byKind("member.join")).find(c => c.agentSessionGeneration !== null)!;
  /** The visit entered (and the accept was made) `s` seconds earlier than it was. */
  const shiftVisit = (s: number) => sql`UPDATE queue_visits SET entered_at = entered_at - ${s} * interval '1 second',
    accepted_at = accepted_at - ${s} * interval '1 second'`;
  const visit = async () => (await db.select().from(queueVisits))[0];
  const opState = async (id: string) => (await db.select().from(operations).where(eq(operations.id, id)))[0].state;

  it("A1 (recovery): an agent's join whose callback was lost in a crash, read inside its deadline, answers the caller as the callback would; max wait then never takes them out of the conversation", async () => {
    const call = await waitingCaller();
    await joins(await agent(), call, TX_AGENT.call, "2", false);
    const join = await agentJoinOf();
    await takeover();
    expect(await command(join.id)).toMatchObject({ state: "accepted" });
    expect(await opState(join.operationId)).toBe("effected");
    expect(await visit()).toMatchObject({ state: "left", exitReason: "answered" });
    await shiftVisit(131);
    await sweepQueueVisits(worker.engine);
    expect(await byKind("call.redirect")).toEqual([]);
    // Its real callback, arriving after all, is the same effected join — never a late-join eviction.
    await deliver([joinedCallback(TX_AGENT.call, String(join.desiredEffect.legId), call.mediaSessionId, "3", TX_AGENT.connection)]);
    await correlateInbox(worker.engine);
    expect(await byKind("leg.terminate-obsolete")).toEqual([]);
    expect(world.participants.get(TX_AGENT.call)!.status).toBe("connected");
  });

  it("B2 (recovery): the caller's own join callback lost in a crash — the read inside its deadline confirms them, so they are offered and their recording is planned", async () => {
    await ensureProfileB();
    await inboundDocument();
    const [join] = await byKind("member.join");
    await takeover();
    expect(await opState(join.operationId)).toBe("effected");
    expect(await listOffers("tnt_tx")).toEqual([expect.objectContaining({ interactionId: join.interactionId })]);
    expect(await db.select().from(recordings).where(eq(recordings.interactionId, join.interactionId!))).toHaveLength(1);
  });

  it("A1 (founder's ruling, 7 Oct): a join found by read only after its effect deadline is proof — the call is the agent's: never redirected to voicemail, the agent's leg never ended", async () => {
    const call = await waitingCaller();
    await joins(await agent(), call, TX_AGENT.call, "2", false);
    const join = await agentJoinOf();
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE id = ${join.operationId}`;
    await sweepDeadlines(worker.engine);
    expect(await command(join.id)).toMatchObject({ state: "uncertain" });
    expect(await opState(join.operationId)).toBe("failed");
    // Max wait + grace pass before the read lands: the failed, uncertain join still holds the caller's visit.
    await shiftVisit(131);
    await sweepQueueVisits(worker.engine);
    expect(await visit()).toMatchObject({ state: "waiting" });
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '61 seconds', dispatched_at = dispatched_at - interval '61 seconds'`;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect(await command(join.id)).toMatchObject({ state: "accepted" });
    expect(await opState(join.operationId)).toBe("effected");
    expect(await events("operation.effected")).toEqual(expect.arrayContaining([expect.objectContaining({ commandId: join.id,
      evidence: "participant.read", afterDeadline: true })]));
    expect(await visit()).toMatchObject({ state: "left", exitReason: "answered" });
    await shiftVisit(90); // past the 90 s bound: nothing left to time out
    await sweepQueueVisits(worker.engine);
    expect(await byKind("call.redirect")).toEqual([]);
    // The real callback, arriving after all, is the same effected join — never a late-join eviction.
    await deliver([joinedCallback(TX_AGENT.call, String(join.desiredEffect.legId), call.mediaSessionId, "3", TX_AGENT.connection)]);
    await correlateInbox(worker.engine);
    expect(await byKind("leg.terminate-obsolete")).toEqual([]);
    expect(world.participants.get(TX_AGENT.call)!.status).toBe("connected");
  });

  it("A1 (ruling, bounded): a failed join no read ever confirms still ends in voicemail at max wait + grace + 90 s", async () => {
    const call = await waitingCaller();
    await joins(await agent(), call, TX_AGENT.call, "2", false);
    const join = await agentJoinOf();
    world.participants.delete(TX_AGENT.call); // the agent never reached the room
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE id = ${join.operationId}`;
    await sweepDeadlines(worker.engine);
    await sql`UPDATE command_submissions SET pre_send_at = pre_send_at - interval '61 seconds', dispatched_at = dispatched_at - interval '61 seconds'`;
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect(await command(join.id)).toMatchObject({ state: "uncertain" });
    await shiftVisit(219);
    await sweepQueueVisits(worker.engine);
    expect(await visit()).toMatchObject({ state: "waiting" });
    await shiftVisit(2);
    await sweepQueueVisits(worker.engine);
    expect(await visit()).toMatchObject({ state: "left", exitReason: "timed-out" });
    expect(await byKind("call.redirect")).toHaveLength(1);
    expect(call).toBeTruthy();
  });

  it("A1: an accepted offer whose join document is not fetched yet holds max wait too, within the same bound", async () => {
    const call = await waitingCaller();
    const who = await agent();
    expect((await acceptService(worker.engine)({ ...who, interactionId: call.interactionId })).status).toBe("accepted");
    await shiftVisit(131);
    await sweepQueueVisits(worker.engine);
    expect(await visit()).toMatchObject({ state: "waiting" });
    await shiftVisit(90);
    await sweepQueueVisits(worker.engine);
    expect(await visit()).toMatchObject({ state: "left", exitReason: "timed-out" });
  });

  it("A2: a redirect Telnyx refused (429) was never applied — it fails never-executed and the existing retry sends it again", async () => {
    await waitingCaller();
    await shiftVisit(121);
    await sweepQueueVisits(worker.engine);
    world.mode.redirect = "rejected";
    await dispatchRedirects(worker.engine, worker.gate, mutationsOf(api()).redirect);
    const [first] = await byKind("call.redirect");
    expect(first).toMatchObject({ state: "failed" });
    expect((await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, first.id)))[0])
      .toMatchObject({ responseClass: "rejected", knowledgeState: "never-executed", proofSource: "provider-rejection" });
    world.mode = {};
    await sql`UPDATE queue_visits SET last_redirect_at = last_redirect_at - interval '6 seconds'`;
    await sweepQueueVisits(worker.engine);
    await dispatchRedirects(worker.engine, worker.gate, mutationsOf(api()).redirect);
    expect((await byKind("call.redirect")).map(c => c.state)).toEqual(["failed", "accepted"]);
    expect(effects("redirect").map(x => x.applied)).toEqual([false, true]);
    expect(world.participants.get(TX.call)!.status).toBe("completed");
  });

  /** The redirect's submissions moved `s` seconds into the past (RN-8's anchor). */
  const sentAgo = (commandId: string, s: number) => sql`UPDATE command_submissions SET pre_send_at = clock_timestamp() - ${s} * interval '1 second',
    dispatched_at = clock_timestamp() - ${s} * interval '1 second' WHERE command_id = ${commandId}`;
  /** Max wait, then the redirect sent once and answered 500 without being applied: its outcome is unknown. */
  async function unknownRedirect() {
    await waitingCaller();
    await shiftVisit(121);
    await sweepQueueVisits(worker.engine);
    world.mode.redirect = "unapplied-5xx";
    await dispatchRedirects(worker.engine, worker.gate, mutationsOf(api()).redirect);
    const [redirect] = await byKind("call.redirect");
    expect(redirect.state).toBe("uncertain");
    world.mode = {};
    return redirect;
  }

  it("A2 (founder's ruling, 7 Oct): a redirect whose outcome is unknown, and that a read from step 1 cannot prove took (the caller still in the room, no voicemail recording), is re-sent once — and the caller reaches voicemail", async () => {
    const redirect = await unknownRedirect();
    await sentAgo(redirect.id, 11);
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect(await byKind("call.redirect")).toHaveLength(1); // step 0: too early to say
    await sentAgo(redirect.id, 61);
    await reconcileUncertain(worker.engine, worker.executor, reads());
    // Why, recorded: the decision's event and the new command's own effect.
    expect(await events("voicemail.redirect_resend_decided")).toEqual([expect.objectContaining({ previousCommandId: redirect.id, reason: "redirect_not_taken",
      step: 1, callerInRoom: true, callStatus: "in-progress" })]);
    const [, resend] = await byKind("call.redirect");
    expect(resend).toMatchObject({ state: "pending", desiredEffect: expect.objectContaining({ resendOf: redirect.id, visitId: redirect.desiredEffect.visitId }) });
    expect(resend.desiredEffect.segmentId).not.toBe(redirect.desiredEffect.segmentId);
    expect(await events("alert.raised")).toEqual([]); // not stranded: the re-send is on its way
    // The first, still uncertain, does not fence out its own re-send.
    await dispatchRedirects(worker.engine, worker.gate, mutationsOf(api()).redirect);
    expect(effects("redirect").map(x => x.applied)).toEqual([false, true]);
    expect(world.participants.get(TX.call)!.status).toBe("completed");
    expect(await command(resend.id)).toMatchObject({ state: "accepted" });
    expect(await command(redirect.id)).toMatchObject({ state: "uncertain" }); // never claimed, never `never-executed`
    // Later steps of the first find the caller gone from the room: nothing more is decided or sent.
    // The re-send's recording is on the call, its callbacks not in yet: it proves neither redirect by read, so it is
    // never bound to the first one's segment (a guess would file one voicemail under the other's plan).
    await sentAgo(redirect.id, 301);
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect((await db.select().from(reconciliationLookups).where(eq(reconciliationLookups.commandId, redirect.id))).map(l => l.result).at(-1)).toBe("ambiguous");
    expect(await db.select().from(adapterBindings).where(eq(adapterBindings.ourId, String(redirect.desiredEffect.segmentId)))).toEqual([]);
    await dispatchRedirects(worker.engine, worker.gate, mutationsOf(api()).redirect);
    expect(await byKind("call.redirect")).toHaveLength(2);
    expect(effects("redirect")).toHaveLength(2);
  });

  it("A2 (ruling): exactly once — a re-send whose own outcome is unknown is never re-sent; its read pages caller_stranded", async () => {
    const redirect = await unknownRedirect();
    await sentAgo(redirect.id, 61);
    await reconcileUncertain(worker.engine, worker.executor, reads());
    world.mode.redirect = "unapplied-5xx";
    await dispatchRedirects(worker.engine, worker.gate, mutationsOf(api()).redirect);
    world.mode = {};
    const [, resend] = await byKind("call.redirect");
    expect(resend.state).toBe("uncertain");
    for (const s of [61, 301]) {
      await sentAgo(resend.id, s); await sentAgo(redirect.id, s + 60);
      await reconcileUncertain(worker.engine, worker.executor, reads());
      await sql`UPDATE queue_visits SET last_redirect_at = last_redirect_at - interval '1 minute'`;
      await sweepQueueVisits(worker.engine);
      await dispatchRedirects(worker.engine, worker.gate, mutationsOf(api()).redirect);
    }
    expect(await byKind("call.redirect")).toHaveLength(2);
    expect(effects("redirect")).toHaveLength(2);
    expect(await events("voicemail.redirect_resend_decided")).toHaveLength(1);
    expect(await events("alert.raised")).toEqual([expect.objectContaining({ kind: "caller_stranded", reason: "redirect_not_taken", commandId: resend.id, step: 1 })]);
    expect(world.participants.get(TX.call)!.status).toBe("connected");
  });

  it("A2 (ruling): no re-send when the reads fail, when the caller is not found in the room, or when a read proves the redirect took", async () => {
    const redirect = await unknownRedirect();
    world.readsDown = true;
    await sentAgo(redirect.id, 61);
    await reconcileUncertain(worker.engine, worker.executor, reads());
    world.readsDown = false;
    expect(await byKind("call.redirect")).toHaveLength(1); // a failed read proves nothing, so decides nothing
    const caller = world.participants.get(TX.call)!;
    world.participants.delete(TX.call);
    await sentAgo(redirect.id, 301);
    await reconcileUncertain(worker.engine, worker.executor, reads());
    world.participants.set(TX.call, caller);
    expect(await byKind("call.redirect")).toHaveLength(1); // not in the room: nothing says they are stranded there
    world.recordings.set(TX.recording, { callSid: TX.call, status: "in-progress", source: "RecordVerb", channels: 1, segment: String(redirect.desiredEffect.segmentId) });
    await sentAgo(redirect.id, 1801);
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect(await command(redirect.id)).toMatchObject({ state: "accepted" });
    expect(await byKind("call.redirect")).toHaveLength(1);
    expect(await events("voicemail.redirect_resend_decided")).toEqual([]);
  });

  it("B1: a refused room-name filter (unverified live) is no answer — the join falls through to its call read, and the inventory completes", async () => {
    await inboundDocument();
    world.friendlyNameRefused = true;
    const [join] = await byKind("member.join");
    await takeover();
    expect((await db.select().from(reconciliationLookups).where(eq(reconciliationLookups.commandId, join.id))).map(l => [l.result, l.detail]))
      .toEqual([["present-unchanged", expect.objectContaining({ roomReadError: "telnyx_api_422" })]]);
    expect(await command(join.id)).toMatchObject({ state: "uncertain" });
    expect(await events("executor.inventory_failed")).toEqual([]);
  });

  it("B1: a join lookup that fails outright leaves only that command uncertain; the inventory completes and dispatch reopens", async () => {
    await inboundDocument();
    world.friendlyNameRefused = true;
    world.callReadsFailing.add(TX.call);
    const [join] = await byKind("member.join");
    const { gate } = await takeover();
    expect((await db.select().from(reconciliationLookups).where(eq(reconciliationLookups.commandId, join.id))).map(l => l.result)).toEqual(["error"]);
    expect(await command(join.id)).toMatchObject({ state: "uncertain" });
    expect(await events("executor.inventory_failed")).toEqual([]);
    expect(await gate.run(async () => "send")).toBe("send");
  });

  it("C1: a deposed executor whose reads settled cannot log a completed inventory, or reopen dispatch, for its dead epoch", async () => {
    const next = await acquireExecutorLease(testIdentity(2), worker.engine, async id => id === testIdentity());
    const recovery = takeoverRecovery(worker.engine, next, reads(), { retryMs: 0, applyBuffered: () => applyBuffered() });
    expect(await recovery.step()).toBeNull();
    await sleep(300); // the reads settle
    await acquireExecutorLease(testIdentity(3), worker.engine, async () => true);
    await expect(recovery.step()).rejects.toThrow("executor_lease_lost");
    expect(await events("executor.inventory_completed")).toEqual([]);
    expect(await events("executor.dispatch_resumed")).toEqual([]);
    expect(next.recoveryRequired).toBe(true);
  });

  it("C2: a timed-out inventory attempt stops reading, so it cannot pile up beside the next attempt", async () => {
    for (let i = 0; i < 45; i++) world.addCall(`v3:Other${String(i).padStart(20, "0")}`);
    world.readDelayMs = 300;
    await expect(readInventory(reads(), { deadlineMs: 450 })).rejects.toThrow("inventory_deadline_exceeded");
    const at = world.reads.length;
    await sleep(1500);
    expect(world.reads.length).toBe(at);
  });
});

// ------------------------------------------- the joining state (orchestrator ruling): early join proof

describe("joining state: an agent's join read early, 0.7 s after her document is served", () => {
  const agentJoinOf = async () => (await byKind("member.join")).find(c => c.agentSessionGeneration !== null)!;
  const opState = async (id: string) => (await db.select().from(operations).where(eq(operations.id, id)))[0].state;
  /** Her document was served `ms` ago (the submission's pre-send mark, as RN-8's anchor). */
  const servedAgo = (commandId: string, ms: number) => sql`UPDATE command_submissions SET pre_send_at = clock_timestamp() - ${ms} * interval '1 millisecond',
    dispatched_at = CASE WHEN dispatched_at IS NULL THEN NULL ELSE clock_timestamp() - ${ms} * interval '1 millisecond' END WHERE command_id = ${commandId}`;
  const participantReads = () => world.reads.filter(r => r.method === "GET" && r.path.includes("/Participants/")).length;
  const joinReads = async () => (await events("agent.join_read")).map(e => [e.step, e.result, e.outcome]);
  /** The caller waiting, Ann's document served and her leg in the room — its participant-join not (yet) reported. */
  async function served() {
    const call = await waitingCaller();
    const a = await agent();
    const leg = await joins(a, call, TX_AGENT.call, "2", false);
    const join = await agentJoinOf();
    expect(join.state).toBe("submitted");
    return { call, a, leg, join };
  }

  it("read first (the Funnel's notification still in flight): the read at 0.7 s confirms her join — the call is hers, and her leg reads joined", async () => {
    const { call, a, leg, join } = await served();
    // Not before 0.7 s: no read at all.
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(0);
    await servedAgo(join.id, 600);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(0);
    expect(participantReads()).toBe(0);
    await servedAgo(join.id, 750);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(1);
    expect(await command(join.id)).toMatchObject({ state: "accepted" });
    expect(await opState(join.operationId)).toBe("effected");
    expect(await events("operation.effected")).toEqual(expect.arrayContaining([expect.objectContaining({ commandId: join.id, evidence: "participant.read" })]));
    expect(await joinReads()).toEqual([[0, "found", "confirmed"]]);
    expect(await agentLeg(a.agentSessionId, call.interactionId)).toBe("joined");
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "answered" });
    // Nothing more is read for it.
    await servedAgo(join.id, 11_000);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(0);
    expect(participantReads()).toBe(1);
    // The notification arriving after all is the same effected join — never a late-join eviction.
    await deliver([joinedCallback(TX_AGENT.call, leg, call.mediaSessionId, "3", TX_AGENT.connection)]);
    await correlateInbox(worker.engine);
    expect(await byKind("leg.terminate-obsolete")).toEqual([]);
    expect(world.participants.get(TX_AGENT.call)!.status).toBe("connected");
  });

  it("notification first: the join is already confirmed, so nothing is read", async () => {
    const { call, a, leg, join } = await served();
    await deliver([joinedCallback(TX_AGENT.call, leg, call.mediaSessionId, "3", TX_AGENT.connection)]);
    await correlateInbox(worker.engine);
    expect(await command(join.id)).toMatchObject({ state: "accepted" });
    await servedAgo(join.id, 1100);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(0);
    expect(participantReads()).toBe(0);
    expect(await joinReads()).toEqual([]);
    expect(await agentLeg(a.agentSessionId, call.interactionId)).toBe("joined");
  });

  it("both, racing: the notification is applied while the read is in flight — one effect, the read recorded as already confirmed", async () => {
    const { call, a, leg, join } = await served();
    await servedAgo(join.id, 1100);
    const r = reads();
    const racing: ProviderReads = { ...r, async fetchParticipant(...args) {
      const p = await r.fetchParticipant(...args);
      await deliver([joinedCallback(TX_AGENT.call, leg, call.mediaSessionId, "3", TX_AGENT.connection)]);
      await correlateInbox(worker.engine);
      return p;
    } };
    expect(await readEarlyJoins(worker.engine, worker.executor, racing)).toBe(1);
    expect(await command(join.id)).toMatchObject({ state: "accepted" });
    expect((await events("operation.effected")).filter(e => e.commandId === join.id)).toEqual([expect.objectContaining({ evidence: "member.joined" })]);
    expect(await joinReads()).toEqual([[0, "found", "already-confirmed"]]);
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "left", exitReason: "answered" });
    expect(await agentLeg(a.agentSessionId, call.interactionId)).toBe("joined");
  });

  it("neither (her leg not in the room yet): read at 0.7 s, again at 2.5 s, then at 10 s — and that last read confirms a join whose notification was lost", async () => {
    const { call, a, join } = await served();
    const inRoom = world.participants.get(TX_AGENT.call)!;
    world.participants.delete(TX_AGENT.call);
    await servedAgo(join.id, 1100);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(1);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(0); // one read a step
    await servedAgo(join.id, 2000);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(0);
    await servedAgo(join.id, 2600);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(1);
    expect(await joinReads()).toEqual([[0, "present-unchanged", "unsettled"], [1, "present-unchanged", "unsettled"]]);
    // Unconfirmed reads change nothing: the command stays submitted, her leg unconfirmed, the caller still waiting.
    expect(await command(join.id)).toMatchObject({ state: "submitted" });
    expect(await opState(join.operationId)).toBe("in_flight");
    expect(await agentLeg(a.agentSessionId, call.interactionId)).toBeNull();
    expect((await db.select().from(queueVisits))[0]).toMatchObject({ state: "waiting" });
    await servedAgo(join.id, 9000);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(0);
    world.participants.set(TX_AGENT.call, inRoom); // she was in the room; its notification never came
    await servedAgo(join.id, 10_100);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(1);
    expect(await joinReads()).toEqual([[0, "present-unchanged", "unsettled"], [1, "present-unchanged", "unsettled"], [2, "found", "confirmed"]]);
    expect(await agentLeg(a.agentSessionId, call.interactionId)).toBe("joined");
    await servedAgo(join.id, 60_000);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(0); // the three steps, no more
  });

  it("neither, and never: a leg that never reaches the room is read three times and left to the join deadline and RN-8 as before", async () => {
    const { call, a, join } = await served();
    world.participants.delete(TX_AGENT.call);
    for (const ms of [1100, 2600, 10_100, 30_000]) { await servedAgo(join.id, ms); await readEarlyJoins(worker.engine, worker.executor, reads()); }
    expect((await joinReads()).map(r => r[0])).toEqual([0, 1, 2]);
    expect(await command(join.id)).toMatchObject({ state: "submitted" });
    expect(await agentLeg(a.agentSessionId, call.interactionId)).toBeNull();
    expect(await events("alert.raised")).toEqual([]);
  });

  it("a missed step is not replayed: a pass that runs late takes the latest step due, once", async () => {
    const { join } = await served();
    world.participants.delete(TX_AGENT.call);
    await servedAgo(join.id, 3000);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(1);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(0);
    expect((await joinReads()).map(r => r[0])).toEqual([1]);
  });

  it("only an agent's join is read early: the caller's own join waits for its notification", async () => {
    await inboundDocument();
    const [join] = await byKind("member.join");
    await servedAgo(join.id, 1100);
    expect(await readEarlyJoins(worker.engine, worker.executor, reads())).toBe(0);
    expect(participantReads()).toBe(0);
  });

});
