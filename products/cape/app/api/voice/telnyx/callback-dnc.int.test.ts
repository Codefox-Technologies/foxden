import { after } from "next/server";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, onTestFinished } from "vitest";

/**
 * Plan 03 P2, reproduce-first: Call back, the outbound wrap-up, and "Do not call" — against the stateful fake of the
 * Telnyx API (`lib/test/telnyx-world.ts`), every callback signed as Telnyx signs.
 *
 *  - **Call back** claims the worklist item and dials its caller in one decision (purpose `reply`, evidence
 *    `inbound-contact`); two agents never call back the same item; a withheld number has nothing to call.
 *  - **The outbound wrap-up** is direction-aware; "Mark the voicemail done" finishes the item the call returned.
 *  - **Do not call** at wrap-up is a suppression entry in that decision: the next dial is refused at the decision, and
 *    a dial already committed is refused at the fence. Admins list, add and remove entries; removal keeps provenance.
 *  - **An unanswered call has no wrap-up**: it never holds its agent "in wrap-up" (a queued offline, the Team screen),
 *    and on "my day" it is no call taken and no talk. An answered one's talk runs from the answer.
 *  - **Hang up before her own line joined** calls the dial off: never placed, her join token spent (`dial-cancel`).
 */
const saved = vi.hoisted(() => {
  const keep = { CAPE_VOICE_DRIVER: process.env.CAPE_VOICE_DRIVER, TELNYX_ACCOUNT_SID: process.env.TELNYX_ACCOUNT_SID,
    CAPE_FENNEC_SECRET: process.env.CAPE_FENNEC_SECRET, FENNEC_ORIGIN: process.env.FENNEC_ORIGIN };
  process.env.CAPE_VOICE_DRIVER = "telnyx";
  process.env.TELNYX_ACCOUNT_SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"; // = TX.account
  // Review F4 C1: paired with a fake Fennec (`fakeFennecPort`); only a client whose link is on asks it.
  process.env.CAPE_FENNEC_SECRET = "cape-fennec-pair-secret-0123456789abcdef";
  process.env.FENNEC_ORIGIN = `http://127.0.0.1:${20_000 + (process.pid % 20_000)}`;
  return keep;
});
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));
const engineRef = vi.hoisted(() => ({ engine: null as unknown }));
vi.mock("@/lib/voice/inbound", async () => {
  const worklist = await import("@/lib/engine/worklist");
  const agentEngine = await import("@/lib/engine/agent");
  type Lease = Parameters<typeof worklist.callBack>[0];
  return { planInboundCall: vi.fn(), planAgentJoin: vi.fn(), planMenuChoice: vi.fn(), reportInboundDelivery: vi.fn(),
    callBackCall: (args: Parameters<typeof worklist.callBack>[1]) => worklist.callBack(engineRef.engine as Lease, args),
    wrapUpCall: (args: Parameters<typeof agentEngine.wrapUp>[1]) => agentEngine.wrapUp(engineRef.engine as Lease, args) };
});
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));

