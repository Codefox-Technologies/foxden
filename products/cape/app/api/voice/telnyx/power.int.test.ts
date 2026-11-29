import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { after } from "next/server";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, onTestFinished } from "vitest";

/**
 * Plan 07 P3 (stage 10), red first: power dialling's engine step — against the stateful fake of the Telnyx API, every
 * callback signed as Telnyx signs. `nextPowerCall` is one decision that dials at most one lead for her, through the
 * Preview card's own Call (`dialLeadIn` → `dialInDecision`), and refuses — dialling nothing — while she is on a call, owes
 * a wrap-up, has an inbound offer ringing, is away or offline. Pause is "after this call"; Stop lets go of her lead; a
 * run never outlives its session or an engine restart running; refused leads are let go and the next tried, at most
 * `POWER_TRIES`; a cap or the budget pauses the run with the reason; the fence still refuses do-not-call added late.
 */
const saved = vi.hoisted(() => {
  const keep = { CAPE_VOICE_DRIVER: process.env.CAPE_VOICE_DRIVER, TELNYX_ACCOUNT_SID: process.env.TELNYX_ACCOUNT_SID,
    CAPE_FENNEC_SECRET: process.env.CAPE_FENNEC_SECRET, FENNEC_ORIGIN: process.env.FENNEC_ORIGIN };
  process.env.CAPE_VOICE_DRIVER = "telnyx";
  process.env.TELNYX_ACCOUNT_SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"; // = TX.account
  // Review F4 C1: this instance is paired with a fake Fennec (`fakeFennecPort`); only a client whose link is on asks it.
  process.env.CAPE_FENNEC_SECRET = "cape-fennec-pair-secret-0123456789abcdef";
  process.env.FENNEC_ORIGIN = `http://127.0.0.1:${20_000 + (process.pid % 20_000)}`;
  return keep;
});
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));
const engineRef = vi.hoisted(() => ({ engine: null as unknown }));
/** An inbound offer ringing for her, as `listOffers` reads it (the inbound side has its own suites). */
const ringing = vi.hoisted(() => ({ on: false, reads: [] as boolean[] }));
vi.mock("@/lib/agent/session", async original => {
  const real = await original<typeof import("@/lib/agent/session")>();
  // `reads` (review F4 M8): what each next read says, in turn, before `on` takes over.
  return { ...real, listOffers: async (...a: Parameters<typeof real.listOffers>) => (ringing.reads.length ? ringing.reads.shift() : ringing.on)
    ? [{ interactionId: "int_ringingxxxxxxxxx" }] as never : real.listOffers(...a) };
});
vi.mock("@/lib/voice/inbound", async () => {
  const leadsEngine = await import("@/lib/engine/leads");
  type Lease = Parameters<typeof leadsEngine.dialLead>[0];
  const lists = await import("@/lib/lists/preview");
  const power = await import("@/lib/engine/power");
  return { planInboundCall: vi.fn(), planAgentJoin: vi.fn(), planMenuChoice: vi.fn(), reportInboundDelivery: vi.fn(),
    callLead: (args: Parameters<typeof leadsEngine.dialLead>[1]) => leadsEngine.dialLead(engineRef.engine as Lease, args),
    // tw-leftovers: the card's read is the worker's, where the outbound switches live.
    previewCard: vi.fn((args: Parameters<typeof lists.preview>[0]) => lists.preview(args)),
    powerAct: async (args: Parameters<typeof power.powerAction>[1]) => power.powerAction(engineRef.engine as Lease, args),
    powerNext: async (args: Parameters<typeof power.nextPowerCall>[1]) => power.nextPowerCall(engineRef.engine as Lease, args) };
});
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));

const { env } = await import("@/lib/config/env");
const { db, sql } = await import("@/lib/db/client");
const { users } = await import("@/lib/db/schema/auth");
const { commandSubmissions, commands } = await import("@/lib/db/schema/executor");
const { calendarDays, calendars } = await import("@/lib/db/schema/calendar");
const { admissionOverrides, callAdmissions, outboundAttempts } = await import("@/lib/db/schema/outbound");
const { leadNumbers, leads, lists } = await import("@/lib/db/schema/lists");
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
const { agentJoinService, decisionService, deviceTokenService } = await import("@/lib/worker/service");
const { planAgentJoin, planInboundCall } = await import("@/lib/voice/inbound");
const { configureVoicemail } = await import("@/lib/engine/voicemail");
const { claimSession, hangUp, wrapUp } = await import("@/lib/engine/agent");
const { campaigns, powerRuns } = await import("@/lib/db/schema/campaigns");
const { BUILTIN_OUTBOUND } = await import("@/lib/campaigns/builtin");
const { POWER_TRIES, nextPowerCall, pausePowerRunsAtBoot, powerAction } = await import("@/lib/engine/power");
const powerRoute = await import("@/app/api/agent/power/route");
const powerNextRoute = await import("@/app/api/agent/power/next/route");
const statusRoute = await import("@/app/api/agent/status/route");
const { correlateInbox } = await import("@/lib/engine/observe");
const { configureOutbound, testOnlySalesClock } = await import("@/lib/engine/outbound");
const { dialLead } = await import("@/lib/engine/leads");
const { processLists } = await import("@/lib/lists/process");
const { preview, skipLead } = await import("@/lib/lists/preview");
const { callingPut, setLimits, updateCalling } = await import("@/lib/admin/calling");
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
const leadCallRoute = await import("@/app/api/leads/[id]/call/route");
const previewRoute = await import("@/app/api/agent/preview/route");
const skipRoute = await import("@/app/api/agent/preview/skip/route");
type Callback = import("@/lib/test/telnyx-world").Callback;
type TelnyxWorld = import("@/lib/test/telnyx-world").TelnyxWorld;
type ListMapping = import("@/lib/lists/types").ListMapping;

const e = env();
const base = e.BASE_URL.replace(/\/$/, "");
const KEY = "cape-integration-test-telnyx-key";
const CALLER = "+27821234567", SECOND = "+27831234567";
/** Wednesday 10:00 SAST, and Sunday 10:00 SAST. */
const WED_10 = new Date("2026-10-14T08:00:00Z"), SUN_10 = new Date("2026-10-11T08:00:00Z");
const META = { ip: null, userAgent: null };
let world: TelnyxWorld;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: Awaited<ReturnType<typeof acquireExecutorLease>>; gate: InstanceType<typeof ExecutorGate> };
let credentials: ReturnType<typeof telnyxDeviceCredentials>;
const AGENT_JOIN_URL = `${e.BASE_URL}/api/voice/telnyx/agent-join`;

