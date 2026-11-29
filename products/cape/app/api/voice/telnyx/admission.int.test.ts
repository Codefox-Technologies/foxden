import { after } from "next/server";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { accessLog } from "@/lib/db/schema/admin";
import { callEvents, interactions } from "@/lib/db/schema/engine";
import { recordings } from "@/lib/db/schema/recordings";
import { worklistItems } from "@/lib/db/schema/never-stranded";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { commands, commandSubmissions } from "@/lib/db/schema/executor";
import { admissionOverrides, callAdmissions, consentRecords, outboundAttempts, registryClearances } from "@/lib/db/schema/outbound";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { ownerSql, resetDb } from "@/lib/test/db";
import { startTelnyxWorld, type Callback, type TelnyxWorld } from "@/lib/test/telnyx-world";
import { telnyxRequest } from "@/lib/test/telnyx";
import { agentLegInstruction, conferenceEvent, TX, TX_AGENT } from "@/lib/test/telnyx-fixtures";
import { acquireEngineLease } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate, type ExecutorLease } from "@/lib/executor/lease";
import { testIdentity } from "@/lib/test/worker";
import { agentJoinService, decisionService, deviceTokenService } from "@/lib/worker/service";
import { planAgentJoin, planInboundCall } from "@/lib/voice/inbound";
import { configureVoicemail, recordCallerNumber } from "@/lib/engine/voicemail";
import { claimSession } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { applyPendingRecordingStatuses, ensureProfileB } from "@/lib/engine/recording";
import { configureOutbound, dialBasis, dialDecision, testOnlySalesClock, type DialArgs } from "@/lib/engine/outbound";
import { callDetail } from "@/lib/calls/query";
import { dispatchOriginations, dispatchRecordingStarts } from "@/lib/executor/cleanup";
import { normalizePendingCallStatus } from "@/lib/driver/intake/call-status";
import { normalizePendingConference } from "@/lib/driver/intake/conference";
import { telnyxApi } from "@/lib/driver/telnyx/api";
import { telnyxDeviceCredentials } from "@/lib/driver/telnyx/device";
import { telnyxMutations } from "@/lib/driver/telnyx/executor";
import { telnyxCallStatusReader, telnyxConferenceReader } from "@/lib/driver/telnyx/fields";
import { callingPut, ownSalesSetting, readCallingSettings, setOwnSales, updateCalling } from "@/lib/admin/calling";
import { consentOnCall, recordConsentOnCall } from "@/lib/outbound/consent";
import type { Purpose } from "@/lib/outbound/admission";
import * as agentJoin from "./agent-join/route";
import * as conferenceStatus from "./conference-status/route";
import * as callStatusRoute from "./call-status/route";
import * as recordingStatusRoute from "./recording-status/route";

