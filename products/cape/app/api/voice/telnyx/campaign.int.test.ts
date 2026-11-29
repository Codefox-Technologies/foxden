import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { after } from "next/server";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { updateCalling } from "@/lib/admin/calling";
import { updateOutcomeSet } from "@/lib/campaigns/outcome-sets";

/**
 * Plan 03 P7, red first: a campaign's calls — preview dialling from its lists — against the stateful fake of the Telnyx API
 * (`lib/test/telnyx-world.ts`), every callback signed as Telnyx signs.
 *
 *  - **What a call carries**: the campaign, its ring time (the Participants create's `Timeout` and the ring clean-up), its
 *    outcome set's version, and its caller ID by the chain lead → list → campaign → line.
 *  - **When the lead is called again**: decided when each attempt ends — the retry rules for a system outcome, the wrap-up
 *    for an answered one — and held on the lead (`next_eligible_at`, the next number). An unknown placement holds the lead
 *    for a person (CB-24); a never-executed one changes nothing (ES-25).
 *  - **At the moment of dialling (R3)**: the campaign's state, its caps, the lead's next-eligible time and another call to
 *    the same person are admission rules — refused at the dial, and at the fence when the world changed in between, never
 *    sent and never counted (R1).
 *  - **Outcomes as data**: an opt-out outcome puts every number of the lead on the do-not-call list; a campaign's own set is
 *    the only one its wrap-up takes, in the version the call was dialled under.
 */
const saved = vi.hoisted(() => {
  const keep = { CAPE_VOICE_DRIVER: process.env.CAPE_VOICE_DRIVER, TELNYX_ACCOUNT_SID: process.env.TELNYX_ACCOUNT_SID };
  process.env.CAPE_VOICE_DRIVER = "telnyx";
  process.env.TELNYX_ACCOUNT_SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"; // = TX.account
  return keep;
});
const auth = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (auth.token ? { name, value: auth.token } : undefined), set: () => {} }),
}));
vi.mock("@/lib/voice/inbound", () => ({ planInboundCall: vi.fn(), planAgentJoin: vi.fn(), planMenuChoice: vi.fn(), reportInboundDelivery: vi.fn() }));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));

const { env } = await import("@/lib/config/env");
const { db, sql } = await import("@/lib/db/client");
const { users } = await import("@/lib/db/schema/auth");
const { callEvents, interactions, resources } = await import("@/lib/db/schema/engine");
const { callerNumbers, worklistItems } = await import("@/lib/db/schema/never-stranded");
const { commandSubmissions, commands } = await import("@/lib/db/schema/executor");
const { calendarDays, calendars } = await import("@/lib/db/schema/calendar");
const { callAdmissions, callbacks, outboundAttempts, outboundSettings, suppressionEntries } = await import("@/lib/db/schema/outbound");
const { leadNumbers, leads, lists } = await import("@/lib/db/schema/lists");
const { campaigns, outcomeSets, outcomeSetVersions } = await import("@/lib/db/schema/campaigns");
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
const { correlateInbox } = await import("@/lib/engine/observe");
const { configureOutbound, dialDecision, sweepOutbound } = await import("@/lib/engine/outbound");
const { dialLead } = await import("@/lib/engine/leads");
const { processLists } = await import("@/lib/lists/process");
const { preview, skipLead } = await import("@/lib/lists/preview");
const { releaseLead, setCampaignLists } = await import("@/lib/campaigns/admin");
const { dialCallback } = await import("@/lib/engine/callbacks");
const { callBack } = await import("@/lib/engine/worklist");
const { BUILTIN_OUTBOUND } = await import("@/lib/campaigns/builtin");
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
const outcomeSetRoute = await import("@/app/api/agent/outcome-set/route");
const { callDetail, listCalls } = await import("@/lib/calls/query");
const { callerHistory } = await import("@/lib/calls/caller-history");
type Callback = import("@/lib/test/telnyx-world").Callback;
type TelnyxWorld = import("@/lib/test/telnyx-world").TelnyxWorld;
type RetryRule = import("@/lib/campaigns/types").RetryRule;
type OutcomeSetDefinition = import("@/lib/campaigns/types").OutcomeSetDefinition;

const e = env();
const base = e.BASE_URL.replace(/\/$/, "");
const KEY = "cape-integration-test-telnyx-key";
const CALLER = "+27821234567", SECOND = "+27831234567";
const ADMIN = "usr_adminxxxxxxxxxxx";
const MIN = 60_000;
let world: TelnyxWorld;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: Awaited<ReturnType<typeof acquireExecutorLease>>; gate: InstanceType<typeof ExecutorGate> };
let credentials: ReturnType<typeof telnyxDeviceCredentials>;
const AGENT_JOIN_URL = `${e.BASE_URL}/api/voice/telnyx/agent-join`;