beforeAll(async () => { world = await startTelnyxWorld(); });
afterAll(async () => {
  await world.close();
  // A test here deletes the test world's rates (to price at the ceiling): put them back for the files that run after.
  await resetDb();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

async function sastDate(days: number): Promise<string> {
  const [row] = await sql<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'Africa/Johannesburg') + ${days} * interval '1 day', 'YYYY-MM-DD') AS d`;
  return row.d;
}

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); world.reset();
  ringing.on = false; ringing.reads = [];
  auth.token = undefined;
  const engine = await acquireEngineLease(testIdentity());
  const executor = await acquireExecutorLease(testIdentity(), engine, async () => false);
  worker = { engine, executor, gate: new ExecutorGate(executor) };
  engineRef.engine = engine;
  credentials = telnyxDeviceCredentials(api(), TX_AGENT.connection, AGENT_JOIN_URL);
  const config = { baseUrl: e.BASE_URL, accountSid: TX.account, planSecret: e.APP_SECRET };
  const plan = decisionService(engine, executor, config);
  const join = agentJoinService(engine, executor, { ...config, twimlAppSid: TX_AGENT.connection });
  vi.mocked(planInboundCall).mockImplementation(ctx => worker.gate.run(() => plan(ctx.inboxId)));
  vi.mocked(planAgentJoin).mockImplementation(inboxId => worker.gate.run(() => join(inboxId)));
  vi.mocked(after).mockImplementation(() => {});
  configureVoicemail(e.BASE_URL);
  configureOutbound({ on: true, selfDialE164: null });
  await db.insert(tenants).values({ id: "tnt_tx", name: "Codefox" });
  await db.insert(clients).values({ id: "cli_tx", tenantId: "tnt_tx", name: "Codefox" });
  await db.insert(numbers).values({ id: "num_tx", e164: TX.number, tenantId: "tnt_tx", clientId: "cli_tx", label: "Telnyx line", driver: "telnyx" });
  await db.insert(calendars).values({ id: "cal_tx", tenantId: "tnt_tx", name: "Codefox", timeZone: "Africa/Johannesburg",
    weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" });
  await db.insert(calendarDays).values({ id: "cdy_force", calendarId: "cal_tx", date: await sastDate(0), kind: "open", reason: "test" });
  await db.insert(users).values({ id: "usr_adminxxxxxxxxxxx", email: "admin@example.com", name: "Admin", role: "admin" });
  await knownCustomers("tnt_tx", "cli_tx", [CALLER, SECOND]);
});
afterEach(() => { configureOutbound({ on: false, selfDialE164: null }); testOnlySalesClock(null); world.release(); });

const api = () => telnyxApi({ apiKey: KEY, base: world.url });
const mutations = () => telnyxMutations(api(), TX.account, e.BASE_URL);
const originates = () => world.effects.filter(x => x.kind === "originate");
const attempts = async () => db.select().from(outboundAttempts).orderBy(outboundAttempts.createdAt);
const admissionRows = async () => db.select().from(callAdmissions).orderBy(callAdmissions.evaluatedAt);
const leadRow = async (id: string) => (await db.select().from(leads).where(eq(leads.id, id)))[0];
const post = (p: string, body: unknown) => new Request(`${base}${p}`, { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify(body) });

async function deliver(cbs: Callback[] = world.drainCallbacks()) {
  for (const cb of cbs) {
    const route = cb.route === "call-status" ? callStatusRoute : cb.route === "conference-status" ? conferenceStatus : recordingStatusRoute;
    const res = await route.POST(telnyxRequest(`/api/voice/telnyx/${cb.route}${cb.query ? `?${cb.query}` : ""}`, cb.fields));
    expect(res.status).toBe(204);
  }
  await normalizePendingConference(telnyxConferenceReader([TX.app, TX_AGENT.connection]));
  await normalizePendingCallStatus(telnyxCallStatusReader([TX.app, TX_AGENT.connection]));
  await correlateInbox(worker.engine);
}
async function agent(email = "ann@example.com", opts: { lead?: boolean } = {}) {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name: email.split("@")[0], role: "member", teamLead: opts.lead ?? false });
  return { userId: id, ...await claimSession(worker.engine, id, null) };
}
type Agent = Awaited<ReturnType<typeof agent>>;
const joined = (callSid: string, legId: string, mediaSessionId: string, seq: string, conference: string, connection = TX.app): Callback => ({ route: "conference-status",
  fields: conferenceEvent("participant-join", { CallSid: callSid, CallSidLegacy: callSid, ConnectionId: connection, FriendlyName: mediaSessionId,
    ParticipantLabel: legId, SequenceNumber: seq, ConferenceSid: conference }) });
let legNo = 0;
async function agentJoins(who: Agent, joinToken: string) {
  legNo++;
  const callSid = `v3:AgentLeg${String(legNo).padStart(4, "0")}${"x".repeat(20)}_0123456789abcdefghij`;
  const conference = `7ec7dd2b-2cb2-4462-97e0-${String(legNo).padStart(12, "0")}`;
  const token = await deviceTokenService(credentials)({ ...who });
  if (token.status !== "issued") throw new Error(token.reason);
  world.addCall(callSid, { connection: TX_AGENT.connection, to: "cape-agent-join", from: token.identity });
  const res = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(token.identity, joinToken, { CallSid: callSid, CallSidLegacy: callSid })));
  const doc = await res.text();
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)?.[1] ?? null;
  const mediaSessionId = /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(doc)?.[1] ?? null;
  if (!legId || !mediaSessionId) throw new Error(`no join document: ${doc}`);
  world.setFriendly(mediaSessionId);
  world.join(callSid, legId);
  await deliver([joined(callSid, legId, mediaSessionId, "1", conference, TX_AGENT.connection)]);
  return { legId, mediaSessionId, callSid };
}
async function dispatch() { await dispatchOriginations(worker.engine, worker.gate, mutations().originateIntoSession); }
let seq = 100;
function status(callSid: string, callStatus: string, to = CALLER, over: Record<string, string> = {}): Callback {
  return { route: "call-status", fields: { AccountSid: TX.account, CallSid: callSid, CallSidLegacy: callSid, CallStatus: callStatus, ConnectionId: TX.app,
    From: TX.number, To: to, Direction: "outbound-api", SequenceNumber: String(seq++), Timestamp: new Date().toISOString().replace("T", " "), ...over } };
}

let fileNo = 0;
/** A list loaded the real way — its file on disk, mapped, then checked by the worker's pass — and ready. */
async function readyList(rows: [string, string, string?][], o: { purpose?: "reply" | "service" | "sales"; salesBasis?: "evidence" | "own-b2b"; name?: string } = {}) {
  const id = `lst_${String(++fileNo).padStart(16, "0")}`, key = `lists/${id}.csv`;
  await mkdir(path.resolve(e.STORAGE_DIR, "lists"), { recursive: true });
  await writeFile(path.resolve(e.STORAGE_DIR, key), ["Name,Phone,Phone 2", ...rows.map(r => r.join(","))].join("\n"));
  const mapping: ListMapping = { name: 0, phones: [{ column: 1, label: "Mobile" }, { column: 2, label: "Office" }] };
  const purpose = o.purpose ?? "service";
  await db.insert(lists).values({ id, tenantId: "tnt_tx", clientId: "cli_tx", name: o.name ?? `List ${fileNo}`, state: "queued", purpose,
    salesBasis: purpose === "sales" ? o.salesBasis ?? "own-b2b" : null, dedupe: "list", mapping, fileName: "l.csv", fileFormat: "csv", fileBytes: 1, fileSha256: "x",
    storageKey: key, headers: ["Name", "Phone", "Phone 2"], createdBy: "usr_adminxxxxxxxxxxx", mappedBy: "usr_adminxxxxxxxxxxx", mappedAt: new Date() });
  await processLists({ storageDir: e.STORAGE_DIR, workerId: "t" });
  const [l] = await db.select().from(lists).where(eq(lists.id, id));
  expect(l.state).toBe("ready");
  return id;
}
const claim = (who: { userId: string }, listId?: string) => preview({ userId: who.userId, tenantId: "tnt_tx", claim: true, listId: listId ?? null, meta: META });
async function firstNumber(leadId: string) {
  return (await db.select().from(leadNumbers).where(and(eq(leadNumbers.leadId, leadId), eq(leadNumbers.position, 1))))[0];
}
type Dialling = Extract<Awaited<ReturnType<typeof dialLead>>, { status: "dialling" }>;
async function call(who: Agent, leadId: string, numberId?: string): Promise<Dialling> {
  const r = await dialLead(worker.engine, { ...who, leadId, numberId: numberId ?? (await firstNumber(leadId)).id });
  if (r.status !== "dialling") throw new Error(`${r.reason}:${"detail" in r ? r.detail ?? "" : ""}`);
  return r;
}
async function ownSales(on = true) {
  const r = await updateCalling({ userId: "usr_adminxxxxxxxxxxx", req: new Request("http://cape.test/api/admin/calling") }, "tnt_tx",
    callingPut.parse({ purposes: { agent: ["reply", "service", "sales"], lead: ["reply", "service", "sales"] } }));
  expect(r.status).toBe("ok");
  configureOutbound({ on: true, selfDialE164: null, ownB2bSales: true });
  await db.insert(admissionOverrides).values({ id: `aov_${on ? "onxxxxxxxxxxxxxx" : "offxxxxxxxxxxxxx"}`, tenantId: "tnt_tx", kind: "own-b2b-sales", state: on ? "on" : "off",
    reason: "test", setBy: "usr_adminxxxxxxxxxxx", clientId: on ? "cli_tx" : null });
}

/** More existing customers than the fixture's two (each the Service basis of a lead). */
const customers = (e164s: string[]) => sql`INSERT INTO consent_records (id, tenant_id, client_id, e164, kind, outcome, source, reference, recorded_by)
  SELECT 'cns_powercustomer' || lpad(i::text, 3, '0'), 'tnt_tx', 'cli_tx', e, 'existing-customer', 'given', 'admin', 'test', 'usr_customerrecorder'
  FROM unnest(${`{${e164s.join(",")}}`}::text[]) WITH ORDINALITY AS t(e, i)`;
let campaignNo = 0;
/** A campaign set to power dialling (active, the built-in outbound set) holding `listId`. */
async function powerCampaign(listId: string, o: { mode?: "preview" | "power"; state?: "active" | "paused" } = {}) {
  const id = `cmp_${String(++campaignNo).padStart(16, "0")}`;
  await db.insert(campaigns).values({ id, tenantId: "tnt_tx", clientId: "cli_tx", name: `Renewals ${campaignNo}`, state: o.state ?? "active", purpose: "service",
    outcomeSetId: BUILTIN_OUTBOUND.id, dialMode: o.mode ?? "power", createdBy: "usr_adminxxxxxxxxxxx", updatedBy: "usr_adminxxxxxxxxxxx",
    capLifetime: 20, capDaily: 10, capRolling24h: 10, activatedAt: new Date() });
  await db.update(lists).set({ campaignId: id }).where(eq(lists.id, listId));
  return id;
}
const start = async (who: Agent, campaignId: string) => {
  const r = await powerAction(worker.engine, { ...who, action: "start", campaignId });
  if (r.status !== "ok") throw new Error(r.reason);
  return r.power;
};
const next = (who: Agent) => nextPowerCall(worker.engine, who);
type PowerDial = Extract<Awaited<ReturnType<typeof nextPowerCall>>, { status: "dialling" }>;
async function dialled(who: Agent): Promise<PowerDial> {
  const r = await next(who);
  if (r.status === "refused") throw new Error(`${r.reason}:${r.detail ?? ""}`);
  if (r.status !== "dialling") throw new Error(r.status);
  return r;
}
const runOf = async (who: Agent) => (await db.select().from(powerRuns).where(eq(powerRuns.agentSessionId, who.agentSessionId)))[0];
/** Her power call answered, talked, hung up — her wrap-up still owed. */
async function answeredAndHungUp(who: Agent, d: PowerDial, to = CALLER) {
  await agentJoins(who, d.joinToken);
  await dispatch();
  const customerSid = originates().at(-1)!.callSid!;
  await deliver([status(customerSid, "ringing", to), status(customerSid, "in-progress", to, { AnsweredTime: new Date(Date.now() - 500).toISOString() })]);
  await hangUp(worker.engine, { ...who, interactionId: d.interactionId });
  await deliver([status(customerSid, "completed", to, { AnsweredTime: new Date(Date.now() - 5000).toISOString() })]);
  await sql`UPDATE interactions SET state = 'closed', closed_at = clock_timestamp() WHERE id = ${d.interactionId}`;
  return customerSid;
}
const wrap = (who: Agent, d: PowerDial, outcome = "interested") =>
  wrapUp(worker.engine, { ...who, interactionId: d.interactionId, outcome, note: null, outcomeSetId: BUILTIN_OUTBOUND.id, outcomeSetVersion: 1 });
/** Her power call ringing out unanswered (busy). */
async function busy(who: Agent, d: PowerDial, to = CALLER) {
  await agentJoins(who, d.joinToken);
  await dispatch();
  const customerSid = originates().at(-1)!.callSid!;
  await deliver([status(customerSid, "ringing", to), status(customerSid, "busy", to, { SipHangupCause: "486" })]);
  await sql`UPDATE interactions SET state = 'closed', closed_at = clock_timestamp() WHERE id = ${d.interactionId}`;
}

describe("one step, at most one call", () => {
  it("Start on a power campaign, then one step dials her next lead through the Preview card's Call (the admission at the dial, the list's evidence)", async () => {
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"]]);
    const cmp = await powerCampaign(listId);
    const a = await agent();
    expect(await start(a, cmp)).toMatchObject({ state: "running", campaignId: cmp, calls: 0, gapSeconds: 5, reason: null });
    const d = await dialled(a);
    expect(d.power).toMatchObject({ state: "running", calls: 1 });
    const [att] = await attempts();
    expect(att).toMatchObject({ source: "list", campaignId: cmp, toE164: CALLER, interactionId: d.interactionId, agentSessionId: a.agentSessionId });
    expect((await leadRow(att.sourceRef!))).toMatchObject({ name: "Kate", state: "previewing", claimedBy: a.userId });
    const rows = await admissionRows();
    expect(rows.map(r => [r.phase, r.verdict])).toEqual([["decision", "admitted"]]);
    expect((rows[0].evidence as { list: { leadId: string } }).list.leadId).toBe(att.sourceRef);
    // Asked again before anything happened (her join token unused): she is on a call, nothing more is dialled.
    expect(await next(a)).toMatchObject({ status: "refused", reason: "on_call", power: { state: "running" } });
    expect(await attempts()).toHaveLength(1);
  });

  it("the countdown's start names her next lead and holds it; Skip this lead names the next; the run out dials the one named", async () => {
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"], ["Lee", "0841234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    const named = await nextPowerCall(worker.engine, { ...a, dial: false });
    expect(named).toMatchObject({ status: "ready", lead: { name: "Kate" }, power: { state: "running", calls: 0 } });
    expect(await nextPowerCall(worker.engine, { ...a, dial: false })).toMatchObject({ status: "ready", lead: { name: "Kate" } }); // asked again: the same
    expect(await attempts()).toEqual([]);
    expect(await skipLead({ userId: a.userId, tenantId: "tnt_tx", leadId: (named as { lead: { id: string } }).lead.id })).toEqual({ status: "skipped" });
    expect(await nextPowerCall(worker.engine, { ...a, dial: false })).toMatchObject({ status: "ready", lead: { name: "Sam" } });
    expect((await dialled(a)).to).toBe("+27 83 123 4567");
  });

  it("two tabs asking at once dial one call between them", async () => {
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"], ["Lee", "0841234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    const [one, two] = await Promise.all([next(a), next(a)]);
    expect([one.status, two.status].sort()).toEqual(["dialling", "refused"]);
    expect([one, two].find(r => r.status === "refused")).toMatchObject({ reason: "on_call" });
    expect(await attempts()).toHaveLength(1);
    expect((await db.select().from(leads).where(eq(leads.state, "previewing")))).toHaveLength(1);
  });

  it("an inbound offer ringing for her refuses the step and dials nothing — and leaves the run running", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    ringing.on = true;
    expect(await next(a)).toMatchObject({ status: "refused", reason: "offer_ringing", power: { state: "running" } });
    expect(await attempts()).toEqual([]);
    expect(await db.select().from(leads).where(eq(leads.state, "previewing"))).toEqual([]);
    ringing.on = false;
    expect((await next(a)).status).toBe("dialling");
  });

  it("refused while she owes a wrap-up; after the wrap-up the next lead is dialled and the first takes its retry plan", async () => {
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    const first = await dialled(a);
    await answeredAndHungUp(a, first);
    expect(await next(a)).toMatchObject({ status: "refused", reason: "wrapup_owed" });
    expect(await attempts()).toHaveLength(1);
    expect(await wrap(a, first)).toMatchObject({ status: "recorded" });
    const second = await dialled(a);
    expect(second.power.calls).toBe(2);
    const [kate, sam] = await Promise.all([leadRow((await attempts())[0].sourceRef!), leadRow((await attempts())[1].sourceRef!)]);
    // Let go as Next lead does: the plan its attempt left — no retry rule matches "interested" here, so it is closed.
    expect(kate).toMatchObject({ state: "done", claimedBy: null, verdict: "close" });
    expect(sam).toMatchObject({ name: "Sam", state: "previewing", claimedBy: a.userId });
  });

  it("an unanswered call needs no wrap-up: busy, then the next lead", async () => {
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    await busy(a, await dialled(a));
    expect((await attempts())[0]).toMatchObject({ result: "busy", placement: "placed" });
    expect((await dialled(a)).to).toBe("+27 83 123 4567");
  });

  it("away (missed calls) pauses the run; a second tab's session ends the first's run; nothing is dialled either way", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const a = await agent();
    const cmp = await powerCampaign(listId);
    await start(a, cmp);
    await sql`UPDATE agent_sessions SET away_reason = 'missed-offers', away_since = clock_timestamp() WHERE id = ${a.agentSessionId}`;
    expect(await next(a)).toMatchObject({ status: "refused", reason: "not_available", power: { state: "paused", reason: "not_available" } });
    await sql`UPDATE agent_sessions SET away_reason = NULL, away_since = NULL WHERE id = ${a.agentSessionId}`;
    expect(await powerAction(worker.engine, { ...a, action: "resume" })).toMatchObject({ status: "ok", power: { state: "running" } });
    const tab2 = { userId: a.userId, ...await claimSession(worker.engine, a.userId, null) };
    expect(await next(a)).toMatchObject({ status: "refused", reason: "session_gone", power: { state: "stopped", reason: "session_gone" } });
    expect(await runOf(a)).toMatchObject({ state: "stopped", reason: "session_gone", endedAt: expect.any(Date) });
    expect(await next(tab2)).toMatchObject({ status: "refused", reason: "not_running", power: null });
    expect(await attempts()).toEqual([]);
  });
});

describe("Pause, Stop, and the run's life", () => {
  it("Pause during a call: no next call after its wrap-up; Resume, and the next one is dialled", async () => {
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    const first = await dialled(a);
    expect(await powerAction(worker.engine, { ...a, action: "pause" })).toMatchObject({ status: "ok", power: { state: "paused", reason: "paused" } });
    await answeredAndHungUp(a, first);
    await wrap(a, first);
    expect(await next(a)).toMatchObject({ status: "refused", reason: "not_running", power: { state: "paused" } });
    expect(await attempts()).toHaveLength(1);
    await powerAction(worker.engine, { ...a, action: "resume" });
    expect((await next(a)).status).toBe("dialling");
  });

  it("Stop ends the run and lets go of the lead she holds; the status read says stopped for a minute", async () => {
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    const first = await dialled(a);
    await busy(a, first);
    const kate = (await attempts())[0].sourceRef!;
    expect((await leadRow(kate)).state).toBe("previewing");
    expect(await powerAction(worker.engine, { ...a, action: "stop" })).toMatchObject({ status: "ok", power: { state: "stopped", reason: "stopped" } });
    expect((await leadRow(kate)).claimedBy).toBeNull();
    expect(await next(a)).toMatchObject({ status: "refused", reason: "not_running" });
    auth.token = (await createSession(db, a.userId, {})).token;
    const read = await statusRoute.GET(new Request(`${base}/api/agent/status?agentSessionId=${a.agentSessionId}&generation=${a.generation}`));
    expect((await read.json()).power).toMatchObject({ state: "stopped", reason: "stopped", calls: 1 });
  });

  it("an engine restart pauses every running run — never running after it", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    expect(await pausePowerRunsAtBoot(worker.engine)).toBe(1);
    expect(await runOf(a)).toMatchObject({ state: "paused", reason: "engine_restarted" });
    expect(await next(a)).toMatchObject({ status: "refused", reason: "not_running" });
  });

  it("Start is refused on a preview campaign, a paused one, and a second time while running", async () => {
    const l1 = await readyList([["Kate", "0821234567"]]), l2 = await readyList([["Sam", "0831234567"]]), l3 = await readyList([["Lee", "0841234567"]]);
    const a = await agent();
    expect(await powerAction(worker.engine, { ...a, action: "start", campaignId: await powerCampaign(l1, { mode: "preview" }) }))
      .toMatchObject({ status: "refused", reason: "campaign_not_power" });
    expect(await powerAction(worker.engine, { ...a, action: "start", campaignId: await powerCampaign(l2, { state: "paused" }) }))
      .toMatchObject({ status: "refused", reason: "campaign_not_active" });
    const cmp = await powerCampaign(l3);
    await start(a, cmp);
    expect(await powerAction(worker.engine, { ...a, action: "start", campaignId: cmp })).toMatchObject({ status: "refused", reason: "already_running" });
  });

  it("a crash inside the step (after the claim, before the dial commits) leaves the lead undialled and unclaimed — the decision rolled back whole", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    const leadsEngine = await import("@/lib/engine/leads");
    const spy = vi.spyOn(leadsEngine, "dialLeadIn").mockRejectedValueOnce(new Error("worker killed"));
    await expect(next(a)).rejects.toThrow();
    spy.mockRestore();
    expect(await attempts()).toEqual([]);
    expect((await db.select().from(leads))[0]).toMatchObject({ state: "new", claimedBy: null });
  });
});

describe("refused leads, caps and the fence", () => {
  it(`${POWER_TRIES} leads the admission refuses in a row: each let go behind the rest, then the run pauses no_lead_now — nothing dialled`, async () => {
    const rows: [string, string][] = Array.from({ length: POWER_TRIES + 2 }, (_, i) => [`P${i}`, `08212${String(10000 + i)}`]);
    await customers(rows.map(r => `+27${r[1].slice(1)}`));
    const listId = await readyList(rows);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    // Every number on the do-not-call list after the load.
    for (const l of await db.select().from(leadNumbers))
      await sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source) VALUES (${"sup_" + l.id.slice(4)}, 'tnt_tx', 'client', 'cli_tx', ${l.e164}, 'objection')`;
    expect(await next(a)).toMatchObject({ status: "refused", reason: "no_lead_now", power: { state: "paused", reason: "no_lead_now" } });
    expect(await attempts()).toEqual([]);
    const refused = await admissionRows();
    expect(refused).toHaveLength(POWER_TRIES);
    expect(refused.every(r => r.verdict === "refused" && r.reasons.includes("suppressed"))).toBe(true);
    const all = await db.select().from(leads);
    expect(all.filter(l => l.state === "previewing")).toEqual([]);
    expect(all.filter(l => l.skips === 1)).toHaveLength(POWER_TRIES);
  });

  it("a lead refused for its own reason is skipped and the next one dialled in the same step", async () => {
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    await sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source) VALUES ('sup_katexxxxxxxxxxxx', 'tnt_tx', 'client', 'cli_tx', ${CALLER}, 'objection')`;
    const d = await dialled(a);
    expect(d.to).toBe("+27 83 123 4567");
    expect((await admissionRows()).map(r => r.verdict)).toEqual(["refused", "admitted"]);
  });

  it("review F4 I2: three agents power dialling one client are each dialled — the live-call limit is, by default, the agents signed in", async () => {
    await customers(["+27841234567"]);
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"], ["Lee", "0841234567"]]);
    const cmp = await powerCampaign(listId);
    const [a, b, c] = [await agent(), await agent("bea@example.com"), await agent("cat@example.com")];
    for (const who of [a, b, c]) await start(who, cmp);
    for (const who of [a, b, c]) {
      const d = await dialled(who);
      await agentJoins(who, d.joinToken);
    }
    expect((await attempts()).map(x => x.placement)).toEqual(["pending", "pending", "pending"]);
    expect((await admissionRows()).every(r => r.verdict === "admitted")).toBe(true);
  });

  it("review F4 I2: a full slot is a moment's wait, not a pause — the run keeps running, her lead is kept, and it is dialled once a line frees", async () => {
    await customers(["+27841234567"]);
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"], ["Lee", "0841234567"]]);
    const cmp = await powerCampaign(listId);
    const [a, b, c] = [await agent(), await agent("bea@example.com"), await agent("cat@example.com")];
    const set = await setLimits({ userId: "usr_adminxxxxxxxxxxx", req: new Request("http://cape.test/api/admin/calling") }, "tnt_tx",
      { clientId: "cli_tx", liveCalls: 2, dialsPerDay: 1000, budgetUsdPerDay: 50 });
    expect(set.status).toBe("ok");
    for (const who of [a, b, c]) await start(who, cmp);
    const calls: PowerDial[] = [];
    for (const who of [a, b]) {
      const d = await dialled(who);
      await agentJoins(who, d.joinToken);
      // One origination a second on the profile (RSV-12): the earlier dispatch's second is made over first, as
      // `callbacks.int.test.ts` does, so the second dispatch is not refused its rate token (pacing is reservations.int's RSV-12).
      await sql`UPDATE reservations SET window_start = window_start - interval '2 seconds' WHERE class = 'cps-token'`;
      await dispatch();
      expect(originates()).toHaveLength(calls.length + 1);
      calls.push(d);
    }
    const third = await next(c);
    expect(third).toMatchObject({ status: "refused", reason: "slot_full", power: { state: "running", reason: null } });
    expect(await attempts()).toHaveLength(2);
    const [held] = await db.select().from(leads).where(eq(leads.claimedBy, c.userId));
    expect(held).toMatchObject({ name: "Lee", state: "previewing", skips: 0 });
    // Bea's call ends (busy): the next step dials the same lead.
    const beaSid = originates()[1].callSid!;
    await deliver([status(beaSid, "ringing", SECOND), status(beaSid, "busy", SECOND, { SipHangupCause: "486" })]);
    await sql`UPDATE interactions SET state = 'closed', closed_at = clock_timestamp() WHERE id = ${calls[1].interactionId}`;
    expect(await dialled(c)).toMatchObject({ to: "+27 84 123 4567" });
  });

  it("review F4 I2: the dials a day and the day's budget are the client's own, from Settings → Calling — reaching either pauses the run", async () => {
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"]]);
    const a = await agent();
    const admin = { userId: "usr_adminxxxxxxxxxxx", req: new Request("http://cape.test/api/admin/calling") };
    await setLimits(admin, "tnt_tx", { clientId: "cli_tx", liveCalls: null, dialsPerDay: 1, budgetUsdPerDay: 50 });
    await start(a, await powerCampaign(listId));
    const d = await dialled(a);
    await busy(a, d);
    expect(await next(a)).toMatchObject({ status: "refused", reason: "cap_reached", detail: "daily_limit", power: { state: "paused" } });
    await setLimits(admin, "tnt_tx", { clientId: "cli_tx", liveCalls: null, dialsPerDay: 1000, budgetUsdPerDay: 1 });
    expect((await sql`SELECT cap::float8 AS cap FROM reservation_scopes WHERE class = 'spend' AND scope_key = 'client:cli_tx'`)[0].cap).toBe(1);
    await powerAction(worker.engine, { ...a, action: "resume" });
    expect(await next(a)).toMatchObject({ status: "refused", reason: "budget_reached", detail: "budget" });
    expect(await sql`SELECT action, subject FROM access_log WHERE action = 'admin.calling.limits'`).toEqual([
      { action: "admin.calling.limits", subject: "client:cli_tx" }, { action: "admin.calling.limits", subject: "client:cli_tx" }]);
  });

  it("the client's daily budget (D11) pauses the run budget_reached, the lead back as it was", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    await sql`DELETE FROM call_rates WHERE source = 'test'`; // priced at the ceiling: 2 h of it is more than the day's USD 25
    expect(await next(a)).toMatchObject({ status: "refused", reason: "budget_reached", detail: "budget", power: { state: "paused", reason: "budget_reached" } });
    expect(await attempts()).toEqual([]);
    expect((await db.select().from(leads))[0]).toMatchObject({ state: "new", claimedBy: null, skips: 0 });
  });

  it("do not call added between the step and the dispatch: refused at the fence, never sent; the next step tries the next lead", async () => {
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    const d = await dialled(a);
    await agentJoins(a, d.joinToken);
    await sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source) VALUES ('sup_beforefencexxxx', 'tnt_tx', 'tenant', 'tnt_tx', ${CALLER}, 'tenant-block')`;
    await dispatch();
    expect(originates()).toEqual([]);
    expect((await attempts())[0]).toMatchObject({ placement: "never-executed", result: "not-placed" });
    await sql`UPDATE interactions SET state = 'closed', closed_at = clock_timestamp() WHERE id = ${d.interactionId}`;
    const second = await dialled(a);
    expect(second.to).toBe("+27 83 123 4567");
    expect((await runOf(a)).state).toBe("running");
  });
});