/**
 * Plan 03 P3, reproduce-first: the lawful-call admission's full rules, end to end on the fake Telnyx world — every
 * evaluation an append-only row at the dial, the agent's join and the fence; every refusal names its rule and sends
 * nothing; and the races the fence exists for (the window closes, do not call is added, D9's setting is revoked,
 * consent is withdrawn) between the decision and the dispatch.
 *
 * The SA sales window is read at a chosen instant (`testOnlySalesClock`) so a test can stand at Wednesday 10:00 or
 * 19:54 whatever the box's clock says; every other rule keeps the database clock.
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
const TYPED = "082 123 4567", CALLEE = "+27821234567";
/** Wednesday in SAST: 10:00 (open), 19:54:30 (open, 5½ min to close), 19:55 (the last 5 minutes); Sunday 10:00. */
const WED_10 = new Date("2026-10-14T08:00:00Z"), WED_1954 = new Date("2026-10-14T17:54:30Z"), WED_1955 = new Date("2026-10-14T17:55:00Z");
const SUN_10 = new Date("2026-10-11T08:00:00Z"), HERITAGE = new Date("2026-09-24T08:00:00Z");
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
  vi.mocked(after).mockImplementation(() => {});
  configureVoicemail(e.BASE_URL);
  configureOutbound({ on: true, selfDialE164: null });
  testOnlySalesClock(() => WED_10);
  await db.insert(tenants).values({ id: "tnt_tx", name: "Codefox" });
  await db.insert(clients).values({ id: "cli_tx", tenantId: "tnt_tx", name: "Codefox" });
  await db.insert(numbers).values({ id: "num_tx", e164: TX.number, tenantId: "tnt_tx", clientId: "cli_tx", label: "Telnyx line", driver: "telnyx" });
  await db.insert(calendars).values({ id: "cal_tx", tenantId: "tnt_tx", name: "Codefox", timeZone: "Africa/Johannesburg",
    weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" });
  const [today] = await sql<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS d`;
  await db.insert(calendarDays).values({ id: "cdy_force", calendarId: "cal_tx", date: today.d, kind: "open", reason: "test" });
  // Review I1: reply and service need a relationship with the number. CALLEE rang the line five days ago.
  await pastCall({ direction: "inbound", e164: CALLEE, daysAgo: 5 });
});
afterEach(() => { configureOutbound({ on: false, selfDialE164: null }); testOnlySalesClock(null); world.release(); });

const api = () => telnyxApi({ apiKey: KEY, base: world.url });
const mutations = () => telnyxMutations(api(), TX.account, e.BASE_URL);
const originates = () => world.effects.filter(x => x.kind === "originate");
const attempt = async () => (await db.select().from(outboundAttempts))[0];
const rows = async () => db.select().from(callAdmissions).orderBy(callAdmissions.evaluatedAt, callAdmissions.id);
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(x => x.payload);

async function deliver(callbacks: Callback[] = world.drainCallbacks()) {
  for (const cb of callbacks) {
    const route = cb.route === "call-status" ? callStatusRoute : cb.route === "conference-status" ? conferenceStatus : recordingStatusRoute;
    const res = await route.POST(telnyxRequest(`/api/voice/telnyx/${cb.route}${cb.query ? `?${cb.query}` : ""}`, cb.fields));
    expect(res.status).toBe(204);
  }
  await normalizePendingConference(telnyxConferenceReader([TX.app, TX_AGENT.connection]));
  await normalizePendingCallStatus(telnyxCallStatusReader([TX.app, TX_AGENT.connection]));
  await correlateInbox(worker.engine);
  await applyPendingRecordingStatuses(worker.engine);
}

async function agent(email = "ann@example.com", lead = false) {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name: email.split("@")[0], teamLead: lead });
  return { userId: id, ...await claimSession(worker.engine, id, null) };
}
type Agent = Awaited<ReturnType<typeof agent>>;
const dialAs = (who: Agent, purpose: Purpose, to = TYPED, over: Partial<DialArgs> = {}) =>
  dialDecision(worker.engine, { ...who, to, purpose, source: "dialpad", ...over });
async function dials(who: Agent, purpose: Purpose = "service", to = TYPED) {
  const r = await dialAs(who, purpose, to);
  if (r.status !== "dialling") throw new Error(`${r.reason}:${r.detail ?? ""}`);
  return r;
}
type Dial = Extract<Awaited<ReturnType<typeof dialAs>>, { status: "dialling" }>;
const joinedCallback = (callSid: string, legId: string, mediaSessionId: string, seq: string, connection = TX.app): Callback => ({ route: "conference-status",
  fields: conferenceEvent("participant-join", { CallSid: callSid, CallSidLegacy: callSid, ConnectionId: connection, FriendlyName: mediaSessionId,
    ParticipantLabel: legId, SequenceNumber: seq }) });
async function agentJoins(who: Agent, dial: Dial) {
  const token = await deviceTokenService(credentials)({ ...who });
  if (token.status !== "issued") throw new Error(token.reason);
  world.addCall(TX_AGENT.call, { connection: TX_AGENT.connection, to: "cape-agent-join", from: token.identity });
  const res = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(token.identity, dial.joinToken,
    { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call })));
  expect(res.status).toBe(200);
  const doc = await res.text();
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)![1];
  const mediaSessionId = /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(doc)![1];
  world.setFriendly(mediaSessionId);
  world.join(TX_AGENT.call, legId);
  await deliver([joinedCallback(TX_AGENT.call, legId, mediaSessionId, "1", TX_AGENT.connection)]);
  return { legId, mediaSessionId };
}
async function dispatch() { await dispatchOriginations(worker.engine, worker.gate, mutations().originateIntoSession); }
let seq = 100;
const status = (callSid: string, callStatus: string, over: Record<string, string> = {}): Callback => ({ route: "call-status", fields: { AccountSid: TX.account,
  CallSid: callSid, CallSidLegacy: callSid, CallStatus: callStatus, ConnectionId: TX.app, From: TX.number, To: CALLEE, Direction: "outbound-api",
  SequenceNumber: String(seq++), Timestamp: new Date().toISOString().replace("T", " "), ...over } });

/** Settings → Calling, as an admin would set it (parsed and written as the route does). */
async function setCalling(raw: Parameters<typeof updateCalling>[2]) {
  const patch = callingPut.parse(raw);
  const [admin] = await db.select().from(users).where(eq(users.id, "usr_adminxxxxxxxxxxx"));
  if (!admin) await db.insert(users).values({ id: "usr_adminxxxxxxxxxxx", email: "admin@example.com", name: "Admin", role: "admin" });
  const r = await updateCalling({ userId: "usr_adminxxxxxxxxxxx", req: new Request("http://cape.test/api/admin/calling") }, "tnt_tx", patch);
  expect(r.status).toBe("ok");
}
const salesForAgents = () => setCalling({ purposes: { agent: ["reply", "service", "sales"], lead: ["reply", "service", "sales"] } });
const rid = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 10).padEnd(16, "x").slice(0, 16)}`;
/** A call that happened `daysAgo` days ago with `e164` as the other party, closed; optionally recorded. */
async function pastCall(o: { direction: "inbound" | "outbound"; e164: string; daysAgo: number; clientId?: string; numberId?: string; recorded?: boolean }) {
  const id = rid("int"), at = new Date(Date.now() - o.daysAgo * 86_400_000);
  await db.insert(interactions).values({ id, tenantId: "tnt_tx", clientId: o.clientId ?? "cli_tx", direction: o.direction, numberId: o.numberId ?? "num_tx",
    state: "closed", startedAt: at, closedAt: new Date(at.getTime() + 120_000) });
  await db.transaction(tx => recordCallerNumber(tx, id, o.e164));
  let recordingId: string | null = null;
  if (o.recorded) {
    await ensureProfileB();
    recordingId = rid("rec");
    await db.insert(recordings).values({ id: recordingId, interactionId: id, profileId: "telnyx-b-customer-leg", mode: "auto", policyVersion: "test",
      noticeRequirement: "none", retentionClass: "standard", state: "imported" });
  }
  return { interactionId: id, recordingId };
}
/** Evidence as the ledger now holds it (review C1): consent is said on an answered, recorded call; a customer is an admin's record. */
async function consent(outcome: "given" | "refused", kind: "consent" | "existing-customer" = "consent", e164 = CALLEE, daysAgo = 1) {
  const id = rid("cns");
  await db.insert(users).values({ id: "usr_recorderxxxxxxxx", email: "rec@example.com", name: "Recorder" }).onConflictDoNothing();
  if (kind === "existing-customer") {
    await db.insert(consentRecords).values({ id, tenantId: "tnt_tx", clientId: "cli_tx", e164, kind, outcome, source: "admin", reference: "ACC-1001",
      recordedBy: "usr_recorderxxxxxxxx" });
    return id;
  }
  const call = await pastCall({ direction: "outbound", e164, daysAgo, recorded: true });
  await db.insert(consentRecords).values({ id, tenantId: "tnt_tx", clientId: "cli_tx", e164, kind, outcome, source: "on-call", interactionId: call.interactionId,
    recordingId: call.recordingId, offsetMs: 42_000, recordedBy: "usr_recorderxxxxxxxx", recordedAt: new Date(Date.now() - daysAgo * 86_400_000 + 60_000) });
  return id;
}
async function ownSalesRow(state: "on" | "off", clientId: string | null = "cli_tx", expiresAt: Date | null = null) {
  await db.insert(users).values({ id: "usr_adminxxxxxxxxxxx", email: "admin@example.com", name: "Admin", role: "admin" }).onConflictDoNothing();
  const id = rid("aov");
  await db.insert(admissionOverrides).values({ id, tenantId: "tnt_tx", kind: "own-b2b-sales", state, reason: "test", setBy: "usr_adminxxxxxxxxxxx",
    clientId: state === "on" ? clientId : null, expiresAt });
  return id;
}
/** Ann's outbound call to CALLEE, answered and recording (the way a real one is). */
async function answeredRecordedCall() {
  await ensureProfileB();
  const { a, dial } = await committed("service");
  await dispatch();
  const customerSid = originates()[0].callSid!;
  const [customerLeg] = await sql<{ id: string }[]>`SELECT id FROM legs WHERE role = 'customer' AND interaction_id = ${dial.interactionId}`;
  await deliver([status(customerSid, "in-progress", { AnsweredTime: new Date(Date.now() - 500).toISOString() })]);
  world.join(customerSid, customerLeg.id);
  const [room] = await sql<{ id: string }[]>`SELECT id FROM media_sessions WHERE interaction_id = ${dial.interactionId}`;
  await deliver([joinedCallback(customerSid, customerLeg.id, room.id, "2")]);
  return { a, dial, customerSid, customerLeg: customerLeg.id, room: room.id };
}
async function startCapture() {
  await dispatchRecordingStarts(worker.engine, worker.gate, mutations().startRecording);
  await deliver();
  const [capturing] = await events("recording.capturing");
  expect(capturing).toBeTruthy();
  return capturing as { recordingId: string };
}
const REQ = () => new Request("http://cape.test/api/agent/consent");
/** Nothing was sent and nothing will be: no attempt, no command, no Telnyx request. */
async function nothingSent() {
  expect(await db.select().from(outboundAttempts)).toEqual([]);
  expect(await db.select().from(commands)).toEqual([]);
  expect(world.effects).toEqual([]);
}
/** Ann dialled `purpose`, her line joined, and the customer's origination is committed but not yet dispatched. */
async function committed(purpose: Purpose) {
  const a = await agent();
  const dial = await dials(a, purpose);
  await agentJoins(a, dial);
  expect((await commands_()).length).toBe(1);
  return { a, dial };
}
const commands_ = async () => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "participant.originate");
/** The fence refused: nothing sent, never-executed and not counted, the refusal recorded with its rule, the call over. */
async function fenceRefused(reason: string) {
  await dispatch();
  expect(originates()).toEqual([]);
  const [cmd] = await commands_();
  expect(cmd.state).toBe("failed");
  expect(await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, cmd.id))).toEqual([]);
  expect(await attempt()).toMatchObject({ placement: "never-executed", result: "not-placed", resultDetail: expect.stringContaining(reason) });
  const all = await rows();
  expect(all.map(r => [r.phase, r.verdict])).toEqual([["decision", "admitted"], ["decision", "admitted"], ["fence", "refused"]]);
  expect(all.at(-1)!.reasons[0]).toBe(reason);
  expect((await db.select().from(interactions).where(eq(interactions.id, (await attempt()).interactionId)))[0]).toMatchObject({ state: "closed", outcome: "not-dialled" });
}