beforeAll(async () => { world = await startTelnyxWorld(); });
afterAll(async () => {
  await world.close();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
async function sastDate(days: number): Promise<string> {
  const [row] = await sql<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'Africa/Johannesburg') + ${days} * interval '1 day', 'YYYY-MM-DD') AS d`;
  return row.d;
}

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); world.reset();
  auth.token = undefined;
  const engine = await acquireEngineLease(testIdentity());
  const executor = await acquireExecutorLease(testIdentity(), engine, async () => false);
  worker = { engine, executor, gate: new ExecutorGate(executor) };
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
  await db.insert(numbers).values([{ id: "num_tx", e164: TX.number, tenantId: "tnt_tx", clientId: "cli_tx", label: "Telnyx line", driver: "telnyx" },
    { id: "num_tx2", e164: "+14123880002", tenantId: "tnt_tx", clientId: "cli_tx", label: "Campaign line", driver: "telnyx" },
    { id: "num_tx3", e164: "+14123880003", tenantId: "tnt_tx", clientId: "cli_tx", label: "List line", driver: "telnyx" },
    { id: "num_tx4", e164: "+14123880004", tenantId: "tnt_tx", clientId: "cli_tx", label: "Lead line", driver: "telnyx" }]);
  await db.insert(calendars).values({ id: "cal_tx", tenantId: "tnt_tx", name: "Codefox", timeZone: "Africa/Johannesburg",
    weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" });
  await db.insert(calendarDays).values({ id: "cdy_force", calendarId: "cal_tx", date: await sastDate(0), kind: "open", reason: "test" });
  await db.insert(users).values({ id: ADMIN, email: "admin@example.com", name: "Admin", role: "admin" });
  await knownCustomers("tnt_tx", "cli_tx", [CALLER, SECOND, "+27841234567"]);
});
afterEach(() => { configureOutbound({ on: false, selfDialE164: null }); world.release(); });

const api = () => telnyxApi({ apiKey: KEY, base: world.url });
const mutations = () => telnyxMutations(api(), TX.account, e.BASE_URL);
const originates = () => world.effects.filter(x => x.kind === "originate");
const attempts = async () => db.select().from(outboundAttempts).orderBy(outboundAttempts.createdAt);
const admissionRows = async () => db.select().from(callAdmissions).orderBy(callAdmissions.evaluatedAt);
const leadRow = async (id: string) => (await db.select().from(leads).where(eq(leads.id, id)))[0];
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(r => r.payload);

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
async function agent(email = "ann@example.com") {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name: email.split("@")[0], role: "member" });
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
  return { legId, mediaSessionId, callSid, conference };
}
async function dispatch() { await dispatchOriginations(worker.engine, worker.gate, mutations().originateIntoSession); }
let seq = 100;
function status(callSid: string, callStatus: string, to = CALLER, over: Record<string, string> = {}): Callback {
  return { route: "call-status", fields: { AccountSid: TX.account, CallSid: callSid, CallSidLegacy: callSid, CallStatus: callStatus, ConnectionId: TX.app,
    From: TX.number, To: to, Direction: "outbound-api", SequenceNumber: String(seq++), Timestamp: new Date().toISOString().replace("T", " "), ...over } };
}

let fileNo = 0;
async function readyList(rows: [string, string, string?][], o: { numberId?: string | null } = {}) {
  const id = `lst_${String(++fileNo).padStart(16, "0")}`, key = `lists/${id}.csv`;
  await mkdir(path.resolve(e.STORAGE_DIR, "lists"), { recursive: true });
  await writeFile(path.resolve(e.STORAGE_DIR, key), ["Name,Phone,Phone 2", ...rows.map(r => r.join(","))].join("\n"));
  await db.insert(lists).values({ id, tenantId: "tnt_tx", clientId: "cli_tx", name: `List ${fileNo}`, state: "queued", purpose: "service", dedupe: "list",
    numberId: o.numberId ?? null, mapping: { name: 0, phones: [{ column: 1, label: "Mobile" }, { column: 2, label: "Office" }] }, fileName: "l.csv", fileFormat: "csv",
    fileBytes: 1, fileSha256: "x", storageKey: key, headers: ["Name", "Phone", "Phone 2"], createdBy: ADMIN, mappedBy: ADMIN, mappedAt: new Date() });
  await processLists({ storageDir: e.STORAGE_DIR, workerId: "t" });
  expect((await db.select().from(lists).where(eq(lists.id, id)))[0].state).toBe("ready");
  return id;
}
const RULES: RetryRule[] = [
  { outcomes: ["busy"], numberKinds: null, delaysMinutes: [15, 60], cap: 3, advance: false },
  { outcomes: ["no-answer", "cancelled-by-us"], numberKinds: null, delaysMinutes: [120], cap: 3, advance: true },
  { outcomes: ["call_back_later", "left_voicemail", "thinking"], numberKinds: null, delaysMinutes: [1440], cap: 2, advance: false },
];
let campaignNo = 0;
async function campaignOf(listId: string, over: Partial<typeof campaigns.$inferInsert> = {}) {
  const id = `cmp_${String(++campaignNo).padStart(16, "0")}`;
  await db.insert(campaigns).values({ id, tenantId: "tnt_tx", clientId: "cli_tx", name: `Campaign ${campaignNo}`, state: "active", purpose: "service",
    windowProfile: "line-hours", ringSeconds: 20, outcomeSetId: BUILTIN_OUTBOUND.id, retryRules: RULES, capLifetime: 6, capDaily: 4, capRolling24h: 4,
    createdBy: ADMIN, updatedBy: ADMIN, activatedAt: new Date(), ...over });
  await db.update(lists).set({ campaignId: id }).where(eq(lists.id, listId));
  return id;
}
const claim = (who: { userId: string }) => preview({ userId: who.userId, tenantId: "tnt_tx", claim: true, listId: null, meta: { ip: null, userAgent: null } });
const numberOf = async (leadId: string, e164 = CALLER) => (await db.select().from(leadNumbers).where(and(eq(leadNumbers.leadId, leadId), eq(leadNumbers.e164, e164))))[0];
type Dialling = Extract<Awaited<ReturnType<typeof dialLead>>, { status: "dialling" }>;
async function call(who: Agent, leadId: string, e164 = CALLER): Promise<Dialling> {
  const r = await dialLead(worker.engine, { ...who, leadId, numberId: (await numberOf(leadId, e164)).id });
  if (r.status !== "dialling") throw new Error(`${r.reason}:${"detail" in r ? r.detail ?? "" : ""}`);
  return r;
}
/** Dialled, her join confirmed, sent: the customer's leg and its CallSid. */
async function placed(who: Agent, leadId: string, e164 = CALLER) {
  const dial = await call(who, leadId, e164);
  const room = await agentJoins(who, dial.joinToken);
  await dispatch();
  return { dial, room, customerSid: originates().at(-1)?.callSid ?? null };
}
async function answeredAndOver(who: Agent, leadId: string, e164 = CALLER) {
  const p = await placed(who, leadId, e164);
  const answeredAt = new Date(Date.now() - 2000).toISOString();
  await deliver([status(p.customerSid!, "ringing", e164), status(p.customerSid!, "in-progress", e164, { AnsweredTime: answeredAt })]);
  await hangUp(worker.engine, { ...who, interactionId: p.dial.interactionId });
  await deliver([status(p.customerSid!, "completed", e164, { AnsweredTime: answeredAt })]);
  return p;
}
/** The Preview card's past calls, as the agent holding the lead sees them. */
async function attemptsOnCard(userId: string, leadId: string) {
  const card = await preview({ userId, tenantId: "tnt_tx", claim: false, listId: null, meta: { ip: null, userAgent: null } });
  expect(card.lead?.id).toBe(leadId);
  return card.lead!.attempts;
}
async function customSet(definition: OutcomeSetDefinition, id = "ocs_renewalsxxxxxxxx") {
  await db.insert(outcomeSets).values({ id, tenantId: "tnt_tx", name: "Renewals", direction: "outbound", version: 1, definition, createdBy: ADMIN, updatedBy: ADMIN });
  await db.insert(outcomeSetVersions).values({ setId: id, version: 1, name: "Renewals", definition, createdBy: ADMIN });
  return id;
}
const f = (o: Partial<Record<"humanAnswered" | "contact" | "success" | "optOut" | "terminal" | "callback" | "machine", boolean>>) =>
  ({ humanAnswered: false, contact: false, success: false, optOut: false, terminal: false, callback: false, machine: false, ...o });
const RENEWALS: OutcomeSetDefinition = { groups: [{ code: "reached", label: "Reached", outcomes: [
  { code: "renewed", label: "Renewed", description: "They renewed", category: "sale", hotkey: "1", flags: f({ humanAnswered: true, contact: true, success: true, terminal: true }) },
  { code: "thinking", label: "Thinking it over", description: null, category: "reached", hotkey: "2", flags: f({ humanAnswered: true, contact: true }) },
  { code: "remove_me", label: "Remove me", description: null, category: "reached", hotkey: "3", flags: f({ humanAnswered: true, contact: true, optOut: true, terminal: true }) }] }] };

describe("what a campaign call carries", () => {
  it("the campaign, its ring time and its outcome set's version on the attempt; the Participants create's Timeout is the ring time", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const campaignId = await campaignOf(listId, { ringSeconds: 15 });
    const a = await agent();
    const lead = (await claim(a)).lead!;
    expect(lead.campaign).toMatchObject({ id: campaignId, name: "Campaign 1", ringSeconds: 15, nextNumberId: null, nextEligibleAt: null });
    const { dial } = await placed(a, lead.id);
    expect((await attempts())[0]).toMatchObject({ campaignId, ringSeconds: 15, outcomeSetId: BUILTIN_OUTBOUND.id, outcomeSetVersion: 1, source: "list", sourceRef: lead.id });
    expect(originates()).toHaveLength(1);
    expect(originates()[0].form.get("Timeout")).toBe("15");
    for (const r of await admissionRows()) expect(r.evidence).toMatchObject({ campaign: { campaignId, caps: { lifetime: 6, daily: 4, rolling24h: 4 } } });
    expect(dial.status).toBe("dialling");
  });

  it("the caller ID chain: the lead's own, else the list's, else the campaign's, else the line", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const campaignId = await campaignOf(listId, { numberId: "num_tx2" });
    const a = await agent();
    const lead = (await claim(a)).lead!;
    const fromOf = async () => {
      const d = await call(a, lead.id);
      await hangUp(worker.engine, { ...a, interactionId: d.interactionId });
      return (await attempts()).at(-1)!.fromNumberId;
    };
    expect(await fromOf()).toBe("num_tx2");
    await db.update(lists).set({ numberId: "num_tx3" }).where(eq(lists.id, listId));
    expect(await fromOf()).toBe("num_tx3");
    await db.update(leads).set({ callerNumberId: "num_tx4" }).where(eq(leads.id, lead.id));
    expect(await fromOf()).toBe("num_tx4");
    await db.update(leads).set({ callerNumberId: null }).where(eq(leads.id, lead.id));
    await db.update(lists).set({ numberId: null }).where(eq(lists.id, listId));
    await db.update(campaigns).set({ numberId: null }).where(eq(campaigns.id, campaignId));
    expect(await fromOf()).toBe("num_tx");
  });

  it("the ring clean-up follows the attempt's own ring time (15 s + 15 s, not 25 + 15)", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    await campaignOf(listId, { ringSeconds: 15 });
    const a = await agent();
    const lead = (await claim(a)).lead!;
    const { customerSid } = await placed(a, lead.id);
    await deliver([status(customerSid!, "ringing")]);
    await sql`UPDATE outbound_attempts SET dispatched_at = dispatched_at - interval '31 seconds', dial_committed_at = dial_committed_at - interval '31 seconds'`;
    await sweepOutbound(worker.engine);
    expect(await events("outbound.ring_cleanup")).toEqual([expect.objectContaining({ ringSeconds: 15 })]);
  });
});

describe("when the lead is called again", () => {
  it("busy: the retry is planned at the call's end + the rule's first delay, on the same number; Try again is refused until then; Next lead rests it; due, it is offered and called", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    await campaignOf(listId);
    const a = await agent();
    const lead = (await claim(a)).lead!;
    const { customerSid } = await placed(a, lead.id);
    await deliver([status(customerSid!, "ringing"), status(customerSid!, "busy", CALLER, { SipHangupCause: "486" })]);
    const [att] = await attempts();
    expect(att).toMatchObject({ result: "busy", placement: "placed" });
    const row = await leadRow(lead.id);
    expect(row).toMatchObject({ state: "previewing", verdict: "retry", verdictAttemptId: att.id, nextNumberId: (await numberOf(lead.id)).id });
    expect(row.nextEligibleAt!.getTime()).toBe(att.endedAt!.getTime() + 15 * MIN);
    expect(await events("lead.retry_planned")).toEqual([expect.objectContaining({ leadId: lead.id, attemptId: att.id, rule: 0, matched: 1 })]);
    // Try again now: refused at the dial with the rule's words, nothing written but the refused row.
    expect(await dialLead(worker.engine, { ...a, leadId: lead.id, numberId: (await numberOf(lead.id)).id }))
      .toEqual({ status: "refused", reason: "admission_refused", detail: "not_yet_eligible" });
    expect(await attempts()).toHaveLength(1);
    expect((await admissionRows()).at(-1)).toMatchObject({ verdict: "refused", reasons: ["not_yet_eligible"] });
    expect(await skipLead({ userId: a.userId, tenantId: "tnt_tx", leadId: lead.id })).toEqual({ status: "closed" });
    expect(await leadRow(lead.id)).toMatchObject({ state: "resting", claimedBy: null });
    expect(await claim(a)).toMatchObject({ lead: null, empty: "list_done" });
    await db.update(leads).set({ nextEligibleAt: new Date(Date.now() - 1000) }).where(eq(leads.id, lead.id));
    const again = (await claim(a)).lead!;
    expect(again).toMatchObject({ id: lead.id, campaign: { nextNumberId: (await numberOf(lead.id)).id } });
    await call(a, lead.id);
    expect(await attempts()).toHaveLength(2);
  });

  it("an unknown placement holds the lead for a person (CB-24): never retried by itself, Try again refused, Next lead blocks it, the card never offers it; a release by a person frees it", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const cmp = await campaignOf(listId);
    const a = await agent();
    const lead = (await claim(a)).lead!;
    world.mode.originate = "applied-5xx";
    const { dial, room } = await placed(a, lead.id);
    world.mode = {};
    expect((await attempts())[0]).toMatchObject({ placement: "unknown", result: null, endedAt: null });
    await hangUp(worker.engine, { ...a, interactionId: dial.interactionId });
    await deliver([{ route: "conference-status", fields: conferenceEvent("conference-end", { FriendlyName: room.mediaSessionId, ConferenceSid: room.conference,
      SequenceNumber: "50" }) }]);
    expect(await leadRow(lead.id)).toMatchObject({ state: "previewing", verdict: "held", verdictReason: "unresolved" });
    expect(await dialLead(worker.engine, { ...a, leadId: lead.id, numberId: (await numberOf(lead.id)).id }))
      .toEqual({ status: "refused", reason: "admission_refused", detail: "lead_held" });
    // Review 8b-1 F2 (ruling I2): the admin tries to take the list out of the campaign (e.g. to move it), through the API
    // 8b-2 will call: refused, with the count.
    expect(await setCampaignLists(ACTOR, "tnt_tx", cmp, { version: 1, listIds: [] })).toMatchObject({ status: "conflict", code: "leads_in_flight", inFlight: 1 });
    expect((await db.select().from(lists).where(eq(lists.id, listId)))[0].campaignId).toBe(cmp);
    // Forced out by hand, the lead's own hold still refuses the call; then put back, as it was.
    await db.update(lists).set({ campaignId: null }).where(eq(lists.id, listId));
    expect(await dialLead(worker.engine, { ...a, leadId: lead.id, numberId: (await numberOf(lead.id)).id }))
      .toEqual({ status: "refused", reason: "admission_refused", detail: "lead_held" });
    await db.update(lists).set({ campaignId: cmp }).where(eq(lists.id, listId));
    expect(await skipLead({ userId: a.userId, tenantId: "tnt_tx", leadId: lead.id })).toEqual({ status: "closed" });
    expect(await leadRow(lead.id)).toMatchObject({ state: "blocked", claimedBy: null });
    expect(await claim(a)).toMatchObject({ lead: null });
    const released = await releaseLead({ userId: ADMIN, meta: { ip: null, userAgent: null } }, "tnt_tx", lead.id, "Checked: the call never went out.");
    expect(released).toMatchObject({ status: "ok" });
    expect(await leadRow(lead.id)).toMatchObject({ state: "resting", verdict: "retry", verdictReason: "released" });
    expect((await claim(a)).lead?.id).toBe(lead.id);
  });

  it("a never-executed attempt changes nothing (ES-25): Try again at once, not counted", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    await campaignOf(listId, { capLifetime: 1 });
    const a = await agent();
    const lead = (await claim(a)).lead!;
    const d = await call(a, lead.id);
    await hangUp(worker.engine, { ...a, interactionId: d.interactionId });
    expect((await attempts())[0]).toMatchObject({ placement: "never-executed" });
    expect(await leadRow(lead.id)).toMatchObject({ state: "previewing", verdict: null, nextEligibleAt: null });
    await call(a, lead.id); // the lifetime cap of 1 counted nothing
    expect(await attempts()).toHaveLength(2);
  });

  it("answered with no wrap-up yet: Next lead holds it; the wrap-up then plans the retry from the call's end", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    await campaignOf(listId);
    const a = await agent();
    const lead = (await claim(a)).lead!;
    const { dial } = await answeredAndOver(a, lead.id);
    await sql`UPDATE interactions SET state = 'closed', closed_at = COALESCE(closed_at, clock_timestamp()) WHERE id = ${dial.interactionId}`;
    expect(await leadRow(lead.id)).toMatchObject({ verdict: "held", verdictReason: "awaiting-disposition" });
    expect(await skipLead({ userId: a.userId, tenantId: "tnt_tx", leadId: lead.id })).toEqual({ status: "closed" });
    expect(await leadRow(lead.id)).toMatchObject({ state: "blocked" });
    expect(await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "call_back_later", note: null })).toMatchObject({ status: "recorded" });
    const [att] = await attempts();
    expect(att.disposition).toBe("call_back_later");
    const row = await leadRow(lead.id);
    expect(row).toMatchObject({ state: "resting", verdict: "retry" });
    expect(row.nextEligibleAt!.getTime()).toBe(att.endedAt!.getTime() + 1440 * MIN);
  });

  it("an outcome no rule matches closes the lead; a closed lead is never reopened by a correction", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    await campaignOf(listId);
    const a = await agent();
    const lead = (await claim(a)).lead!;
    const { dial } = await answeredAndOver(a, lead.id);
    await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "interested", note: null });
    expect(await leadRow(lead.id)).toMatchObject({ verdict: "close", verdictReason: "no-rule" });
    expect(await skipLead({ userId: a.userId, tenantId: "tnt_tx", leadId: lead.id })).toEqual({ status: "closed" });
    expect(await leadRow(lead.id)).toMatchObject({ state: "done", closeReason: "no-rule" });
    await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "call_back_later", note: null });
    expect(await leadRow(lead.id)).toMatchObject({ state: "done", closeReason: "no-rule" });
  });

  it("number not in service: retired from the lead, and the next number is the one planned", async () => {
    const listId = await readyList([["Kate", "0821234567", "0831234567"]]);
    await campaignOf(listId);
    const a = await agent();
    const lead = (await claim(a)).lead!;
    const { customerSid } = await placed(a, lead.id);
    await deliver([status(customerSid!, "failed", CALLER, { SipHangupCause: "404" })]);
    expect(await numberOf(lead.id)).toMatchObject({ active: false, inactiveReason: "invalid_number" });
    const row = await leadRow(lead.id);
    expect(row).toMatchObject({ verdict: "retry", nextNumberId: (await numberOf(lead.id, SECOND)).id });
    expect(await events("lead.number_retired")).toEqual([expect.objectContaining({ leadId: lead.id, e164: CALLER })]);
  });
});

describe("at the moment of dialling (R3) — refused, never sent, never counted", () => {
  it("a campaign paused between the decision and the dispatch: refused at the fence, never-executed, the lead as it was", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const campaignId = await campaignOf(listId);
    const a = await agent();
    const lead = (await claim(a)).lead!;
    const dial = await call(a, lead.id);
    await agentJoins(a, dial.joinToken);
    await db.update(campaigns).set({ state: "paused" }).where(eq(campaigns.id, campaignId));
    await dispatch();
    expect(originates()).toEqual([]);
    const [cmd] = (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "participant.originate");
    expect(cmd.state).toBe("failed");
    expect(await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, cmd.id))).toEqual([]);
    expect((await attempts())[0]).toMatchObject({ placement: "never-executed", resultDetail: expect.stringContaining("campaign_not_active") });
    expect((await admissionRows()).map(r => [r.phase, r.verdict, r.reasons[0] ?? null])).toEqual([["decision", "admitted", null], ["decision", "admitted", null],
      ["fence", "refused", "campaign_not_active"]]);
    expect(await leadRow(lead.id)).toMatchObject({ verdict: null, nextEligibleAt: null });
    // And a paused campaign's lists are offered to nobody.
    expect(await skipLead({ userId: a.userId, tenantId: "tnt_tx", leadId: lead.id })).toEqual({ status: "skipped" });
    expect(await claim(a)).toMatchObject({ lead: null, lists: [] });
  });

  it("another call to the same person committed between the decision and the dispatch: refused at the fence (in progress, the daily cap)", async () => {
    // Review fixes: the dial pad's call goes to the lead's OTHER number — one to the same number is now refused at
    // its own dial (an open call to the number refuses every kind of call), so only a campaign's person-wide count can see it.
    const listId = await readyList([["Kate", "0821234567", "0831234567"]]);
    await campaignOf(listId, { capDaily: 1 });
    const a = await agent(), b = await agent("bea@example.com");
    const lead = (await claim(a)).lead!;
    const dial = await call(a, lead.id);
    await agentJoins(a, dial.joinToken);
    expect(await dialDecision(worker.engine, { ...b, to: "0831234567", purpose: "service", source: "dialpad" })).toMatchObject({ status: "dialling" });
    await dispatch();
    expect(originates()).toEqual([]);
    const fence = (await admissionRows()).find(r => r.phase === "fence")!;
    expect(fence).toMatchObject({ verdict: "refused" });
    expect(fence.reasons).toEqual(expect.arrayContaining(["in_progress", "daily_cap"]));
    expect((await attempts()).find(x => x.source === "list")).toMatchObject({ placement: "never-executed" });
  });

  it("the daily cap counts the client's every call to the person: a call from the dial pad today refuses the campaign's at the dial, and the card says so", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    await campaignOf(listId, { capDaily: 1 });
    const a = await agent(), b = await agent("bea@example.com");
    const d = await dialDecision(worker.engine, { ...b, to: "0821234567", purpose: "service", source: "dialpad" });
    if (d.status !== "dialling") throw new Error(d.reason);
    const room = await agentJoins(b, d.joinToken);
    await dispatch();
    await deliver([status(originates().at(-1)!.callSid!, "busy", CALLER, { SipHangupCause: "486" })]);
    void room;
    const lead = (await claim(a)).lead!;
    expect(lead.numbers[0].admission).toEqual({ verdict: "refused", reasons: ["daily_cap"] });
    expect(await dialLead(worker.engine, { ...a, leadId: lead.id, numberId: lead.numbers[0].id })).toEqual({ status: "refused", reason: "admission_refused", detail: "daily_cap" });
  });
});

describe("outcomes as data", () => {
  it("an opt-out outcome (the built-in Do not call): every number of the lead on the do-not-call list in the wrap-up's decision; the lead closes; the log names the set, its version and the flags", async () => {
    const listId = await readyList([["Kate", "0821234567", "0831234567"]]);
    await campaignOf(listId);
    const a = await agent();
    const lead = (await claim(a)).lead!;
    const { dial } = await answeredAndOver(a, lead.id);
    expect(await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "do_not_call", note: null })).toMatchObject({ status: "recorded" });
    const entries = await db.select().from(suppressionEntries).orderBy(suppressionEntries.e164);
    expect(entries.map(x => [x.e164, x.scope, x.scopeId, x.source, x.interactionId])).toEqual([[CALLER, "client", "cli_tx", "objection", dial.interactionId],
      [SECOND, "client", "cli_tx", "objection", dial.interactionId]]);
    expect((await events("wrapup.recorded"))[0]).toMatchObject({ outcome: "do_not_call", outcomeSet: "outbound-p2", outcomeSetId: BUILTIN_OUTBOUND.id, outcomeSetVersion: 1,
      group: "connected", flags: { optOut: true, terminal: true } });
    expect(await leadRow(lead.id)).toMatchObject({ verdict: "close", verdictReason: "opted-out" });
    expect(await skipLead({ userId: a.userId, tenantId: "tnt_tx", leadId: lead.id })).toEqual({ status: "closed" });
    expect(await leadRow(lead.id)).toMatchObject({ state: "done", closeReason: "opted-out" });
  });

  it("a campaign's own set: its outcomes are the wrap-up's, the built-in's are refused; the call keeps the version it was dialled under", async () => {
    const setId = await customSet(RENEWALS);
    const listId = await readyList([["Kate", "0821234567", "0831234567"]]);
    await campaignOf(listId, { outcomeSetId: setId });
    const a = await agent();
    auth.token = (await createSession(db, a.userId, {})).token;
    const lead = (await claim(a)).lead!;
    const { dial } = await answeredAndOver(a, lead.id);
    expect((await attempts())[0]).toMatchObject({ outcomeSetId: setId, outcomeSetVersion: 1 });
    // An edit after the dial makes version 2; the call's wrap-up is still version 1's.
    const v2: OutcomeSetDefinition = { groups: [{ ...RENEWALS.groups[0], outcomes: [...RENEWALS.groups[0].outcomes,
      { code: "later", label: "Later", description: null, category: "reached", hotkey: "4", flags: f({ humanAnswered: true }) }] }] };
    await db.insert(outcomeSetVersions).values({ setId, version: 2, name: "Renewals", definition: v2, createdBy: ADMIN });
    await db.update(outcomeSets).set({ version: 2, definition: v2 }).where(eq(outcomeSets.id, setId));
    const res = await outcomeSetRoute.GET(new Request(`${base}/api/agent/outcome-set?interactionId=${dial.interactionId}`));
    expect(res.status).toBe(200);
    expect((await res.json()).outcomeSet).toMatchObject({ id: setId, version: 1, builtin: null, name: "Renewals",
      groups: [{ code: "reached", outcomes: [{ code: "renewed" }, { code: "thinking" }, { code: "remove_me" }] }] });
    expect(await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "interested", note: null }))
      .toMatchObject({ status: "refused", reason: "wrong_outcome_set" });
    expect(await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "later", note: null }))
      .toMatchObject({ status: "refused", reason: "wrong_outcome_set" });
    // Its own set's outcomes, named with the set and version the console was shown (8b-2 review: a custom set needs them).
    const own = { outcomeSetId: setId, outcomeSetVersion: 1 };
    expect(await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "thinking", note: null, ...own })).toMatchObject({ status: "recorded" });
    expect((await events("wrapup.recorded"))[0]).toMatchObject({ outcome: "thinking", outcomeSetId: setId, outcomeSetVersion: 1, group: "reached" });
    expect(await leadRow(lead.id)).toMatchObject({ verdict: "retry" });
    // 8b-2: every screen that names the outcome says the set's own words, in the version the call was dialled under —
    // the calls list, call detail, caller history and the Preview card's past calls.
    const viewer = { id: ADMIN, role: "admin" };
    expect((await listCalls(viewer)).find(r => r.interactionId === dial.interactionId)).toMatchObject({ outcome: "thinking", outcomeLabel: "Thinking it over" });
    expect((await callDetail(viewer, dial.interactionId))?.call).toMatchObject({ outcome: "thinking", outcomeLabel: "Thinking it over" });
    expect((await callerHistory(viewer, dial.interactionId, { includeAnchor: true }))?.recent[0]).toMatchObject({ outcome: "thinking", outcomeLabel: "Thinking it over" });
    expect((await attemptsOnCard(a.userId, lead.id))[0]).toMatchObject({ outcome: "thinking", outcomeLabel: "Thinking it over" });
    // Its own opt-out (Bastian's mapping is data): a correction to "remove_me" suppresses every number and closes the lead.
    await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "remove_me", note: null, ...own });
    expect((await db.select().from(suppressionEntries)).map(x => x.e164).sort()).toEqual([CALLER, SECOND]);
    expect(await leadRow(lead.id)).toMatchObject({ verdict: "close", verdictReason: "opted-out" });
    // Not her call: the route says nothing.
    auth.token = (await createSession(db, (await agent("bea@example.com")).userId, {})).token;
    expect((await outcomeSetRoute.GET(new Request(`${base}/api/agent/outcome-set?interactionId=${dial.interactionId}`))).status).toBe(404);
  });

  it("0092: a call outside a campaign takes the set Settings → Calling names; that set can't be archived while it does; back to none, the built-in", async () => {
    const setId = await customSet(RENEWALS);
    const actor = { userId: ADMIN, req: new Request(base) };
    expect(await updateCalling(actor, "tnt_tx", { outcomeSetId: "ocs_nosuchsetxxxxxxx" })).toEqual({ status: "no_set" });
    expect(await updateCalling(actor, "tnt_tx", { outcomeSetId: setId })).toMatchObject({ status: "ok", settings: { outcomeSetId: setId } });
    const b = await agent("bea@example.com");
    const padCall = async (to: string) => {
      const d = await dialDecision(worker.engine, { ...b, to, purpose: "service", source: "dialpad" });
      if (d.status !== "dialling") throw new Error(d.reason);
      await agentJoins(b, d.joinToken);
      await dispatch();
      await deliver([status(originates().at(-1)!.callSid!, "busy", to, { SipHangupCause: "486" })]);
      return d.interactionId;
    };
    const first = await padCall("0821234567");
    expect((await attempts()).find(x => x.interactionId === first)).toMatchObject({ campaignId: null, outcomeSetId: setId, outcomeSetVersion: 1 });
    expect(await updateOutcomeSet({ userId: ADMIN, meta: { ip: null, userAgent: null } }, "tnt_tx", setId, { version: 1, archived: true }))
      .toEqual({ status: "conflict", code: "in_use" });
    expect(await updateCalling(actor, "tnt_tx", { outcomeSetId: null })).toMatchObject({ status: "ok", settings: { outcomeSetId: null } });
    const second = await padCall("0831234567");
    expect((await attempts()).find(x => x.interactionId === second)).toMatchObject({ outcomeSetId: BUILTIN_OUTBOUND.id, outcomeSetVersion: 1 });
  });
});

describe("review 8b-2: a wrap-up names the set the agent was shown", () => {
  // The reviewer's B1, to the orchestrator's ruling I1: a copy of the built-in keeps its codes and may change their meaning.
  const COPY: OutcomeSetDefinition = JSON.parse(JSON.stringify(BUILTIN_OUTBOUND.definition));
  const renamed = COPY.groups[0].outcomes.find(o => o.code === "not_interested")!;
  renamed.label = "Remove me from your list";
  renamed.flags = { ...renamed.flags, optOut: true, terminal: true };
  it("B1: an outcome picked from the built-in (\"2 Not interested\") is refused on a call whose own set means something else by that code — nothing is suppressed; the call's own set and version are recorded", async () => {
    const setId = await customSet(COPY, "ocs_copyofbuiltinxxx");
    const listId = await readyList([["Kate", "0821234567", "0831234567"]]);
    await campaignOf(listId, { outcomeSetId: setId });
    const a = await agent();
    const lead = (await claim(a)).lead!;
    const { dial } = await answeredAndOver(a, lead.id);
    const shown = { outcomeSetId: BUILTIN_OUTBOUND.id, outcomeSetVersion: BUILTIN_OUTBOUND.version };
    expect(await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "not_interested", note: null, ...shown }))
      .toMatchObject({ status: "refused", reason: "wrong_outcome_set", set: "outbound" });
    expect(await db.select().from(suppressionEntries)).toEqual([]);
    expect(await events("wrapup.recorded")).toEqual([]);
    // An older console sends no set at all: on a call whose own set isn't a built-in, that fails safe too (orchestrator).
    expect(await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "not_interested", note: null }))
      .toMatchObject({ status: "refused", reason: "wrong_outcome_set", set: "outbound" });
    expect(await db.select().from(suppressionEntries)).toEqual([]);
    // A later version of the call's own set is refused too; the version it was dialled under is taken.
    expect(await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "interested", note: null, outcomeSetId: setId, outcomeSetVersion: 2 }))
      .toMatchObject({ status: "refused", reason: "wrong_outcome_set" });
    expect(await wrapUp(worker.engine, { ...a, interactionId: dial.interactionId, outcome: "interested", note: null, outcomeSetId: setId, outcomeSetVersion: 1 }))
      .toMatchObject({ status: "recorded" });
    expect(await events("wrapup.recorded")).toEqual([expect.objectContaining({ outcome: "interested", outcomeSetId: setId, outcomeSetVersion: 1 })]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Review fixes: the independent review's proving tests (F1–F3; F2 to the orchestrator's ruling on I2) and the
// rulings that came with them. Each asserts the safe behaviour.
let fixtureNo = 0;
const fid = (prefix: string) => `${prefix}_${String(++fixtureNo).padStart(4, "0")}${"z".repeat(12)}`;
const ACTOR = { userId: ADMIN, meta: { ip: null, userAgent: null } };
/** A closed call in from CALLER: the interaction, its caller number. */
async function callIn(o: { outcome?: string; startedAt?: Date; closedAt?: Date } = {}) {
  const interactionId = fid("int");
  await db.insert(interactions).values({ id: interactionId, tenantId: "tnt_tx", clientId: "cli_tx", direction: "inbound", state: "closed", numberId: "num_tx",
    ...(o.outcome ? { outcome: o.outcome } : {}), ...(o.startedAt ? { startedAt: o.startedAt } : {}), closedAt: o.closedAt ?? new Date() });
  await db.insert(resources).values({ id: interactionId, kind: "interaction", conflictClass: "ordinary" });
  await db.insert(callerNumbers).values({ interactionId, tenantId: "tnt_tx", clientId: "cli_tx", startedAt: new Date(), numberClass: "presented", e164: CALLER });
  return interactionId;
}
/** A missed call from CALLER in the worklist. */
async function worklistItem() {
  const interactionId = await callIn({ outcome: "timed-out" }), itemId = fid("wli");
  await db.insert(worklistItems).values({ id: itemId, tenantId: "tnt_tx", clientId: "cli_tx", interactionId, numberId: "num_tx", kind: "missed", reason: "timed-out" });
  return itemId;
}
/** A team callback to CALLER, due now, booked on a call in. */
async function dueCallback(by: Agent) {
  const interactionId = await callIn({ startedAt: new Date(Date.now() - 3_600_000), closedAt: new Date(Date.now() - 3_500_000) }), id = fid("cbk");
  await db.insert(callbacks).values({ id, tenantId: "tnt_tx", clientId: "cli_tx", interactionId, e164: CALLER, numberId: "num_tx", purpose: "service", ownerKind: "team",
    ownerUserId: null, dueAt: new Date(Date.now() - 60_000), zone: "Africa/Johannesburg", zoneSource: "number", requested: false, createdBy: by.userId, state: "due",
    dueMarkedAt: new Date() });
  return id;
}

describe("review 8b-1: R1 — a second call to someone whose call is still open", () => {
  it("F1: a campaign call is ringing; another agent's dial-pad call to the same number is refused (ruling 5: any open attempt to the person refuses a new call)", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    await campaignOf(listId);
    const a = await agent(), b = await agent("bea@example.com");
    const lead = (await claim(a)).lead!;
    const p = await placed(a, lead.id);
    await deliver([status(p.customerSid!, "ringing")]);
    expect((await attempts())[0]).toMatchObject({ placement: "placed", endedAt: null });
    const second = await dialDecision(worker.engine, { ...b, to: "0821234567", purpose: "service", source: "dialpad" });
    if (second.status === "dialling") { await agentJoins(b, second.joinToken); await dispatch(); }
    // What happens: the second call is admitted at the dial, the join and the fence, and a second leg rings the same person.
    expect({ second: second.status, originates: originates().length }).toEqual({ second: "refused", originates: 1 });
  });

  it("I1: a campaign call is ringing; a call back, a worklist Call back and a lead on a list in no campaign, to the same number, are each refused at the dial", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    await campaignOf(listId);
    const plain = await readyList([["Kate (another file)", "0821234567"]]);
    const a = await agent(), b = await agent("bea@example.com");
    const lead = (await claim(a)).lead!;
    const p = await placed(a, lead.id);
    await deliver([status(p.customerSid!, "ringing")]);
    const refused = { status: "refused", reason: "admission_refused", detail: "in_progress" };
    expect(await dialCallback(worker.engine, { ...b, callbackId: await dueCallback(b) })).toEqual(refused);
    expect(await callBack(worker.engine, { ...b, itemId: await worklistItem() })).toEqual(refused);
    const other = (await claim(b)).lead!;
    expect(other.listId).toBe(plain);
    expect(other.numbers[0].admission).toEqual({ verdict: "refused", reasons: ["in_progress"] });
    expect(await dialLead(worker.engine, { ...b, leadId: other.id, numberId: (await numberOf(other.id)).id })).toEqual(refused);
    expect(originates()).toHaveLength(1);
  });

  it.each(["join", "fence"] as const)("I1: a dial-pad call admitted at the dial is refused at the %s when another call to the number is open by then", async phase => {
    const a = await agent(), b = await agent("bea@example.com");
    const first = await dialDecision(worker.engine, { ...b, to: "0821234567", purpose: "service", source: "dialpad" });
    if (first.status !== "dialling") throw new Error(first.reason);
    await agentJoins(b, first.joinToken);
    await dispatch();
    await deliver([status(originates()[0].callSid!, "ringing")]);
    // The world changes in between: B's call reads as over at A's dial, and open again after it.
    const over = (yes: boolean) => db.update(outboundAttempts).set(yes ? { endedAt: new Date(), result: "busy" } : { endedAt: null, result: null })
      .where(eq(outboundAttempts.id, first.attemptId));
    await over(true);
    const second = await dialDecision(worker.engine, { ...a, to: "0821234567", purpose: "service", source: "dialpad" });
    if (second.status !== "dialling") throw new Error(second.reason);
    if (phase === "join") await over(false);
    await agentJoins(a, second.joinToken);
    if (phase === "fence") await over(false);
    await dispatch();
    expect(originates()).toHaveLength(1);
    const last = (await admissionRows()).filter(r => r.attemptId === second.attemptId).at(-1)!;
    expect(last).toMatchObject({ phase: phase === "join" ? "decision" : "fence", verdict: "refused" });
    expect(last.reasons).toContain("in_progress");
  });

  it("I2: a list can't leave its campaign while a lead of it is on a call; once the call is over and the lead rests, it leaves and the lead is plain preview again", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const cmp = await campaignOf(listId);
    const a = await agent();
    const lead = (await claim(a)).lead!;
    const { customerSid } = await placed(a, lead.id);
    await deliver([status(customerSid!, "ringing")]);
    expect(await setCampaignLists(ACTOR, "tnt_tx", cmp, { version: 1, listIds: [] })).toMatchObject({ status: "conflict", code: "leads_in_flight", inFlight: 1 });
    await deliver([status(customerSid!, "busy", CALLER, { SipHangupCause: "486" })]);
    expect(await skipLead({ userId: a.userId, tenantId: "tnt_tx", leadId: lead.id })).toEqual({ status: "closed" });
    expect(await leadRow(lead.id)).toMatchObject({ state: "resting", verdict: "retry" });
    expect(await setCampaignLists(ACTOR, "tnt_tx", cmp, { version: 1, listIds: [] })).toMatchObject({ status: "ok" });
    expect(await leadRow(lead.id)).toMatchObject({ state: "new", verdict: null, verdictReason: null, nextEligibleAt: null, nextNumberId: null });
    expect((await claim(a)).lead?.id).toBe(lead.id);
  });
});

describe("review 8b-1: R3 — do-not-call at the campaign's scope", () => {
  it("F3: a campaign-scoped do-not-call entry for the number refuses that campaign's call (the schema allows scope 'campaign')", async () => {
    const listId = await readyList([["Kate", "0821234567"]]);
    const cmp = await campaignOf(listId);
    await sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source, reason) VALUES ('sup_reviewcampaign1', 'tnt_tx', 'campaign', ${cmp}, ${CALLER}, 'import', 'review')`;
    const a = await agent();
    const lead = (await claim(a)).lead!;
    const r = await dialLead(worker.engine, { ...a, leadId: lead.id, numberId: (await numberOf(lead.id)).id });
    expect(r).toMatchObject({ status: "refused", detail: "suppressed" });
  });
});