const { env } = await import("@/lib/config/env");
const { db, sql } = await import("@/lib/db/client");
const { users } = await import("@/lib/db/schema/auth");
const { callEvents, interactions, joinTokens, resources } = await import("@/lib/db/schema/engine");
const { calendarDays, calendars } = await import("@/lib/db/schema/calendar");
const { commands } = await import("@/lib/db/schema/executor");
const { callerNumbers, worklistItems } = await import("@/lib/db/schema/never-stranded");
const { accessLog } = await import("@/lib/db/schema/admin");
const { callAdmissions, outboundAttempts, suppressionEntries } = await import("@/lib/db/schema/outbound");
const { clients, numbers, tenants } = await import("@/lib/db/schema/scope");
const { resetWebhookConnection } = await import("@/lib/inbox/persist");
const { resetDb } = await import("@/lib/test/db");
const { knownCustomers } = await import("@/lib/test/outbound");
const { startTelnyxWorld } = await import("@/lib/test/telnyx-world");
const { telnyxRequest } = await import("@/lib/test/telnyx");
const { agentLegInstruction, conferenceEvent, TX, TX_AGENT } = await import("@/lib/test/telnyx-fixtures");
const { acquireEngineLease } = await import("@/lib/engine/lease");
const { acquireExecutorLease, ExecutorGate } = await import("@/lib/executor/lease");
const { testIdentity } = await import("@/lib/test/worker");
const { agentJoinService, decisionService, deviceTokenService, menuService } = await import("@/lib/worker/service");
const { planAgentJoin, planInboundCall, planMenuChoice } = await import("@/lib/voice/inbound");
const { configureVoicemail } = await import("@/lib/engine/voicemail");
const { claimSession, hangUp, wrapUp } = await import("@/lib/engine/agent");
const { applyPendingOffline, forceOffline } = await import("@/lib/engine/agent-status");
const { correlateInbox } = await import("@/lib/engine/observe");
const { configureOutbound, dialDecision } = await import("@/lib/engine/outbound");
const { callBack } = await import("@/lib/engine/worklist");
const { agentToday } = await import("@/lib/agent/today");
const { projectReports, rebuildReports } = await import("@/lib/reports/project");
const { listAgents } = await import("@/lib/lead/agents");
const { createSession } = await import("@/lib/auth/session");
const { dispatchOriginations } = await import("@/lib/executor/cleanup");
const { normalizePendingCallStatus } = await import("@/lib/driver/intake/call-status");
const { normalizePendingConference } = await import("@/lib/driver/intake/conference");
const { telnyxApi } = await import("@/lib/driver/telnyx/api");
const { telnyxDeviceCredentials } = await import("@/lib/driver/telnyx/device");
const { telnyxMutations } = await import("@/lib/driver/telnyx/executor");
const { telnyxCallStatusReader, telnyxConferenceReader } = await import("@/lib/driver/telnyx/fields");
const agentJoin = await import("./agent-join/route");
const conferenceStatus = await import("./conference-status/route");
const callStatusRoute = await import("./call-status/route");
const recordingStatusRoute = await import("./recording-status/route");
const callBackRoute = await import("@/app/api/worklist/[id]/call-back/route");
const wrapupRoute = await import("@/app/api/agent/wrapup/route");
const suppressionRoute = await import("@/app/api/admin/suppression/route");
type Callback = import("@/lib/test/telnyx-world").Callback;
type TelnyxWorld = import("@/lib/test/telnyx-world").TelnyxWorld;

const e = env();
const base = e.BASE_URL.replace(/\/$/, "");
const KEY = "cape-integration-test-telnyx-key";
/** The voicemail's caller: an SA mobile, as presented. */
const CALLER = "+27821234567";
let world: TelnyxWorld;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: Awaited<ReturnType<typeof acquireExecutorLease>>; gate: InstanceType<typeof ExecutorGate> };
let credentials: ReturnType<typeof telnyxDeviceCredentials>;
const AGENT_JOIN_URL = `${e.BASE_URL}/api/voice/telnyx/agent-join`;

beforeAll(async () => { world = await startTelnyxWorld(); });
afterAll(async () => {
  await world.close();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); world.reset();
  auth.token = undefined;
  const engine = await acquireEngineLease(testIdentity());
  const executor = await acquireExecutorLease(testIdentity(), engine, async () => false);
  const gate = new ExecutorGate(executor);
  worker = { engine, executor, gate };
  engineRef.engine = engine;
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
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(x => x.payload);
const originates = () => world.effects.filter(x => x.kind === "originate");
const attempts = async () => db.select().from(outboundAttempts).orderBy(outboundAttempts.createdAt);
const item = async (id: string) => (await db.select().from(worklistItems).where(eq(worklistItems.id, id)))[0];
const json = async (res: Response | Promise<Response>) => { const r = await res; return [r.status, await r.json()] as const; };
const post = (path: string, body: unknown) => new Request(`${base}${path}`, { method: "POST", headers: { origin: base, "content-type": "application/json" },
  body: JSON.stringify(body) });

async function deliver(callbacks: Callback[] = world.drainCallbacks()) {
  for (const cb of callbacks) {
    const route = cb.route === "call-status" ? callStatusRoute : cb.route === "conference-status" ? conferenceStatus : recordingStatusRoute;
    const res = await route.POST(telnyxRequest(`/api/voice/telnyx/${cb.route}${cb.query ? `?${cb.query}` : ""}`, cb.fields));
    expect(res.status).toBe(204);
  }
  await normalizePendingConference(telnyxConferenceReader([TX.app, TX_AGENT.connection]));
  await normalizePendingCallStatus(telnyxCallStatusReader([TX.app, TX_AGENT.connection]));
  await correlateInbox(worker.engine);
}

async function agent(email = "ann@example.com", role: "member" | "admin" = "member") {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name: email.split("@")[0], role });
  return { userId: id, ...await claimSession(worker.engine, id, null) };
}
type Agent = Awaited<ReturnType<typeof agent>>;
const signIn = async (who: { userId: string }) => { auth.token = (await createSession(db, who.userId, {})).token; };

let n = 0;
const rid = (prefix: string) => `${prefix}_${String(++n).padStart(4, "0")}${"x".repeat(12)}`;
/** A missed call already in the worklist (a voicemail needs its recording; Call back treats both alike): the caller's
 * interaction, their number as presented, the item. */