describe("the console's routes", () => {
  it("start, next, pause and stop through their routes; a step's refusal is an answer (200, refused, its code and the run)", async () => {
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"]]);
    const cmp = await powerCampaign(listId);
    const a = await agent();
    auth.token = (await createSession(db, a.userId, {})).token;
    const ref = { agentSessionId: a.agentSessionId, generation: a.generation };
    const offered = await (await powerRoute.GET(new Request(`${base}/api/agent/power`))).json();
    expect(offered).toEqual({ power: null, campaigns: [{ id: cmp, name: expect.stringMatching(/^Renewals /), gapSeconds: 5 }] });
    const started = await powerRoute.POST(post("/api/agent/power", { ...ref, action: "start", campaignId: cmp }));
    expect([started.status, (await started.json()).power]).toEqual([200, expect.objectContaining({ state: "running", campaignName: expect.stringMatching(/^Renewals /) })]);
    const ok = await powerNextRoute.POST(post("/api/agent/power/next", ref));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ status: "dialling", joinToken: expect.any(String), to: "+27 82 123 4567", line: { label: "Telnyx line" },
      power: { calls: 1 } });
    const again = await powerNextRoute.POST(post("/api/agent/power/next", ref));
    expect([again.status, await again.json()]).toEqual([200, expect.objectContaining({ status: "refused", code: "on_call", power: expect.objectContaining({ state: "running" }) })]);
    expect((await (await powerRoute.GET(new Request(`${base}/api/agent/power`))).json()).power).toMatchObject({ state: "running", calls: 1 });
    const paused = await powerRoute.POST(post("/api/agent/power", { ...ref, action: "pause" }));
    expect((await paused.json()).power).toMatchObject({ state: "paused", reason: "paused" });
    const cross = await powerNextRoute.POST(new Request(`${base}/api/agent/power/next`, { method: "POST", headers: { origin: "https://evil.test", "content-type": "application/json" },
      body: JSON.stringify(ref) }));
    expect(cross.status).toBe(403);
  });
});