describe("review 8b-1: the minor rulings at the dial", () => {
  it("M5: an answer that found no agent locks the number out for 72 hours across leads: another campaign's lead with the same number is refused", async () => {
    const first = await readyList([["Kate", "0821234567"]]);
    await campaignOf(first);
    const second = await readyList([["Kate (second file)", "0821234567"]]);
    await campaignOf(second);
    const a = await agent(), b = await agent("bea@example.com");
    const lead = (await claim(a)).lead!;
    const { customerSid } = await placed(a, lead.id);
    await deliver([status(customerSid!, "ringing"), status(customerSid!, "busy", CALLER, { SipHangupCause: "486" })]);
    // As if it had been answered with nobody there (the `agent-lost` outcome).
    await db.update(outboundAttempts).set({ result: "answered", resultDetail: "answered-without-agent" }).where(eq(outboundAttempts.source, "list"));
    const other = (await claim(b)).lead!;
    expect(other.listId).toBe(second);
    expect(await dialLead(worker.engine, { ...b, leadId: other.id, numberId: (await numberOf(other.id)).id }))
      .toEqual({ status: "refused", reason: "admission_refused", detail: "abandon_lockout" });
    await sql`UPDATE outbound_attempts SET created_at = created_at - interval '73 hours', ended_at = ended_at - interval '73 hours'`;
    expect(await call(b, other.id)).toMatchObject({ status: "dialling" });
  });

  it("M7: a campaign with no caller ID never takes another client's line — with Settings → Calling's default line another client's, the dial is refused 'set a caller ID'", async () => {
    await db.insert(clients).values({ id: "cli_other", tenantId: "tnt_tx", name: "Other client" });
    await db.insert(numbers).values({ id: "num_other", e164: "+14123880009", tenantId: "tnt_tx", clientId: "cli_other", label: "Other client's line", driver: "telnyx" });
    await db.insert(outboundSettings).values({ tenantId: "tnt_tx", countries: ["ZA"], defaultNumberId: "num_other", purposes: { agent: ["reply", "service"], lead: ["reply", "service"] } });
    const listId = await readyList([["Kate", "0821234567"]]);
    await campaignOf(listId);
    const a = await agent();
    const lead = (await claim(a)).lead!;
    expect(await dialLead(worker.engine, { ...a, leadId: lead.id, numberId: (await numberOf(lead.id)).id }))
      .toEqual({ status: "refused", reason: "admission_refused", detail: "no_caller_id" });
    expect(await attempts()).toEqual([]);
  });
});