async function worklistItem(opts: { e164?: string | null; numberClass?: "presented" | "withheld" | "unrecognised" } = {}) {
  const interactionId = rid("int"), itemId = rid("wli");
  await db.insert(interactions).values({ id: interactionId, tenantId: "tnt_tx", clientId: "cli_tx", direction: "inbound", state: "closed",
    outcome: "timed-out", numberId: "num_tx", closedAt: new Date() });
  await db.insert(resources).values({ id: interactionId, kind: "interaction", conflictClass: "ordinary" });
  const numberClass = opts.numberClass ?? "presented";
  await db.insert(callerNumbers).values({ interactionId, tenantId: "tnt_tx", clientId: "cli_tx", startedAt: new Date(), numberClass,
    e164: numberClass === "presented" ? (opts.e164 ?? CALLER) : null });
  await db.insert(worklistItems).values({ id: itemId, tenantId: "tnt_tx", clientId: "cli_tx", interactionId, numberId: "num_tx",
    kind: "missed", reason: "timed-out" });
  return { itemId, interactionId };
}

const joined = (callSid: string, legId: string, mediaSessionId: string, seq: string, conference = TX.conference, connection = TX.app): Callback => ({ route: "conference-status",
  fields: conferenceEvent("participant-join", { CallSid: callSid, CallSidLegacy: callSid, ConnectionId: connection, FriendlyName: mediaSessionId,
    ParticipantLabel: legId, SequenceNumber: seq, ConferenceSid: conference }) });
const left = (callSid: string, legId: string, mediaSessionId: string, seq: string, conference = TX.conference, connection = TX.app): Callback => ({ route: "conference-status",
  fields: conferenceEvent("participant-leave", { CallSid: callSid, CallSidLegacy: callSid, ConnectionId: connection, FriendlyName: mediaSessionId,
    ParticipantLabel: legId, SequenceNumber: seq, ConferenceSid: conference }) });
/** The agent's browser leg joins the room she dialled from (each agent's room is its own conference here). */
async function agentJoins(who: Agent, joinToken: string, opts: { callSid?: string; conference?: string; report?: boolean } = {}) {
  const callSid = opts.callSid ?? TX_AGENT.call, conference = opts.conference ?? TX.conference;
  const token = await deviceTokenService(credentials)({ ...who });
  if (token.status !== "issued") throw new Error(token.reason);
  world.addCall(callSid, { connection: TX_AGENT.connection, to: "cape-agent-join", from: token.identity });
  const res = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(token.identity, joinToken, { CallSid: callSid, CallSidLegacy: callSid })));
  const doc = await res.text();
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)?.[1] ?? null;
  const mediaSessionId = /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(doc)?.[1] ?? null;
  if (legId && mediaSessionId && opts.report !== false) {
    world.setFriendly(mediaSessionId);
    world.join(callSid, legId);
    await deliver([joined(callSid, legId, mediaSessionId, "1", conference, TX_AGENT.connection)]);
  }
  return { legId, mediaSessionId, callSid, doc, conference };
}
async function dispatch() { await dispatchOriginations(worker.engine, worker.gate, mutations().originateIntoSession); }
let seq = 100;
function status(callSid: string, callStatus: string, to: string, over: Record<string, string> = {}): Callback {
  return { route: "call-status", fields: { AccountSid: TX.account, CallSid: callSid, CallSidLegacy: callSid, CallStatus: callStatus, ConnectionId: TX.app,
    From: TX.number, To: to, Direction: "outbound-api", SequenceNumber: String(seq++), Timestamp: new Date().toISOString().replace("T", " "), ...over } };
}
const answeredAt = () => new Date(Date.now() - 500).toISOString();
/** Ann calls back the item; her line joins; the customer is dialled; it rings and is answered. */
async function connectedCallBack(who: Agent, itemId: string, leg: { callSid?: string; conference?: string } = {}) {
  const dial = await callBack(worker.engine, { ...who, itemId });
  if (dial.status !== "dialling") throw new Error(`${dial.reason}:${dial.detail ?? ""}`);
  const room = await agentJoins(who, dial.joinToken, leg);
  await dispatch();
  const customerSid = originates().at(-1)!.callSid!;
  await deliver([status(customerSid, "ringing", CALLER), status(customerSid, "in-progress", CALLER, { AnsweredTime: answeredAt() })]);
  return { dial, room, customerSid };
}