describe("every refusal at the dial names its rule, writes its row and sends nothing", () => {
  it.each<[string, () => Promise<unknown>, Purpose, string, string]>([
    ["5 do not call", async () => sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source) VALUES ('sup_dnc000000000001', 'tnt_tx', 'tenant', 'tnt_tx', ${CALLEE}, 'tenant-block')`, "service", TYPED, "suppressed"],
    ["6 the line's hours (a dated closed day)", async () => sql`UPDATE calendar_days SET kind = 'closed', reason = 'stocktake' WHERE id = 'cdy_force'`, "service", TYPED, "outside_window"],
    ["6 sales to a non-SA number", async () => { await salesForAgents(); await setCalling({ countries: ["ZA", "GB"] }); await consent("given", "consent", "+447400123456"); }, "sales", "+44 7400 123456", "sales_not_home"],
    // 0100: the home country reads a national number and bounds sales: a UK home reads 020… as a UK number (here not an
    // allowed country), and refuses a sales call to South Africa.
    ["2 a national number, read in the home country", async () => setCalling({ homeCountry: "GB" }), "service", "020 7946 0018", "country_not_allowed"],
    ["2 the same digits with South Africa home", async () => undefined, "service", "020 7946 0018", "invalid_number"],
    ["6 sales outside a UK home", async () => { await salesForAgents(); await setCalling({ homeCountry: "GB", countries: ["ZA", "GB"] }); await consent("given"); }, "sales", "+27 82 123 4567", "sales_not_home"],
    ["6 sales on a Sunday", async () => { await salesForAgents(); await consent("given"); testOnlySalesClock(() => SUN_10); }, "sales", TYPED, "outside_sales_hours"],
    ["6 sales on a public holiday", async () => { await salesForAgents(); await consent("given"); testOnlySalesClock(() => HERITAGE); }, "sales", TYPED, "outside_sales_hours"],
    ["6 sales in the last 5 minutes", async () => { await salesForAgents(); await consent("given"); testOnlySalesClock(() => WED_1955); }, "sales", TYPED, "sales_last_minutes"],
    ["7 sales not enabled for agents (the default)", async () => { await consent("given"); }, "sales", TYPED, "purpose_not_enabled"],
    ["7 sales with no consent", async () => salesForAgents(), "sales", TYPED, "no_consent"],
    ["7 sales to someone who said no", async () => { await salesForAgents(); await consent("given"); await consent("refused"); }, "sales", TYPED, "consent_refused"],
    ["7 sales to an existing customer the registry has not cleared", async () => { await salesForAgents(); await consent("given", "existing-customer"); }, "sales", TYPED, "registry_not_cleared"],
    ["7 D9's setting on a customer instance (not allowed here)", async () => { await salesForAgents(); await ownSalesRow("on"); }, "sales", TYPED, "no_consent"],
  ])("rule %s", async (_rule, arrange, purpose, to, reason) => {
    await arrange();
    const a = await agent();
    const r = await dialAs(a, purpose, to);
    expect(r).toMatchObject({ status: "refused", reason: "admission_refused", detail: reason });
    const [row, ...more] = await rows();
    expect(more).toEqual([]);
    expect(row).toMatchObject({ phase: "decision", verdict: "refused", purpose, interactionId: null, attemptId: null });
    expect(row.reasons[0]).toBe(reason);
    await nothingSent();
  });

  it("sales rows carry the SA profile's window, and the team the dialler dialled as", async () => {
    await setCalling({ purposes: { agent: ["service"], lead: ["service", "sales"] } });
    const lead = await agent("lee@example.com", true);
    testOnlySalesClock(() => SUN_10);
    expect(await dialAs(lead, "sales")).toMatchObject({ status: "refused", detail: "outside_sales_hours" });
    const [row] = await rows();
    expect(row.reasons).toEqual(["outside_sales_hours", "no_consent"]);
    expect(row.windowVerdict).toMatchObject({ open: false, profile: "za-cpa-2011", basis: "weekly", localDate: "2026-10-11" });
    expect(row.evidence).toMatchObject({ team: "lead", country: "ZA" });
  });
});

describe("a sales call admitted on its basis — and every evaluation a row", () => {
  it("consent given: admitted at the dial, the join and the fence, one origination, and each row names the consent", async () => {
    await salesForAgents();
    const consentId = await consent("given");
    await committed("sales");
    await dispatch();
    expect(originates()).toHaveLength(1);
    const all = await rows();
    expect(all.map(r => [r.phase, r.verdict, r.purpose])).toEqual([["decision", "admitted", "sales"], ["decision", "admitted", "sales"], ["fence", "admitted", "sales"]]);
    for (const r of all) expect(r.evidence).toMatchObject({ salesBasis: { kind: "consent", consentId }, team: "agent" });
    expect(all[0].windowVerdict).toMatchObject({ open: true, profile: "za-cpa-2011" });
    // 100% of attempts carry an admission: the attempt names the dial's row (NOT NULL, FK), and the command its join's.
    const a = await attempt();
    expect(a.admissionId).toBe(all[0].id);
    expect((await commands_())[0].policyRef).toBe(all[1].id);
    expect(all.slice(1).every(r => r.attemptId === a.id && r.interactionId === a.interactionId)).toBe(true);
  });

  it("an existing customer the registry has cleared: admitted, the clearance on the row", async () => {
    await salesForAgents();
    const customer = await consent("given", "existing-customer");
    await db.insert(registryClearances).values({ id: "rgc_cleared00000001", tenantId: "tnt_tx", e164: CALLEE, clearedUntil: new Date(Date.now() + 30 * 86_400_000), source: "test" });
    await committed("sales");
    await dispatch();
    expect(originates()).toHaveLength(1);
    expect((await rows()).at(-1)!.evidence).toMatchObject({ salesBasis: { kind: "existing-customer", consentId: customer } });
  });

  it("D9 on Codefox's own instance: admitted with no consent evidence, the setting named on every row — SA hours and do not call still refuse", async () => {
    configureOutbound({ on: true, selfDialE164: null, ownB2bSales: true });
    await salesForAgents();
    const overrideId = await ownSalesRow("on");
    await committed("sales");
    await dispatch();
    expect(originates()).toHaveLength(1);
    for (const r of await rows()) expect(r.evidence).toMatchObject({ salesBasis: { kind: "own-b2b-sales", overrideId } });
  });
});

describe("the fence re-checks what changed between the decision and the dispatch", () => {
  it("the line's window closes (a dated closed day): refused at the fence, never sent", async () => {
    await committed("service");
    await sql`UPDATE calendar_days SET kind = 'closed', reason = 'closed early' WHERE id = 'cdy_force'`;
    await fenceRefused("outside_window");
  });

  it("the sales window reaches its last 5 minutes (19:54:30 → 19:55): refused at the fence, never sent", async () => {
    await salesForAgents();
    await consent("given");
    testOnlySalesClock(() => WED_1954);
    await committed("sales");
    testOnlySalesClock(() => WED_1955);
    await fenceRefused("sales_last_minutes");
  });

  it("D9's setting is switched off: refused at the fence, never sent", async () => {
    configureOutbound({ on: true, selfDialE164: null, ownB2bSales: true });
    await salesForAgents();
    await ownSalesRow("on");
    await committed("sales");
    await ownSalesRow("off");
    await fenceRefused("no_consent");
  });

  it("the instance stops allowing D9 (restarted without CAPE_OWN_B2B_SALES): refused at the fence, whatever the setting says", async () => {
    configureOutbound({ on: true, selfDialE164: null, ownB2bSales: true });
    await salesForAgents();
    await ownSalesRow("on");
    await committed("sales");
    configureOutbound({ on: true, selfDialE164: null, ownB2bSales: false });
    await fenceRefused("no_consent");
  });

  it("consent is withdrawn (a later 'said no'): refused at the fence, never sent", async () => {
    await salesForAgents();
    await consent("given");
    await committed("sales");
    await consent("refused");
    await fenceRefused("consent_refused");
  });

  it("the team loses sales: refused at the fence, never sent", async () => {
    await salesForAgents();
    await consent("given");
    await committed("sales");
    await setCalling({ purposes: { agent: ["reply", "service"], lead: ["reply", "service", "sales"] } });
    await fenceRefused("purpose_not_enabled");
  });

  it("revoked between the dial and the agent's join: the join's own evaluation refuses — nothing committed, nothing sent", async () => {
    configureOutbound({ on: true, selfDialE164: null, ownB2bSales: true });
    await salesForAgents();
    await ownSalesRow("on");
    const a = await agent();
    const dial = await dials(a, "sales");
    await ownSalesRow("off");
    await agentJoins(a, dial);
    expect(await commands_()).toEqual([]);
    expect(originates()).toEqual([]);
    expect(await attempt()).toMatchObject({ placement: "never-executed", result: "not-placed", resultDetail: "no_consent" });
    expect((await rows()).map(r => [r.phase, r.verdict, r.reasons[0] ?? null])).toEqual([["decision", "admitted", null], ["decision", "refused", "no_consent"]]);
  });
});

describe("Settings → Calling", () => {
  it("the countries, the default line and the teams' purposes are what the admission reads; each change is in the access log", async () => {
    expect(await readCallingSettings(db, "tnt_tx")).toEqual({ countries: ["ZA"], defaultNumberId: null, purposes: { agent: ["reply", "service"], lead: ["reply", "service"] },
      maxCallMinutes: 60, specialRateNumbers: false, outcomeSetId: null, homeCountry: "ZA" });
    await db.insert(numbers).values({ id: "num_sa", e164: "+27605550123", tenantId: "tnt_tx", clientId: "cli_tx", label: "SA mobile", driver: "telnyx",
      createdAt: new Date(Date.now() + 1000) });
    await setCalling({ countries: ["ZA", "GB"], defaultNumberId: "num_sa", purposes: { agent: ["sales", "reply"], lead: ["reply", "service", "sales"] } });
    expect(await readCallingSettings(db, "tnt_tx")).toEqual({ countries: ["ZA", "GB"], defaultNumberId: "num_sa",
      purposes: { agent: ["reply", "sales"], lead: ["reply", "service", "sales"] }, maxCallMinutes: 60, specialRateNumbers: false, outcomeSetId: null, homeCountry: "ZA" });
    // The default line is the dial's when the agent picks none; she can still pick the other.
    const a = await agent();
    const dial = await dials(a, "reply");
    expect((await db.select().from(outboundAttempts).where(eq(outboundAttempts.id, dial.attemptId)))[0].fromNumberId).toBe("num_sa");
    // Service is no longer an agent's (another agent; Ann is on her call).
    const bea = await agent("bea@example.com");
    expect(await dialAs(bea, "service", "021 555 0100")).toMatchObject({ status: "refused", detail: "purpose_not_enabled" });
    // A line that is not this instance's is refused as the default.
    const bad = await updateCalling({ userId: "usr_adminxxxxxxxxxxx", req: new Request("http://cape.test/x") }, "tnt_tx", { defaultNumberId: "num_nope" });
    expect(bad).toEqual({ status: "no_line" });
    expect((await db.select().from(accessLog).where(eq(accessLog.action, "admin.calling.update"))).map(r => r.detail)).toEqual([
      expect.objectContaining({ after: expect.objectContaining({ countries: ["ZA", "GB"], defaultNumberId: "num_sa" }) })]);
  });

  it("D9's switch is refused on an instance that does not allow it (this test process has no CAPE_OWN_B2B_SALES)", async () => {
    await db.insert(users).values({ id: "usr_adminxxxxxxxxxxx", email: "admin@example.com", name: "Admin", role: "admin" });
    const actor = { userId: "usr_adminxxxxxxxxxxx", req: new Request("http://cape.test/x") };
    expect(await setOwnSales(actor, "tnt_tx", { state: "on", reason: "Bastian's B2B calls" })).toEqual({ status: "not_allowed" });
    expect(await db.select().from(admissionOverrides)).toEqual([]);
    // Off is always allowed (nothing to switch off yet: unchanged, nothing written).
    expect(await setOwnSales(actor, "tnt_tx", { state: "off", reason: "tidy" })).toEqual({ status: "unchanged", setting: null });
  });

  it("the ledgers are append-only", async () => {
    const consentId = await consent("given");
    await expect(sql`UPDATE consent_records SET outcome = 'refused' WHERE id = ${consentId}`).rejects.toThrow(/append-only/);
    await expect(sql`DELETE FROM consent_records WHERE id = ${consentId}`).rejects.toThrow(/append-only/);
    const overrideId = await ownSalesRow("on");
    await expect(sql`UPDATE admission_overrides SET state = 'off' WHERE id = ${overrideId}`).rejects.toThrow(/append-only/);
    await db.insert(registryClearances).values({ id: "rgc_cleared00000002", tenantId: "tnt_tx", e164: CALLEE, clearedUntil: new Date(), source: "test" });
    await expect(sql`DELETE FROM registry_clearances`).rejects.toThrow(/append-only/);
    const a = await agent();
    await dialAs(a, "service", "hello");
    await expect(sql`UPDATE call_admissions SET verdict = 'admitted'`).rejects.toThrow(/append-only/);
    // Review 3c M3: and they refuse TRUNCATE (statement level) outside the test reset.
    for (const table of ["call_admissions", "consent_records", "admission_overrides", "registry_clearances"])
      await expect(ownerSql.unsafe(`TRUNCATE ${table} CASCADE`)).rejects.toThrow(/append-only \(TRUNCATE refused\)/);
  });
});

describe("consent given on this call", () => {
  it("call detail shows the admission log to leads and managers, never to an agent", async () => {
    const { a, dial } = await committed("service");
    await sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source) VALUES ('sup_dnc000000000003', 'tnt_tx', 'tenant', 'tnt_tx', ${CALLEE}, 'tenant-block')`;
    await dispatch();
    const lead = await detailFor({ id: "usr_leadxxxxxxxxxxxx", role: "member", teamLead: true }, dial.interactionId);
    expect(lead?.admissions?.map(x => [x.step, x.verdict, x.reasons])).toEqual([["dial", "admitted", []], ["join", "admitted", []], ["fence", "refused", ["suppressed"]]]);
    expect(lead?.admissions?.[0]).toMatchObject({ purpose: "service", team: "agent", window: { open: true, profile: null } });
    const own = await detailFor({ id: a.userId, role: "member", teamLead: false }, dial.interactionId);
    expect(own).toBeTruthy();
    expect(own).not.toHaveProperty("admissions");
    expect(own?.call.purpose).toBe("service");
  });
});