const { sweepOutbound } = await import("@/lib/engine/outbound");

/** Full review, outbound and compliance: the reviewer's proofs, folded in (review F4). */
describe("review F4: the reviewer's proofs", () => {
  it("RV-1 (M1): a power call never placed because her browser never joined pauses the run not_placed — it does not dial again", async () => {
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    const first = await dialled(a);
    // Her console never joins the room: past the join limit the sweep ends it never-executed `agent-not-joined`.
    await sql`UPDATE outbound_attempts SET created_at = created_at - interval '15 seconds' WHERE id = ${first.attemptId}`;
    await sweepOutbound(worker.engine);
    expect((await attempts())[0]).toMatchObject({ placement: "never-executed", result: "not-placed", resultDetail: "agent-not-joined" });
    const again = await next(a);
    expect(again).toMatchObject({ status: "refused", reason: "not_placed", detail: "agent-not-joined" });
    expect(await runOf(a)).toMatchObject({ state: "paused", reason: "not_placed" });
    expect(await attempts()).toHaveLength(1);
  });
});

const { putLink } = await import("@/lib/fennec/settings");
const { beforeLeadDial } = await import("@/lib/fennec/lookup");
const { fakeFennecPort, startFakeFennec } = await import("@/lib/test/fake-fennec");

/**
 * Review F4 C1 (D24 for every dial): a contact Fennec marks do-not-call is never dialled from a list, a campaign or power —
 * Fennec is asked just before each dial (never a 24 h cache), and the admission refuses a linked client's dial without an
 * answer from the last minute (`fennec_unchecked`): a Fennec that does not answer stops the dial.
 */