describe("Call back", () => {
  it("claims the item and dials its caller in one decision — purpose reply, evidence inbound-contact, from the line they called", async () => {
    const a = await agent();
    const { itemId, interactionId } = await worklistItem();
    const dial = await callBack(worker.engine, { ...a, itemId });
    expect(dial).toMatchObject({ status: "dialling", interactionId: expect.stringMatching(/^int_/), to: "+27 82 123 4567", line: { label: "Telnyx line", e164: TX.number } });
    if (dial.status !== "dialling") throw new Error("refused");
    expect(await item(itemId)).toMatchObject({ state: "claimed", claimedBy: a.userId, calledBackInteractionId: dial.interactionId });
    const [att] = await attempts();
    expect(att).toMatchObject({ interactionId: dial.interactionId, toE164: CALLER, purpose: "reply", source: "worklist", sourceRef: itemId, fromNumberId: "num_tx" });
    const [row] = await db.select().from(callAdmissions);
    expect(row).toMatchObject({ phase: "decision", verdict: "admitted", purpose: "reply", evidence: expect.objectContaining({ basis: { kind: "inbound-contact", interactionId } }) });
    expect(await events("worklist.called_back")).toEqual([expect.objectContaining({ itemId, userId: a.userId, outboundInteractionId: dial.interactionId })]);
    expect(await events("worklist.claimed")).toEqual([expect.objectContaining({ itemId, by: "call-back" })]);
    // Her join and the fence record the same basis.
    await agentJoins(a, dial.joinToken);
    await dispatch();
    expect(originates()).toHaveLength(1);
    const all = await db.select().from(callAdmissions).orderBy(callAdmissions.evaluatedAt);
    expect(all.map(r => [r.phase, r.verdict, (r.evidence as { basis?: unknown }).basis])).toEqual([
      ["decision", "admitted", { kind: "inbound-contact", interactionId }], ["decision", "admitted", { kind: "inbound-contact", interactionId }],
      ["fence", "admitted", { kind: "inbound-contact", interactionId }]]);
  });

  it("REVIEW-2 m8: a worklist Call back with no rate for the destination is refused rate_unavailable and the look-up starts in the background", async () => {
    const a = await agent();
    const { itemId } = await worklistItem();
    const billing = await import("@/lib/outbound/rate-warm");
    // A driver with no ceiling on its unrated bound (Twilio's case, test seam) and no termination rate for the destination.
    onTestFinished(await (await import("@/lib/test/db")).withoutTerminationRates());
    const asked: string[] = [];
    billing.configureTerminationLookup(async country => { asked.push(country); return null; }, { assumeUnbounded: true });
    onTestFinished(() => billing.configureTerminationLookup(null));
    expect(await callBack(worker.engine, { ...a, itemId })).toEqual({ status: "refused", reason: "bounds", detail: "rate_unavailable" });
    await billing.settleRateWarmups();
    expect(asked).toEqual(["ZA"]);
  });

  it("two agents calling back the same item at once: exactly one dials; the other is told who has it, and nothing of hers is written", async () => {
    const a = await agent(), b = await agent("bea@example.com");
    const { itemId } = await worklistItem();
    const results = await Promise.all([callBack(worker.engine, { ...a, itemId }), callBack(worker.engine, { ...b, itemId })]);
    const won = results.filter(r => r.status === "dialling");
    expect(won).toHaveLength(1);
    const lost = results.find(r => r.status === "refused");
    expect(lost).toMatchObject({ status: "refused", reason: "already_claimed", detail: expect.stringMatching(/^(ann|bea)$/) });
    expect(await attempts()).toHaveLength(1);
    expect(await db.select().from(interactions).where(eq(interactions.direction, "outbound"))).toHaveLength(1);
  });

  it("the agent who holds the claim may call back again (Try again); a finished item cannot be called back", async () => {
    const a = await agent();
    const { itemId } = await worklistItem();
    const first = await callBack(worker.engine, { ...a, itemId });
    if (first.status !== "dialling") throw new Error("refused");
    expect(await hangUp(worker.engine, { ...a, interactionId: first.interactionId })).toEqual({ status: "ended" });
    const again = await callBack(worker.engine, { ...a, itemId });
    expect(again).toMatchObject({ status: "dialling" });
    if (again.status !== "dialling") throw new Error("refused");
    expect((await item(itemId)).calledBackInteractionId).toBe(again.interactionId);
    await hangUp(worker.engine, { ...a, interactionId: again.interactionId });
    await sql`UPDATE worklist_items SET state = 'done', done_by = ${a.userId}, done_at = clock_timestamp() WHERE id = ${itemId}`;
    expect(await callBack(worker.engine, { ...a, itemId })).toEqual({ status: "refused", reason: "item_done" });
  });

  it.each([["withheld"], ["unrecognised"]] as const)("a %s number has nothing to call: refused, nothing written, the item left as it was", async numberClass => {
    const a = await agent();
    const { itemId } = await worklistItem({ numberClass });
    expect(await callBack(worker.engine, { ...a, itemId })).toEqual({ status: "refused", reason: "withheld", detail: numberClass });
    expect(await item(itemId)).toMatchObject({ state: "open", claimedBy: null, calledBackInteractionId: null });
    expect(await attempts()).toEqual([]);
    expect(await db.select().from(callAdmissions)).toEqual([]);
  });

  it("a refused dial claims nothing (its refused evaluation is still written)", async () => {
    const a = await agent();
    const { itemId } = await worklistItem({ e164: "+33612345678" });
    expect(await callBack(worker.engine, { ...a, itemId })).toEqual({ status: "refused", reason: "admission_refused", detail: "country_not_allowed" });
    expect(await item(itemId)).toMatchObject({ state: "open", claimedBy: null });
    expect(await db.select().from(callAdmissions)).toEqual([expect.objectContaining({ verdict: "refused", purpose: "reply" })]);
  });

  it("through the route: signed in, same origin; 200 with the join token and the line; 409 with the reason; 404 for no such item", async () => {
    const a = await agent(), b = await agent("bea@example.com");
    const { itemId } = await worklistItem();
    const { itemId: hidden } = await worklistItem({ numberClass: "withheld" });
    const body = { agentSessionId: a.agentSessionId, generation: a.generation };
    const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
    expect((await callBackRoute.POST(post(`/api/worklist/${itemId}/call-back`, body), ctx(itemId))).status).toBe(401);
    await signIn(a);
    const [ok, dial] = await json(callBackRoute.POST(post(`/api/worklist/${itemId}/call-back`, body), ctx(itemId)));
    expect([ok, dial]).toEqual([200, { status: "dialling", interactionId: expect.any(String), joinToken: expect.any(String), expiresAt: expect.any(String),
      to: "+27 82 123 4567", line: { label: "Telnyx line", number: "+1 412 555 0123" } }]);
    await signIn(b);
    const bBody = { agentSessionId: b.agentSessionId, generation: b.generation };
    expect(await json(callBackRoute.POST(post(`/api/worklist/${itemId}/call-back`, bBody), ctx(itemId)))).toEqual([409, { code: "already_claimed", claimedBy: { name: "ann" } }]);
    expect(await json(callBackRoute.POST(post(`/api/worklist/${hidden}/call-back`, bBody), ctx(hidden)))).toEqual([409, { code: "withheld", detail: "withheld" }]);
    const missing = "wli_" + "z".repeat(16);
    expect(await json(callBackRoute.POST(post(`/api/worklist/${missing}/call-back`, bBody), ctx(missing)))).toEqual([404, { code: "not_found" }]);
  });
});