const detailFor = (viewer: { id: string; role: string; teamLead: boolean }, id: string) => callDetail(viewer, id);

describe("stage 3c review — the reviewer's R1–R6, now refused, and the rulings", () => {
  it("C1/R1: no consent on a call that was never answered and is over — refused, nothing written; a sales call stays refused", async () => {
    const { a, dial } = await committed("service");
    await dispatch();
    await deliver([status(originates()[0].callSid!, "no-answer", { SipHangupCause: "480" })]);
    expect((await db.select().from(interactions).where(eq(interactions.id, dial.interactionId)))[0].state).toBe("closed");
    expect(await recordConsentOnCall({ userId: a.userId, req: REQ() }, { interactionId: dial.interactionId, outcome: "given" })).toEqual({ status: "not_answered" });
    expect(await db.select().from(consentRecords)).toEqual([]);
    await salesForAgents();
    expect(await dialAs(await agent("bob@example.com"), "sales")).toMatchObject({ status: "refused", detail: "no_consent" });
  });

  it("C1/R1b: not before the call is placed, not while it rings", async () => {
    const { a, dial } = await committed("service");
    expect(await recordConsentOnCall({ userId: a.userId, req: REQ() }, { interactionId: dial.interactionId, outcome: "given" })).toEqual({ status: "not_answered" });
    await dispatch();
    await deliver([status(originates()[0].callSid!, "ringing")]);
    expect(await recordConsentOnCall({ userId: a.userId, req: REQ() }, { interactionId: dial.interactionId, outcome: "given" })).toEqual({ status: "not_answered" });
    expect(await db.select().from(consentRecords)).toEqual([]);
  });

  it("C1: answered but not yet recording → refused; recording → recorded with its recording and offset, for the agent on the call only; the next sales call is admitted on it", async () => {
    const { a, dial, customerSid } = await answeredRecordedCall();
    expect(await recordConsentOnCall({ userId: a.userId, req: REQ() }, { interactionId: dial.interactionId, outcome: "given" })).toEqual({ status: "no_recording" });
    const capturing = await startCapture();
    // Somebody who was not on the call cannot record it.
    const bob = await agent("bob@example.com");
    expect(await recordConsentOnCall({ userId: bob.userId, req: REQ() }, { interactionId: dial.interactionId, outcome: "given" })).toEqual({ status: "not_found" });
    const r = await recordConsentOnCall({ userId: a.userId, req: REQ() }, { interactionId: dial.interactionId, outcome: "given" });
    expect(r).toMatchObject({ status: "ok", record: { outcome: "given", recordingId: capturing.recordingId, offsetMs: expect.any(Number) } });
    const [row] = await db.select().from(consentRecords);
    expect(row).toMatchObject({ kind: "consent", outcome: "given", source: "on-call", e164: CALLEE, interactionId: dial.interactionId,
      recordingId: capturing.recordingId, recordedBy: a.userId, clientId: "cli_tx" });
    expect(row.offsetMs).toBeGreaterThanOrEqual(0);
    expect(row.offsetMs).toBeLessThan(60_000);
    expect((await db.select().from(accessLog).where(eq(accessLog.action, "call.consent")))).toHaveLength(1);
    // The keys read it back after a reload.
    expect(await consentOnCall(a.userId, dial.interactionId)).toMatchObject({ record: { id: row.id, outcome: "given" }, saidNo: false });
    // The call ends; a sales call to the same number by another agent is admitted on that record.
    await deliver([status(customerSid, "completed", { AnsweredTime: new Date(Date.now() - 500).toISOString(), SipHangupCause: "200" })]);
    await salesForAgents();
    expect(await dialAs(bob, "sales")).toMatchObject({ status: "dialling" });
    expect((await rows()).at(-1)!.evidence).toMatchObject({ salesBasis: { kind: "consent", consentId: row.id } });
  });

  it("a call the engine decided not to record says so (not_recorded) — never \"hasn't started yet, try again\" for ever", async () => {
    const { a, dial } = await answeredRecordedCall();
    const { decide } = await import("@/lib/engine/decide");
    const [i] = await db.select().from(interactions).where(eq(interactions.id, dial.interactionId));
    await decide(worker.engine, d => d.event("recording.not_planned", { reason: "policy", profileId: "telnyx-b-customer-leg", topology: "outbound-main-customer" },
      { tenantId: i.tenantId, clientId: i.clientId, interactionId: i.id }));
    expect(await recordConsentOnCall({ userId: a.userId, req: REQ() }, { interactionId: dial.interactionId, outcome: "given" })).toEqual({ status: "not_recorded" });
    expect(await db.select().from(consentRecords)).toEqual([]);
  });

  it("C1: within 2 minutes of the end it is still taken (the hang-up race), its offset at most the call's end; after that it is refused", async () => {
    const { a, dial, customerSid } = await answeredRecordedCall();
    await startCapture();
    await deliver([status(customerSid, "completed", { AnsweredTime: new Date(Date.now() - 500).toISOString(), SipHangupCause: "200" })]);
    const [closed] = await sql<{ state: string; closed_at: Date }[]>`SELECT state, closed_at FROM interactions WHERE id = ${dial.interactionId}`;
    expect(closed.state).toBe("closed");
    expect(await recordConsentOnCall({ userId: a.userId, req: REQ() }, { interactionId: dial.interactionId, outcome: "given" })).toMatchObject({ status: "ok" });
    const [{ fits }] = await sql<{ fits: boolean }[]>`SELECT c.offset_ms <= ceil(extract(epoch FROM i.closed_at - COALESCE(e.occurred_at, e.recorded_at)) * 1000) + 1 AS fits
      FROM consent_records c JOIN interactions i ON i.id = c.interaction_id
      JOIN call_events e ON e.interaction_id = i.id AND e.type = 'recording.capturing'`;
    expect(fits).toBe(true);
    await sql`UPDATE interactions SET closed_at = closed_at - interval '3 minutes' WHERE id = ${dial.interactionId}`;
    expect(await recordConsentOnCall({ userId: a.userId, req: REQ() }, { interactionId: dial.interactionId, outcome: "refused" })).toEqual({ status: "call_over" });
  });

  it("C1/R2: 'Said no' is sticky on its call — a later 'Agreed' on the same call is refused; the sales refusal names the record", async () => {
    const { a, dial } = await answeredRecordedCall();
    await startCapture();
    const no = await recordConsentOnCall({ userId: a.userId, req: REQ() }, { interactionId: dial.interactionId, outcome: "refused" });
    expect(no).toMatchObject({ status: "ok" });
    expect(await recordConsentOnCall({ userId: a.userId, req: REQ() }, { interactionId: dial.interactionId, outcome: "given" })).toEqual({ status: "said_no" });
    expect(await consentOnCall(a.userId, dial.interactionId)).toMatchObject({ saidNo: true });
    // Even a "given" written straight into the ledger on that call does not undo it.
    await db.insert(consentRecords).values({ id: rid("cns"), tenantId: "tnt_tx", clientId: "cli_tx", e164: CALLEE, kind: "consent", outcome: "given",
      source: "on-call", interactionId: dial.interactionId, recordingId: (no as { record: { recordingId: string } }).record.recordingId, offsetMs: 1, recordedBy: a.userId });
    await salesForAgents();
    const bob = await agent("bob@example.com");
    expect(await dialAs(bob, "sales")).toMatchObject({ status: "refused", detail: "consent_refused" });
    expect((await rows()).at(-1)!.evidence).toMatchObject({ consentRefused: (no as { record: { id: string } }).record.id });
  });

  it("C1: only a later answered, recorded call can bring new consent — the latest valid record wins, named on the row", async () => {
    const no = await consent("refused", "consent", CALLEE, 3);
    const yes = await consent("given", "consent", CALLEE, 1);
    await salesForAgents();
    expect(await dialAs(await agent(), "sales")).toMatchObject({ status: "dialling" });
    expect((await rows()).at(-1)!.evidence).toMatchObject({ salesBasis: { kind: "consent", consentId: yes } });
    expect(no).not.toBe(yes);
    // The database refuses consent with no recording, or on another call's recording.
    const other = await pastCall({ direction: "outbound", e164: CALLEE, daysAgo: 2, recorded: true });
    const mine = await pastCall({ direction: "outbound", e164: CALLEE, daysAgo: 2, recorded: true });
    await expect(sql`INSERT INTO consent_records (id, tenant_id, client_id, e164, kind, outcome, source, interaction_id, recorded_by)
      VALUES ('cns_norecordingxxxxx', 'tnt_tx', 'cli_tx', ${CALLEE}, 'consent', 'given', 'on-call', ${mine.interactionId}, 'usr_recorderxxxxxxxx')`).rejects.toThrow(/consent_on_its_recording/);
    await expect(sql`INSERT INTO consent_records (id, tenant_id, client_id, e164, kind, outcome, source, interaction_id, recording_id, offset_ms, recorded_by)
      VALUES ('cns_othercallxxxxxxx', 'tnt_tx', 'cli_tx', ${CALLEE}, 'consent', 'given', 'on-call', ${mine.interactionId}, ${other.recordingId}, 1, 'usr_recorderxxxxxxxx')`).rejects.toThrow(/recording_of_call/);
  });

  it("I1/R3: 'Returning a call' needs a call in from that number to this client within 30 days", async () => {
    const a = await agent();
    expect(await dialAs(a, "reply", "021 555 0199")).toMatchObject({ status: "refused", detail: "no_recent_contact" });
    await pastCall({ direction: "inbound", e164: "+27215550188", daysAgo: 40 });
    expect(await dialAs(a, "reply", "021 555 0188")).toMatchObject({ status: "refused", detail: "no_recent_contact" });
    // A call we made is not a call in.
    await pastCall({ direction: "outbound", e164: "+27215550177", daysAgo: 1 });
    expect(await dialAs(a, "reply", "021 555 0177")).toMatchObject({ status: "refused", detail: "no_recent_contact" });
    const recent = await pastCall({ direction: "inbound", e164: "+27215550166", daysAgo: 20 });
    expect(await dialAs(a, "reply", "021 555 0166")).toMatchObject({ status: "dialling" });
    expect((await rows()).at(-1)!.evidence).toMatchObject({ relationship: { kind: "inbound-contact", interactionId: recent.interactionId } });
  });

  it("I1: 'Service' needs an existing customer of this client, or a call in within 90 days", async () => {
    const a = await agent();
    expect(await dialAs(a, "service", "021 555 0199")).toMatchObject({ status: "refused", detail: "not_a_customer" });
    await pastCall({ direction: "inbound", e164: "+27215550188", daysAgo: 100 });
    expect(await dialAs(a, "service", "021 555 0188")).toMatchObject({ status: "refused", detail: "not_a_customer" });
    // Another client's customer is not this client's.
    await db.insert(clients).values({ id: "cli_cust", tenantId: "tnt_tx", name: "Customer" });
    await db.insert(consentRecords).values({ id: rid("cns"), tenantId: "tnt_tx", clientId: "cli_cust", e164: "+27215550155", kind: "existing-customer", outcome: "given",
      source: "admin", reference: "X-1", recordedBy: (await agent("ray@example.com")).userId });
    expect(await dialAs(a, "service", "021 555 0155")).toMatchObject({ status: "refused", detail: "not_a_customer" });
    const customer = await consent("given", "existing-customer", "+27215550144");
    expect(await dialAs(a, "service", "021 555 0144")).toMatchObject({ status: "dialling" });
    expect((await rows()).at(-1)!.evidence).toMatchObject({ relationship: { kind: "existing-customer", consentId: customer } });
  });

  it("I1/R4: a tenant with no business hours refuses every purpose ('This line has no business hours set')", async () => {
    await sql`DELETE FROM calendar_days`; await sql`DELETE FROM calendars`;
    await salesForAgents();
    await consent("given");
    const a = await agent();
    for (const purpose of ["reply", "service", "sales"] as const) {
      expect(await dialAs(a, purpose)).toMatchObject({ status: "refused", detail: "no_line_hours" });
    }
    await nothingSent();
  });

  it("I1: the dial pad's basis read — recent contact and known customer, for the default purpose", async () => {
    const lookup = (to: string) => dialBasis({ tenantId: "tnt_tx", clientId: "cli_tx", to });
    expect(await lookup(TYPED)).toEqual({ recentContact: true, knownCustomer: true });
    expect(await lookup("021 555 0199")).toEqual({ recentContact: false, knownCustomer: false });
    await consent("given", "existing-customer", "+27215550144");
    expect(await lookup("021 555 0144")).toEqual({ recentContact: false, knownCustomer: true });
    expect(await lookup("hello")).toEqual({ recentContact: false, knownCustomer: false });
  });

  it("I2/R5: D9 covers only the client it names — another client's line keeps the strict rule", async () => {
    configureOutbound({ on: true, selfDialE164: null, ownB2bSales: true });
    await db.insert(clients).values({ id: "cli_cust", tenantId: "tnt_tx", name: "A customer of the call centre" });
    await db.insert(numbers).values({ id: "num_cust", e164: "+27215550111", tenantId: "tnt_tx", clientId: "cli_cust", label: "Customer line", driver: "telnyx" });
    await salesForAgents();
    const overrideId = await ownSalesRow("on", "cli_tx");
    const a = await agent();
    expect(await dialAs(a, "sales", TYPED, { fromNumberId: "num_cust" })).toMatchObject({ status: "refused", detail: "no_consent" });
    expect((await rows())[0]).toMatchObject({ clientId: "cli_cust" });
    const b = await agent("bob@example.com");
    expect(await dialAs(b, "sales", TYPED, { fromNumberId: "num_tx" })).toMatchObject({ status: "dialling" });
    expect((await rows()).at(-1)!.evidence).toMatchObject({ salesBasis: { kind: "own-b2b-sales", overrideId, clientId: "cli_tx" } });
  });

  it("I2: switching D9 on names the client (required, the tenant's own), and an expired 'on' reads as expired and can be switched on again (M2)", async () => {
    await db.insert(users).values({ id: "usr_adminxxxxxxxxxxx", email: "admin@example.com", name: "Admin", role: "admin" }).onConflictDoNothing();
    await ownSalesRow("on", "cli_tx", new Date(Date.now() - 60_000));
    expect(await ownSalesSetting(db, "tnt_tx")).toMatchObject({ state: "expired", clientId: "cli_tx", clientName: "Codefox" });
    configureOutbound({ on: true, selfDialE164: null, ownB2bSales: true });
    await salesForAgents();
    expect(await dialAs(await agent(), "sales")).toMatchObject({ status: "refused", detail: "no_consent" });
    // setOwnSales is refused here (this file runs without CAPE_OWN_B2B_SALES); its client rule is tested in calling.int.test.ts.
    expect(await setOwnSales({ userId: "usr_adminxxxxxxxxxxx", req: REQ() }, "tnt_tx", { state: "on", reason: "x", clientId: "cli_tx" })).toEqual({ status: "not_allowed" });
  });

  it("I3: a day the line's calendar declares closed (an election day) closes the SA sales window too", async () => {
    await salesForAgents();
    await consent("given");
    // A Wednesday already past: beforeEach declares the real today open on this calendar (one row per date), so a dated row
    // for a day the suite can still run on collides with it on that day. Only the sales window reads the faked clock.
    await db.insert(calendarDays).values({ id: "cdy_election000001", calendarId: "cal_tx", date: "2026-10-07", kind: "closed", reason: "Local government elections" });
    testOnlySalesClock(() => new Date("2026-10-07T08:00:00Z"));
    expect(await dialAs(await agent(), "sales")).toMatchObject({ status: "refused" });
    const [row] = await rows();
    expect(row.reasons).toContain("outside_sales_hours");
    expect(row.windowVerdict).toMatchObject({ open: false, basis: "declared-closed", detail: "Local government elections", profile: "za-cpa-2011" });
  });

  it("I4/R6: a 'worklist' source is checked on the server — an unrelated item is refused before anything is decided", async () => {
    const unrelated = await pastCall({ direction: "inbound", e164: "+27215550177", daysAgo: 2 });
    await db.insert(worklistItems).values({ id: "wli_forged000000001", tenantId: "tnt_tx", clientId: "cli_tx", interactionId: unrelated.interactionId, kind: "missed", reason: "abandoned" });
    const bob = await agent("bob@example.com");
    expect(await dialAs(bob, "reply", TYPED, { source: "worklist", sourceRef: "wli_forged000000001" })).toEqual({ status: "refused", reason: "source_mismatch" });
    expect(await dialAs(bob, "reply", TYPED, { source: "worklist", sourceRef: "wli_nosuchitem00001" })).toEqual({ status: "refused", reason: "source_mismatch" });
    expect(await rows()).toEqual([]);
    // Its own caller's item, claimed by somebody else: refused too.
    const mine = await pastCall({ direction: "inbound", e164: CALLEE, daysAgo: 2 });
    await db.insert(worklistItems).values({ id: "wli_claimedbyother1", tenantId: "tnt_tx", clientId: "cli_tx", interactionId: mine.interactionId, kind: "missed",
      reason: "abandoned", state: "claimed", claimedBy: (await agent("cat@example.com")).userId, claimedAt: new Date() });
    expect(await dialAs(bob, "reply", TYPED, { source: "worklist", sourceRef: "wli_claimedbyother1" })).toEqual({ status: "refused", reason: "source_mismatch" });
    // The right item: every row cites it.
    const theirs = await pastCall({ direction: "inbound", e164: CALLEE, daysAgo: 10 });
    await db.insert(worklistItems).values({ id: "wli_rightone0000001", tenantId: "tnt_tx", clientId: "cli_tx", interactionId: theirs.interactionId, kind: "missed", reason: "abandoned" });
    const r = await dialAs(bob, "reply", TYPED, { source: "worklist", sourceRef: "wli_rightone0000001" });
    expect(r).toMatchObject({ status: "dialling" });
    await agentJoins(bob, r as Dial);
    await dispatch();
    // The item's own call is the basis, cited on every row (not merely the latest call in from the number).
    for (const row of await rows()) expect(row.evidence).toMatchObject({ basis: { kind: "inbound-contact", interactionId: theirs.interactionId },
      relationship: { kind: "inbound-contact", interactionId: theirs.interactionId } });
  });
});