describe("review F4 C1: Fennec's do-not-call on list, campaign and power calls", () => {
  let fennec: Awaited<ReturnType<typeof startFakeFennec>>;
  beforeAll(async () => { fennec = await startFakeFennec(fakeFennecPort(), process.env.CAPE_FENNEC_SECRET!); });
  afterAll(async () => { await fennec.close(); });
  beforeEach(async () => {
    fennec.people.clear(); fennec.asked = []; fennec.down = false;
    await db.transaction(tx => putLink(tx, { tenantId: "tnt_tx", clientId: "cli_tx", enabled: true, orgId: "org_codefox_ai", userId: "usr_adminxxxxxxxxxxx" }));
  });
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  async function previewCall(who: Agent, leadId: string) {
    auth.token = (await createSession(db, who.userId, {})).token;
    const numberId = (await firstNumber(leadId)).id;
    const res = await leadCallRoute.POST(post(`/api/leads/${leadId}/call`, { agentSessionId: who.agentSessionId, generation: who.generation, numberId }), ctx(leadId));
    return { status: res.status, body: await res.json() };
  }

  it("Preview: Call asks Fennec first, and a contact Fennec marks do-not-call is refused — this client's entry, never dialled", async () => {
    fennec.people.set(CALLER, [{ contactId: "ct_kate", name: "Kate", doNotCall: true }]);
    const listId = await readyList([["Kate", "0821234567"]]);
    const a = await agent();
    const card = await claim(a, listId);
    const r = await previewCall(a, card.lead!.id);
    expect(r).toEqual({ status: 409, body: { code: "admission_refused", detail: "suppressed" } });
    expect(fennec.asked).toEqual([CALLER]);
    expect(await sql`SELECT scope, scope_id, source FROM suppression_entries WHERE e164 = ${CALLER}`).toEqual([{ scope: "client", scope_id: "cli_tx", source: "fennec" }]);
    expect(await attempts()).toEqual([]);
  });

  it("no answer from Fennec in the last minute refuses the dial (fennec_unchecked), from any path; asked again, it is admitted", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const a = await agent();
    const lead = (await claim(a, listId)).lead!;
    // Never asked: the engine's own Call (no route in front of it) is refused.
    await expect(call(a, lead.id)).rejects.toThrow("admission_refused:fennec_unchecked");
    // Asked 61 s ago: the same.
    await beforeLeadDial(lead.id, null);
    await sql`UPDATE contact_matches SET fetched_at = fetched_at - interval '61 seconds'`;
    await expect(call(a, lead.id)).rejects.toThrow("admission_refused:fennec_unchecked");
    const refused = await admissionRows();
    expect(refused.at(-1)).toMatchObject({ verdict: "refused", reasons: ["fennec_unchecked"], evidence: expect.objectContaining({ fennec: { answeredAt: expect.any(String) } }) });
    // Through the route: asked now, admitted.
    expect((await previewCall(a, lead.id)).body).toMatchObject({ status: "dialling" });
  });

  it("a do-not-call Fennec records after Cape's last answer is in force on the very next dial — no cached answer is trusted", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const a = await agent();
    const lead = (await claim(a, listId)).lead!;
    await beforeLeadDial(lead.id, null); // a fresh "nothing known" a moment ago
    fennec.people.set(CALLER, [{ contactId: "ct_kate", name: "Kate", doNotCall: true }]);
    expect(await previewCall(a, lead.id)).toEqual({ status: 409, body: { code: "admission_refused", detail: "suppressed" } });
    expect(fennec.asked).toEqual([CALLER, CALLER]);
  });

  it("Fennec down: the Preview call is refused, said in words; a power run pauses fennec_unreachable and dials nothing", async () => {
    fennec.down = true;
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"]]);
    const a = await agent();
    const lead = (await claim(a, listId)).lead!;
    expect(await previewCall(a, lead.id)).toEqual({ status: 409, body: { code: "admission_refused", detail: "fennec_unchecked" } });
    await sql`UPDATE leads SET state = 'new', claimed_by = NULL, claimed_at = NULL`;
    await start(a, await powerCampaign(listId));
    expect(await next(a)).toMatchObject({ status: "refused", reason: "fennec_unreachable", power: { state: "paused", reason: "fennec_unreachable" } });
    expect(await attempts()).toEqual([]);
    expect((await db.select().from(leads)).every(l => l.state === "new" && l.skips === 0)).toBe(true);
  });

  it("power: each lead is asked about before its decision — a Fennec do-not-call is let go and the next lead, asked in turn, is dialled", async () => {
    fennec.people.set(CALLER, [{ contactId: "ct_kate", name: "Kate", doNotCall: true }]);
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    // The countdown names Kate; at its end the step asks about her, she is refused, and Sam is kept, asked about and dialled.
    expect(await next(a)).toMatchObject({ status: "dialling" }); // no countdown here: the step claims Kate itself
    expect(new Set(fennec.asked)).toEqual(new Set([CALLER, SECOND]));
    expect((await admissionRows()).map(r => [r.toE164, r.verdict, r.reasons])).toEqual([[CALLER, "refused", ["suppressed"]], [SECOND, "admitted", []]]);
  });

  it("power: the lead the countdown named is asked about before the decision that dials it", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    expect(await nextPowerCall(worker.engine, { ...a, dial: false })).toMatchObject({ status: "ready", lead: { name: "Kate" } });
    expect(fennec.asked).toEqual([]);
    fennec.people.set(CALLER, [{ contactId: "ct_kate", name: "Kate", doNotCall: true }]); // marked during the countdown
    expect(await next(a)).toMatchObject({ status: "refused", reason: "no_lead_now" });
    expect(fennec.asked).toEqual([CALLER]);
    expect(await attempts()).toEqual([]);
  });
});