describe("the outbound wrap-up", () => {
  it("takes the outbound set only, and Mark the voicemail done finishes the item the call returned — linked, by the claimer", async () => {
    const a = await agent();
    const { itemId, interactionId } = await worklistItem();
    const { dial } = await connectedCallBack(a, itemId);
    const ref = { ...a, interactionId: dial.interactionId };
    expect(await wrapUp(worker.engine, { ...ref, outcome: "resolved", note: null })).toEqual({ status: "refused", reason: "wrong_outcome_set", set: "outbound" });
    expect(await wrapUp(worker.engine, { ...ref, outcome: "interested", note: "Wants a quote", markDone: true }))
      .toEqual({ status: "recorded", markedDone: itemId, suppressionId: null });
    expect(await item(itemId)).toMatchObject({ state: "done", doneBy: a.userId, doneNote: "Wants a quote", calledBackInteractionId: dial.interactionId });
    expect(await events("worklist.done")).toEqual([expect.objectContaining({ itemId, via: "wrap-up", outboundInteractionId: dial.interactionId, outcome: "interested" })]);
    const [done] = await db.select().from(callEvents).where(eq(callEvents.type, "worklist.done"));
    expect(done.interactionId).toBe(interactionId);
    expect(await events("wrapup.recorded")).toEqual([expect.objectContaining({ outcome: "interested", outcomeSet: "outbound-p2", group: "connected", markDone: true })]);
    // A later wrap-up is a correction, appended; the item stays done.
    expect(await wrapUp(worker.engine, { ...ref, outcome: "left_voicemail", note: null })).toMatchObject({ status: "recorded", markedDone: null });
  });

  it("without Mark the voicemail done the item stays the agent's, claimed and linked", async () => {
    const a = await agent();
    const { itemId } = await worklistItem();
    const { dial } = await connectedCallBack(a, itemId);
    expect(await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "left_voicemail", note: null, markDone: false }))
      .toMatchObject({ status: "recorded", markedDone: null });
    expect(await item(itemId)).toMatchObject({ state: "claimed", claimedBy: a.userId, calledBackInteractionId: dial.interactionId });
    expect(await events("wrapup.recorded")).toEqual([expect.objectContaining({ outcome: "left_voicemail", group: "no-contact", markDone: false })]);
  });

  it("the route takes either set's values and says which set a call wants", async () => {
    const a = await agent();
    const { itemId } = await worklistItem();
    const { dial } = await connectedCallBack(a, itemId);
    await signIn(a);
    const body = { agentSessionId: a.agentSessionId, generation: a.generation, interactionId: dial.interactionId };
    expect(await json(wrapupRoute.POST(post("/api/agent/wrapup", { ...body, outcome: "follow_up" })))).toEqual([409, { code: "wrong_outcome_set", set: "outbound" }]);
    expect(await json(wrapupRoute.POST(post("/api/agent/wrapup", { ...body, outcome: "call_back_later", markDone: true })))).toEqual([200, { ok: true, markedDone: true }]);
    // Plan 03 P7: outcome sets are data, so any code-shaped value reaches the engine, which refuses it against the call's own set;
    // a value that isn't an outcome code at all is still the route's 400.
    expect(await json(wrapupRoute.POST(post("/api/agent/wrapup", { ...body, outcome: "nonsense" })))).toEqual([409, { code: "wrong_outcome_set", set: "outbound" }]);
    expect(await json(wrapupRoute.POST(post("/api/agent/wrapup", { ...body, outcome: "Not a code!" })))).toEqual([400, { code: "invalid_request" }]);
    // 8b-2 review I1: the set the agent was shown travels with the outcome, and a set that isn't the call's own is refused.
    expect(await json(wrapupRoute.POST(post("/api/agent/wrapup", { ...body, outcome: "interested", outcomeSetId: "ocs_builtinInbound01", outcomeSetVersion: 1 }))))
      .toEqual([409, { code: "wrong_outcome_set", set: "outbound" }]);
    expect(await json(wrapupRoute.POST(post("/api/agent/wrapup", { ...body, outcome: "interested", outcomeSetId: "ocs_builtinOutbound1", outcomeSetVersion: 1 }))))
      .toEqual([200, { ok: true, markedDone: false }]);
  });
});

describe("Do not call", () => {
  it("at wrap-up: an objection entry in the wrap-up's own decision, and the very next dial to that number is refused at the decision", async () => {
    const a = await agent();
    const { itemId } = await worklistItem();
    const { dial, customerSid } = await connectedCallBack(a, itemId);
    const recorded = await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "do_not_call", note: null, markDone: true });
    expect(recorded).toMatchObject({ status: "recorded", suppressionId: expect.stringMatching(/^sup_/), markedDone: itemId });
    const [entry] = await db.select().from(suppressionEntries);
    expect(entry).toMatchObject({ e164: CALLER, scope: "client", scopeId: "cli_tx", source: "objection", addedBy: a.userId, interactionId: dial.interactionId,
      removedAt: null });
    expect(await events("suppression.added")).toEqual([expect.objectContaining({ suppressionId: entry.id, source: "objection" })]);
    // The call is over; she dials the same number from the pad.
    await deliver([status(customerSid, "completed", CALLER, { AnsweredTime: answeredAt(), SipHangupCause: "200" })]);
    expect(await dialDecision(worker.engine, { ...a, to: "082 123 4567", purpose: "service", source: "dialpad" }))
      .toEqual({ status: "refused", reason: "admission_refused", detail: "suppressed" });
    // A second "Do not call" for the same number adds nothing.
    expect(await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "do_not_call", note: null })).toMatchObject({ suppressionId: null });
    expect(await db.select().from(suppressionEntries)).toHaveLength(1);
  });

  it("Settings → Do not call: managers only; add, list and remove — written to the access log; removal keeps provenance; the number is callable again", async () => {
    const admin = await agent("ada@example.com", "admin"), a = await agent();
    const get = (removed = false) => suppressionRoute.GET(new Request(`${base}/api/admin/suppression${removed ? "?removed=1" : ""}`));
    await signIn(a);
    expect((await get()).status).toBe(403);
    expect((await suppressionRoute.POST(post("/api/admin/suppression", { action: "add", number: "082 123 4567" }))).status).toBe(403);
    await signIn(admin);
    expect(await json(suppressionRoute.POST(post("/api/admin/suppression", { action: "add", number: "hello" })))).toMatchObject([400, { code: "invalid_request" }]);
    const [created, added] = await json(suppressionRoute.POST(post("/api/admin/suppression", { action: "add", number: "082 123 4567", reason: "Complained on Hello Peter" })));
    expect(created).toBe(201);
    expect(added.entry).toMatchObject({ id: expect.stringMatching(/^sup_/), e164: CALLER, number: "+27 82 123 4567", scope: "tenant", source: "tenant-block",
      reason: "Complained on Hello Peter", addedBy: "ada", removedAt: null });
    expect(await json(suppressionRoute.POST(post("/api/admin/suppression", { action: "add", number: "+27 82 123 4567" })))).toEqual([409, { code: "already_listed", id: added.entry.id }]);
    expect((await json(get()))[1].entries.map((x: { id: string }) => x.id)).toEqual([added.entry.id]);
    expect(await dialDecision(worker.engine, { ...a, to: "0821234567", purpose: "service", source: "dialpad" })).toMatchObject({ detail: "suppressed" });
    const [ok, removed] = await json(suppressionRoute.POST(post("/api/admin/suppression", { action: "remove", id: added.entry.id, reason: "Asked to be called" })));
    expect(ok).toBe(200);
    expect(removed.entry).toMatchObject({ id: added.entry.id, e164: CALLER, source: "tenant-block", reason: "Complained on Hello Peter", addedBy: "ada",
      removedAt: expect.any(String), removedBy: "ada" });
    expect(await json(suppressionRoute.POST(post("/api/admin/suppression", { action: "remove", id: added.entry.id })))).toEqual([404, { code: "not_found" }]);
    expect((await json(get()))[1].entries).toEqual([]);
    expect((await json(get(true)))[1].entries).toEqual([expect.objectContaining({ id: added.entry.id, removedBy: "ada" })]);
    expect((await db.select().from(accessLog)).map(r => [r.action, r.subject, r.detail]))
      .toEqual([["admin.suppression.add", `suppression:${added.entry.id}`, { e164: CALLER, reason: "Complained on Hello Peter" }],
        ["admin.suppression.remove", `suppression:${added.entry.id}`, { e164: CALLER, reason: "Asked to be called" }]]);
    // Provenance is a database fact: never deleted, never rewritten, removed once.
    await expect(sql`DELETE FROM suppression_entries`).rejects.toThrow(/never deleted/);
    await expect(sql`UPDATE suppression_entries SET e164 = '+27831234567'`).rejects.toThrow(/provenance/);
    await expect(sql`UPDATE suppression_entries SET removed_at = clock_timestamp(), removed_by = ${a.userId}`).rejects.toThrow(/removed once/);
    expect(await dialDecision(worker.engine, { ...a, to: "0821234567", purpose: "service", source: "dialpad" })).toMatchObject({ status: "dialling" });
  });
});