/** Full review, outbound minors M2, M3, M6, M7, M8 (review F4). */
describe("review F4: the power step's minors", () => {
  it("M2: a closed window pauses the run at the first refusal, outside_hours — no lead skipped, one admission row", async () => {
    await customers(["+27841234567"]);
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"], ["Lee", "0841234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    await sql`UPDATE calendar_days SET kind = 'closed', reason = 'stocktake'`;
    expect(await next(a)).toMatchObject({ status: "refused", reason: "outside_hours", detail: "outside_window", power: { state: "paused", reason: "outside_hours" } });
    expect(await admissionRows()).toHaveLength(1);
    expect((await db.select().from(leads)).map(l => [l.state, l.skips])).toEqual([["new", 0], ["new", 0], ["new", 0]]);
  });

  it("M3: a lead's planned number refused for itself (do not call on it alone) — its other active number is tried before the lead is let go", async () => {
    const listId = await readyList([["Kate", "0821234567", "0831234567"], ["Sam", "0841234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    await sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source) VALUES ('sup_katemobilexxxxx', 'tnt_tx', 'client', 'cli_tx', ${CALLER}, 'objection')`;
    const d = await dialled(a);
    expect(d.to).toBe("+27 83 123 4567");
    const [att] = await attempts();
    expect((await leadRow(att.sourceRef!)).name).toBe("Kate");
  });

  it("M6: the step never waits on a number another decision holds — that lead is let go (in_progress) and the next dialled", async () => {
    const listId = await readyList([["Kate", "0821234567"], ["Sam", "0831234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    let release!: () => void, locked!: () => void;
    const held = new Promise<void>(r => { locked = r; });
    const other = sql.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`dial:cli_tx:${CALLER}`}))`;
      locked();
      await new Promise<void>(r => { release = r; });
    });
    await held;
    try {
      const started = Date.now();
      const d = await dialled(a);
      expect(Date.now() - started).toBeLessThan(5000);
      expect(d.to).toBe("+27 83 123 4567");
    } finally { release(); await other; }
  });

  it("M7: two leads sharing one number are one person — a call to the first lead's other number is in progress for the second; the lifetime cap is the person's", async () => {
    await customers(["+27841234567"]);
    const first = await readyList([["Kate", "0841234567", "0821234567"]]);
    const second = await readyList([["Kate again", "0821234567"]]);
    const a = await agent(), b = await agent("bea@example.com");
    const cmp = await powerCampaign(first);
    await db.update(lists).set({ campaignId: cmp }).where(eq(lists.id, second));
    const [kate] = await db.select().from(leads).where(eq(leads.listId, first));
    const [again] = await db.select().from(leads).where(eq(leads.listId, second));
    await sql`UPDATE leads SET state = 'previewing', claimed_by = ${a.userId}, claimed_at = clock_timestamp() WHERE id = ${kate.id}`;
    await sql`UPDATE leads SET state = 'previewing', claimed_by = ${b.userId}, claimed_at = clock_timestamp() WHERE id = ${again.id}`;
    // Kate is rung on her first number (+27 84…): her second lead, on the number they share, is refused in_progress.
    await call(a, kate.id);
    await expect(call(b, again.id)).rejects.toThrow("admission_refused:in_progress");
    // Once that call is over, the shared person's lifetime counts both leads' calls.
    await sql`UPDATE outbound_attempts SET ended_at = clock_timestamp(), result = 'busy', placement = 'placed'`;
    await sql`UPDATE campaigns SET cap_lifetime = 1 WHERE id = ${cmp}`;
    await expect(call(b, again.id)).rejects.toThrow("admission_refused:lifetime_cap");
  });

  it("M8: an offer that starts ringing for her after the step's first read is seen inside the decision — nothing dialled", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const a = await agent();
    await start(a, await powerCampaign(listId));
    ringing.reads = [false, true];
    expect(await next(a)).toMatchObject({ status: "refused", reason: "offer_ringing", power: { state: "running" } });
    expect(await attempts()).toEqual([]);
  });
});