describe("a call nobody answered has no wrap-up", () => {
  async function busyCallBack(who: Agent) {
    const { itemId } = await worklistItem();
    const dial = await callBack(worker.engine, { ...who, itemId });
    if (dial.status !== "dialling") throw new Error("refused");
    await agentJoins(who, dial.joinToken);
    await dispatch();
    const customerSid = originates().at(-1)!.callSid!;
    return { dial, itemId, customerSid };
  }

  it("a forced offline queued while it rang applies as soon as it ends busy — not after the 5-minute wrap-up grace", async () => {
    const a = await agent(), lead = await agent("lee@example.com", "admin");
    const { customerSid, itemId } = await busyCallBack(a);
    await deliver([status(customerSid, "ringing", CALLER)]);
    expect(await forceOffline(worker.engine, { userId: a.userId, byUserId: lead.userId, reason: "Shift over", ip: null, userAgent: null }))
      .toMatchObject({ status: "pending" });
    await deliver([status(customerSid, "busy", CALLER, { SipHangupCause: "486" })]);
    expect((await attempts())[0]).toMatchObject({ result: "busy" });
    expect((await applyPendingOffline(worker.engine)).ended).toEqual([a.agentSessionId]);
    // The item is still hers to try again (or release).
    expect(await item(itemId)).toMatchObject({ state: "claimed", claimedBy: a.userId });
  });

  it("the Team screen shows her available, not in wrap-up", async () => {
    const a = await agent();
    const { customerSid } = await busyCallBack(a);
    await deliver([status(customerSid, "busy", CALLER, { SipHangupCause: "486" })]);
    await sql`UPDATE agent_sessions SET last_heartbeat_at = clock_timestamp() WHERE id = ${a.agentSessionId}`;
    expect((await listAgents()).find(x => x.userId === a.userId)?.state).toBe("available");
  });

  it("my day: a dial nobody answered is on the tape but no call taken and no talk; an answered one's talk runs from the answer", async () => {
    const a = await agent();
    const { customerSid } = await busyCallBack(a);
    await deliver([status(customerSid, "busy", CALLER, { SipHangupCause: "486" })]);
    // Stage 4c: my day is read from the Reports projector (rebuilt below after the test moves times by hand).
    await projectReports();
    let day = await agentToday(a.userId);
    expect(day.calls).toEqual([expect.objectContaining({ direction: "outbound", connected: false, talkMs: 0, joinedAt: null })]);
    expect(day.totals).toMatchObject({ calls: 0, talkMs: 0, talkUnknown: 0, notConnected: 1 });
    // A second call back, answered 10 s into her time in the room; she leaves 60 s after the answer.
    const { dial, room, customerSid: second } = await connectedCallBack(a, (await worklistItem()).itemId,
      { callSid: "v3:AgentLegAnnSecondCallAgentLegAnn_0123456789abcdefghij", conference: "8fd8ee3c-3dc3-4573-a8f1-6e44e17ef1af" });
    await deliver([left(room.callSid, room.legId!, room.mediaSessionId!, "9", room.conference, TX_AGENT.connection)]);
    const t0 = Date.now() - 120_000;
    await sql`UPDATE observations SET applied_at = ${new Date(t0).toISOString()} WHERE leg_id = ${room.legId} AND type = 'member.joined'`;
    await sql`UPDATE observations SET applied_at = ${new Date(t0 + 70_000).toISOString()} WHERE leg_id = ${room.legId} AND type IN ('member.left', 'leg.ended')`;
    await sql`UPDATE outbound_attempts SET answered_at = ${new Date(t0 + 10_000).toISOString()} WHERE interaction_id = ${dial.interactionId}`;
    await rebuildReports();
    await projectReports();
    day = await agentToday(a.userId);
    // The lead's figures agree: one call (the answered one), its talk from the answer; the dial nobody answered is not a call.
    const [b] = await sql<{ calls: number; talk: number }[]>`SELECT sum(calls)::int AS calls, sum(talk_ms)::float8 AS talk FROM report_agent_buckets`;
    expect(b).toEqual({ calls: 1, talk: 60_000 });
    expect(day.calls.find(c => c.interactionId === dial.interactionId)).toMatchObject({ connected: true, talkMs: 60_000, joinedAt: new Date(t0 + 10_000).toISOString() });
    expect(day.totals).toMatchObject({ calls: 1, talkMs: 60_000, notConnected: 1 });
    expect(second).toBeTruthy();
  });
});

describe("Hang up before her line joined (dial-cancel)", () => {
  it("calls the dial off: never placed, not counted, the join token spent — a join arriving after joins nobody and dials nobody", async () => {
    const a = await agent();
    const dial = await dialDecision(worker.engine, { ...a, to: "082 123 4567", purpose: "service", source: "dialpad" });
    if (dial.status !== "dialling") throw new Error("refused");
    expect(await hangUp(worker.engine, { ...a, interactionId: dial.interactionId })).toEqual({ status: "ended" });
    expect((await attempts())[0]).toMatchObject({ placement: "never-executed", result: "not-placed", resultDetail: "agent-hung-up" });
    expect((await db.select().from(joinTokens))[0].usedAt).not.toBeNull();
    expect((await db.select().from(interactions))[0]).toMatchObject({ state: "closed", outcome: "not-dialled" });
    expect(await events("call.ended_by_agent")).toEqual([expect.objectContaining({ beforeJoin: true })]);
    const late = await agentJoins(a, dial.joinToken);
    expect(late.legId).toBeNull();
    await dispatch();
    expect(originates()).toEqual([]);
    expect(await db.select().from(commands)).toEqual([]);
  });
});

const { putLink } = await import("@/lib/fennec/settings");
const { fakeFennecPort, startFakeFennec } = await import("@/lib/test/fake-fennec");

describe("review F4 C1: Fennec's do-not-call on a worklist Call back (D24 for every dial)", () => {
  it("Call back asks Fennec about the caller first: a contact it marks do-not-call is refused and nothing is claimed", async () => {
    const fennec = await startFakeFennec(fakeFennecPort(), process.env.CAPE_FENNEC_SECRET!);
    onTestFinished(() => fennec.close());
    const a = await agent();
    const { itemId } = await worklistItem();
    await db.transaction(tx => putLink(tx, { tenantId: "tnt_tx", clientId: "cli_tx", enabled: true, orgId: "org_codefox_ai", userId: a.userId }));
    fennec.people.set(CALLER, [{ contactId: "ct_x", name: "X", doNotCall: true }]);
    await signIn(a);
    const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
    expect(await json(callBackRoute.POST(post(`/api/worklist/${itemId}/call-back`, { agentSessionId: a.agentSessionId, generation: a.generation }), ctx(itemId))))
      .toEqual([409, { code: "admission_refused", detail: "suppressed" }]);
    expect(fennec.asked).toEqual([CALLER]);
    expect(await sql`SELECT state, claimed_by FROM worklist_items WHERE id = ${itemId}`).toEqual([{ state: "open", claimed_by: null }]);
  });
});
