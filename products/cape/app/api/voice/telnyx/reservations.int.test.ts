import { after } from "next/server";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { callEvents, interactions, legs } from "@/lib/db/schema/engine";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { commands, commandSubmissions } from "@/lib/db/schema/executor";
import { outboundAttempts } from "@/lib/db/schema/outbound";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb, restoreDeclaredRates } from "@/lib/test/db";
import { knownCustomers } from "@/lib/test/outbound";
import { startTelnyxWorld, type Callback, type TelnyxWorld } from "@/lib/test/telnyx-world";
import { telnyxRequest } from "@/lib/test/telnyx";
import { agentLegInstruction, conferenceEvent, TX, TX_AGENT } from "@/lib/test/telnyx-fixtures";
import { acquireEngineLease } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate, type ExecutorLease } from "@/lib/executor/lease";
import { testIdentity } from "@/lib/test/worker";
import { agentJoinService, decisionService, deviceTokenService } from "@/lib/worker/service";
import { planAgentJoin, planInboundCall } from "@/lib/voice/inbound";
import { configureVoicemail } from "@/lib/engine/voicemail";
import { claimSession, hangUp } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { configureOutbound, dialDecision, outboundExposureSeconds, OUTBOUND_RING_SECONDS, sweepOutbound } from "@/lib/engine/outbound";
import { CALL_LENGTH } from "@/lib/outbound/limits";
import { dispatchOriginations } from "@/lib/executor/cleanup";
import { capReport, CLIENT_DAILY_BUDGET_USD, convertAtSubmission, learnTerminationRate, settleReservations } from "@/lib/executor/reservations";
import { readCalling } from "@/lib/admin/calling";
import { telnyxApi } from "@/lib/driver/telnyx/api";
import { telnyxDeviceCredentials } from "@/lib/driver/telnyx/device";
import { telnyxMutations } from "@/lib/driver/telnyx/executor";
import type { LegBill } from "@/lib/outbound/billing";
import * as agentJoin from "./agent-join/route";
import * as conferenceStatus from "./conference-status/route";
import * as callStatusRoute from "./call-status/route";

/**
 * Plan 03 P4 (stage 3d), reproduce-first: an outbound call on the `06` §11 cost ledger (RSV-1 … RSV-17), against the
 * stateful fake of the Telnyx API — the external-transfer kind is `lib/engine/external-transfer.int.test.ts`. The dial
 * decision holds the call's leg and its bounded maximum on every scope (D11: USD 25 a day per client); the join's
 * origination declares them; the fence commits them with `submitted` and takes a rate token; a never-executed proof
 * releases them; an unknown keeps them; the leg's end and the provider's bill settle them.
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
const TENANT = "tenant:tnt_tx", CLIENT = "client:cli_tx", ACCOUNT = `account:telnyx:${TX.account}`, PROFILE = `profile:telnyx:${TX.account}:outbound`;
/** The test world's ZA rate (`lib/test/db.ts`) and 0043's Telnyx fees: termination 0.05 + leg 0.002 + two seats 0.004 + recording 0.002 + browser 0.004. */
/** 0081: for the longest call by default (an hour), the ring and the join around it. */
const MAX_USD = (Math.ceil(outboundExposureSeconds(OUTBOUND_RING_SECONDS, CALL_LENGTH.defaultMinutes * 60) / 60) * 0.062).toFixed(6);
let world: TelnyxWorld;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: ExecutorLease; gate: ExecutorGate };
let credentials: ReturnType<typeof telnyxDeviceCredentials>;

beforeAll(async () => { world = await startTelnyxWorld(); });
afterAll(async () => {
  await world.close();
  // A test here deletes the test world's rates (to price at the ceiling): put them back for the files that run after.
  await resetDb();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); world.reset();
  const engine = await acquireEngineLease(testIdentity());
  const executor = await acquireExecutorLease(testIdentity(), engine, async () => false);
  const gate = new ExecutorGate(executor);
  worker = { engine, executor, gate };
  credentials = telnyxDeviceCredentials(api(), TX_AGENT.connection, `${e.BASE_URL}/api/voice/telnyx/agent-join`);
  const config = { baseUrl: e.BASE_URL, accountSid: TX.account, planSecret: e.APP_SECRET };
  const plan = decisionService(engine, executor, config);
  const join = agentJoinService(engine, executor, { ...config, twimlAppSid: TX_AGENT.connection });
  vi.mocked(planInboundCall).mockImplementation(ctx => gate.run(() => plan(ctx.inboxId)));
  vi.mocked(planAgentJoin).mockImplementation(inboxId => gate.run(() => join(inboxId)));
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
  await knownCustomers("tnt_tx", "cli_tx", ["+27821234567", "+27831234567", "+27215550100"]);
});
afterEach(() => { configureOutbound({ on: false, selfDialE164: null }); world.release(); });

const api = () => telnyxApi({ apiKey: KEY, base: world.url });
const mutations = () => telnyxMutations(api(), TX.account, e.BASE_URL);
const originates = () => world.effects.filter(x => x.kind === "originate");
const originations = async () => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "participant.originate")
  .sort((a, b) => Number(a.decisionSeq - b.decisionSeq) || a.decisionOrdinal - b.decisionOrdinal);
const attempts = async () => db.select().from(outboundAttempts).orderBy(outboundAttempts.createdAt);
const events = async (type: string) => (await db.select().from(callEvents).where(eq(callEvents.type, type)).orderBy(callEvents.logPosition)).map(x => x.payload);
type LedgerRow = { id: string; class: string; state: string; amount: string; scope_keys: string[]; command_id: string | null; subject_ref: string; attempt_id: string | null;
  released_reason: string | null; settle_source: string | null; settled_amount: string | null; window_start: Date | null; quote: Record<string, unknown>; bill: unknown };
const ledger = async () => sql<LedgerRow[]>`SELECT id, class, state, amount::text, scope_keys, command_id, subject_ref, attempt_id, released_reason, settle_source,
  settled_amount::text, window_start, quote, bill FROM reservations ORDER BY held_at, class`;
const shape = async () => (await ledger()).map(r => [r.class, r.state]).sort((a, b) => a[0].localeCompare(b[0]));
// In write order, but each run of one type by class: a step logs its rows in the order its UPDATE … RETURNING (or a scan
// of rows stamped by one statement) gave them, which Postgres does not promise — the classes swapped in 2 of 3 lone runs.
const ledgerEvents = async () => {
  const rows = (await sql<{ type: string; class: string }[]>`SELECT type, class FROM reservation_events ORDER BY id`).map(r => `${r.type}:${r.class}`);
  const runs: string[][] = [];
  for (const row of rows) if (runs.at(-1)?.[0].split(":")[0] === row.split(":")[0]) runs.at(-1)!.push(row); else runs.push([row]);
  return runs.flatMap(run => run.sort());
};
const setCap = (cls: string, key: string, cap: number) => sql`INSERT INTO reservation_scopes (class, scope_key, cap) VALUES (${cls}, ${key}, ${cap})
  ON CONFLICT (class, scope_key) DO UPDATE SET cap = EXCLUDED.cap`;

async function deliver(callbacks: Callback[]) {
  for (const cb of callbacks) {
    const route = cb.route === "call-status" ? callStatusRoute : conferenceStatus;
    expect((await route.POST(telnyxRequest(`/api/voice/telnyx/${cb.route}${cb.query ? `?${cb.query}` : ""}`, cb.fields))).status).toBe(204);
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
let agentSeq = 0;
async function agentJoins(who: Agent, dial: Awaited<ReturnType<typeof dials>>, callSid = TX_AGENT.call) {
  const token = await deviceTokenService(credentials)({ ...who });
  if (token.status !== "issued") throw new Error(token.reason);
  world.addCall(callSid, { connection: TX_AGENT.connection, to: "cape-agent-join", from: token.identity });
  const res = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(token.identity, dial.joinToken, { CallSid: callSid, CallSidLegacy: callSid })));
  expect(res.status).toBe(200);
  const doc = await res.text();
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)![1];
  const mediaSessionId = /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(doc)![1];
  world.setFriendly(mediaSessionId);
  world.join(callSid, legId);
  await deliver([{ route: "conference-status", fields: conferenceEvent("participant-join", { CallSid: callSid, CallSidLegacy: callSid, ConnectionId: TX_AGENT.connection,
    FriendlyName: mediaSessionId, ParticipantLabel: legId, SequenceNumber: String(++agentSeq) }) }]);
  return { legId, mediaSessionId };
}
const dispatch = () => dispatchOriginations(worker.engine, worker.gate, mutations().originateIntoSession);
/** Ann dials and her browser is in the room: the customer is committed (and, unless `send` is false, sent). */
async function placed(send = true, email = "ann@example.com", callSid = TX_AGENT.call) {
  const a = await agent(email);
  const dial = await dials(a);
  const room = await agentJoins(a, dial, callSid);
  if (send) await dispatch();
  return { a, dial, room };
}
let seq = 500;
const status = (callSid: string, callStatus: string, over: Record<string, string> = {}): Callback => ({ route: "call-status", fields: { AccountSid: TX.account,
  CallSid: callSid, CallSidLegacy: callSid, CallStatus: callStatus, ConnectionId: TX.app, From: TX.number, To: CALLEE, Direction: "outbound-api",
  SequenceNumber: String(seq++), Timestamp: new Date().toISOString().replace("T", " "), ...over } });
const overSecond = () => sql`UPDATE reservations SET window_start = window_start - interval '2 seconds' WHERE class = 'cps-token'`;

describe("held in the dial decision (RSV-1, RSV-4, RSV-5)", () => {
  it("the dial holds one leg and the call's bounded maximum, on every scope, and writes `held` — nothing chargeable, no rate token", async () => {
    const a = await agent();
    const dial = await dials(a);
    const rows = await ledger();
    expect(rows.map(r => [r.class, r.state, r.subject_ref, r.attempt_id, r.command_id])).toEqual([
      ["leg-concurrency", "held", dial.attemptId, dial.attemptId, null], ["spend", "held", dial.attemptId, dial.attemptId, null]]);
    expect(rows[0].scope_keys).toEqual([TENANT, CLIENT, ACCOUNT, PROFILE]);
    expect(rows[1].scope_keys).toEqual([TENANT, CLIENT, ACCOUNT]);
    expect(rows[1].amount).toBe(MAX_USD);
    // RSV-5's terms, written down: every charge at its rate for the longest call (0081: an hour by default) plus the dial's own minutes, in whole minutes.
    expect(rows[1].quote).toMatchObject({ country: "ZA", kind: "mobile", lines: expect.arrayContaining([
      expect.objectContaining({ charge: "termination", usdPerMin: 0.05, billedMinutes: 61, source: "test" }),
      expect.objectContaining({ charge: "conference", count: 2, usdPerMin: 0.002, source: "cdr" })]) });
    expect(await ledgerEvents()).toEqual(["held:leg-concurrency", "held:spend"]);
    // Every scope row exists and was locked; caps from D11 and the profile.
    expect(await sql`SELECT class, scope_key, cap::float8 AS cap FROM reservation_scopes ORDER BY class, scope_key`).toEqual(expect.arrayContaining([
      { class: "spend", scope_key: CLIENT, cap: CLIENT_DAILY_BUDGET_USD }, { class: "spend", scope_key: ACCOUNT, cap: 25 }, { class: "spend", scope_key: TENANT, cap: null },
      { class: "leg-concurrency", scope_key: CLIENT, cap: null }, { class: "leg-concurrency", scope_key: PROFILE, cap: 3 }]));
  });

  it("the agent's confirmed join commits the origination declaring both reservations (RSV-3, RSV-13), and the rows name that command", async () => {
    const { dial } = await placed(false);
    const [cmd] = await originations();
    const rows = await ledger();
    expect(cmd.reservationRefs.map(r => [r.reservationId, r.class, r.state])).toEqual(rows.map(r => [r.id, r.class, "held"]));
    expect(rows.every(r => r.command_id === cmd.id && r.attempt_id === dial.attemptId)).toBe(true);
  });

  it("D11: a call whose maximum does not fit what is left of the day is refused before anything is written — and the refusal says so", async () => {
    // An SA number never billed: priced at the profile's ceiling, USD 0.50/min — an hour of it fits the client's USD 50, not
    // the account's USD 25 (on Telnyx the cap starts at the outbound profile's own daily limit, 0081).
    await sql`DELETE FROM call_rates WHERE source = 'test'`;
    const a = await agent();
    expect(await dialDecision(worker.engine, { ...a, to: TYPED, purpose: "service", source: "dialpad" })).toEqual({ status: "refused", reason: "bounds", detail: "budget" });
    expect(await db.select().from(interactions)).toEqual([]);
    expect(await ledger()).toEqual([]);
    expect(await events("reservation.refused")).toEqual([expect.objectContaining({ class: "spend", scopeKey: ACCOUNT, cap: 25, used: 0,
      amount: expect.any(Number), subjectClass: "outbound-customer" })]);
    expect((await events("reservation.refused"))[0].amount).toBeGreaterThan(25);
  });

  it("0046 / 0081: at Telnyx's declared South African rates an hour's call to an SA mobile fits the day from either line; at the 2 hours a manager can set, only from a South African line", async () => {
    await restoreDeclaredRates();
    const [declared] = await sql`SELECT usd_per_min::float8 AS rate, source, source_url, observed_at FROM call_rates
      WHERE driver = 'telnyx' AND country = 'ZA' AND number_kind = 'mobile' AND origin = 'local' AND component = 'termination'`;
    expect(declared).toMatchObject({ rate: 0.028, source: "declared",
      source_url: "https://api.telnyx.com/v2/pricing/products/elastic-sip-outbound?filter[country_iso]=ZA&page[size]=100" });
    expect(new Date(declared.observed_at).toISOString()).toBe("2026-10-11T20:50:36.000Z");
    // The SA line (the SA mobile number Codefox has ordered): local, USD 0.028/min — 61 billed minutes (the default hour, the
    // ring and the join) come to USD 2.44.
    await db.insert(numbers).values({ id: "num_za", e164: "+27215550199", tenantId: "tnt_tx", clientId: "cli_tx", label: "Cape Town", driver: "telnyx" });
    const a = await agent();
    const dial = await dialDecision(worker.engine, { ...a, to: TYPED, purpose: "service", source: "dialpad", fromNumberId: "num_za" });
    expect(dial.status).toBe("dialling");
    const [spend] = (await ledger()).filter(r => r.class === "spend");
    expect(spend.quote).toMatchObject({ country: "ZA", kind: "mobile", origin: "local", lines: expect.arrayContaining([
      expect.objectContaining({ charge: "termination", usdPerMin: 0.028, billedMinutes: 61, source: "declared" })]) });
    expect(Number(spend.amount)).toBeCloseTo(61 * (0.028 + 0.012), 6);
    expect(Number(spend.amount)).toBeLessThan(CLIENT_DAILY_BUDGET_USD);
    // From the US line: USD 0.30/min (the dearest SA mobile network from abroad) — USD 19.03 for the hour: it fits too.
    const b = await agent("bea@example.com");
    const fromAbroad = await dialDecision(worker.engine, { ...b, to: "0831234567", purpose: "service", source: "dialpad", fromNumberId: "num_tx" });
    expect(fromAbroad.status).toBe("dialling");
    expect((await ledger()).filter(r => r.class === "spend").map(r => Number(r.amount))).toEqual([2.44, 19.032]);
    // An admin lets calls run 2 hours: from abroad a landline sets aside USD 36.37 (0.2886/min), more than is left of the day. Refused, and said so.
    await sql`INSERT INTO outbound_settings (tenant_id, countries, purposes, max_call_minutes) VALUES ('tnt_tx', '["ZA"]'::jsonb,
      '{"agent": ["reply", "service"], "lead": ["reply", "service"]}'::jsonb, 120)`;
    const c = await agent("cleo@example.com");
    expect(await dialDecision(worker.engine, { ...c, to: "021 555 0100", purpose: "service", source: "dialpad", fromNumberId: "num_tx" }))
      .toEqual({ status: "refused", reason: "bounds", detail: "budget" });
    expect((await events("reservation.refused")).at(-1)).toMatchObject({ scopeKey: CLIENT, quote: expect.objectContaining({ kind: "landline", origin: "*", usd: 36.3726 }) });
  });

  it("D11 / RSV-2: the cap is the ledger's row — a day already spent refuses the next call; the provider account's own scope refuses on its own (RSV-4)", async () => {
    const a = await agent(), b = await agent("bea@example.com");
    await setCap("spend", CLIENT, Number(MAX_USD) * 1.5);
    await dials(a);
    expect(await dialDecision(worker.engine, { ...b, to: "0831234567", purpose: "service", source: "dialpad" })).toEqual({ status: "refused", reason: "bounds", detail: "budget" });
    await setCap("spend", CLIENT, 25);
    await setCap("spend", ACCOUNT, Number(MAX_USD) * 1.5);
    expect(await dialDecision(worker.engine, { ...b, to: "0831234567", purpose: "service", source: "dialpad" })).toMatchObject({ status: "refused", detail: "budget" });
    expect((await events("reservation.refused")).at(-1)).toMatchObject({ scopeKey: ACCOUNT });
    await setCap("spend", ACCOUNT, 25);
    expect((await dialDecision(worker.engine, { ...b, to: "0831234567", purpose: "service", source: "dialpad" })).status).toBe("dialling");
  });

  it("RSV-4: the profile's leg slots are shared — one slot left is one call, whichever client asks", async () => {
    const a = await agent(), b = await agent("bea@example.com");
    await setCap("leg-concurrency", PROFILE, 1);
    await dials(a);
    expect(await dialDecision(worker.engine, { ...b, to: "0831234567", purpose: "service", source: "dialpad" })).toEqual({ status: "refused", reason: "bounds", detail: "leg_slots" });
  });
});

describe("converted at the fence (RSV-3, RSV-6, RSV-7, RSV-12)", () => {
  it("the dispatch commits both with `submitted`, in the same transaction, and spends one rate token", async () => {
    await placed();
    const [cmd] = await originations();
    expect(cmd.state).toBe("accepted");
    expect(await shape()).toEqual([["cps-token", "committed"], ["leg-concurrency", "committed"], ["spend", "committed"]]);
    const [token] = (await ledger()).filter(r => r.class === "cps-token");
    expect([token.command_id, token.scope_keys]).toEqual([cmd.id, [ACCOUNT, PROFILE]]);
    expect(token.window_start).toBeTruthy();
    expect(await ledgerEvents()).toEqual(["held:leg-concurrency", "held:spend", "committed:cps-token", "committed:leg-concurrency", "committed:spend"]);
  });

  it("RSV-7: converting again (a transport retry) converts nothing more and writes no event", async () => {
    await placed();
    const [cmd] = await originations();
    const before = await ledgerEvents();
    await overSecond();
    await db.transaction(async tx => convertAtSubmission(tx, cmd));
    expect((await ledgerEvents()).filter(x => x !== "committed:cps-token")).toEqual(before.filter(x => x !== "committed:cps-token"));
    expect((await shape()).filter(([c]) => c !== "cps-token")).toEqual([["leg-concurrency", "committed"], ["spend", "committed"]]);
  });

  it("RSV-3: a reservation no longer held or committed at the fence sends nothing — the command fails quota_exhausted, the attempt is not placed", async () => {
    await placed(false);
    await sql`UPDATE reservations SET state = 'released', released_at = clock_timestamp(), released_reason = 'test' WHERE class = 'spend'`;
    await dispatch();
    expect(originates()).toEqual([]);
    const [cmd] = await originations();
    expect([cmd.state, cmd.failureReason]).toEqual(["failed", expect.stringMatching(/^quota_exhausted:spend:/)]);
    expect(await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, cmd.id))).toEqual([]);
    expect((await attempts())[0]).toMatchObject({ placement: "never-executed", result: "not-placed", resultDetail: expect.stringMatching(/^quota_exhausted:spend/) });
    // Never sent: the leg slot goes back too (RSV-8), and no rate token was spent.
    expect(await shape()).toEqual([["leg-concurrency", "released"], ["spend", "released"]]);
  });

  it("RSV-12: one origination a second on the profile — with this second's token spent, the call waits a tick (it is not failed), then goes", async () => {
    const { dial } = await placed(false);
    const [cmd] = await originations();
    // Other originations took this second's token and the next one's (so a second boundary cannot slip through the test).
    for (const [id, offset] of [["rsv_othersecondtokn1", 0], ["rsv_othersecondtokn2", 1]] as const)
      await sql`INSERT INTO reservations (id, class, subject_class, subject_ref, tenant_id, client_id, interaction_id, command_id, scope_keys, amount, window_start,
        state, committed_at) VALUES (${id}, 'cps-token', 'outbound-customer', 'att_other', 'tnt_tx', 'cli_tx', ${dial.interactionId}, ${cmd.id},
        ARRAY[${ACCOUNT}, ${PROFILE}]::text[], 1, date_trunc('second', clock_timestamp()) + ${offset} * interval '1 second', 'committed', clock_timestamp())`;
    await dispatch();
    expect(originates()).toEqual([]);
    expect((await originations())[0].state).toBe("pending");
    expect((await shape()).filter(([c]) => c !== "cps-token")).toEqual([["leg-concurrency", "held"], ["spend", "held"]]);
    await sql`UPDATE reservations SET window_start = window_start - interval '3 seconds' WHERE class = 'cps-token'`;
    await dispatch();
    expect(originates()).toHaveLength(1);
    expect((await originations())[0].state).toBe("accepted");
    expect((await ledger()).filter(r => r.class === "cps-token")).toHaveLength(3);
  });
});

describe("released only on proof (RSV-8), kept on unknown (RSV-10)", () => {
  it("a fence refusal (do not call added before the dispatch) releases what was held, and leaves no token", async () => {
    await placed(false);
    await sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source, reason) VALUES ('sup_dnc000000000001', 'tnt_tx', 'tenant', 'tnt_tx', ${CALLEE}, 'objection', 'no')`;
    await dispatch();
    expect(originates()).toEqual([]);
    const rows = await ledger();
    expect(rows.map(r => [r.class, r.state, r.released_reason])).toEqual([
      ["leg-concurrency", "released", expect.stringContaining("origination_fence_refused:admission:suppressed")],
      ["spend", "released", expect.stringContaining("origination_fence_refused:admission:suppressed")]]);
    expect(await ledgerEvents()).toEqual(["held:leg-concurrency", "held:spend", "released:leg-concurrency", "released:spend"]);
  });

  it("a provider's 4xx releases the COMMITTED leg and spend (the freeze correction's proof-backed release); the token stays spent", async () => {
    world.mode.originate = "rejected";
    await placed();
    expect(originates()).toHaveLength(1);
    expect(await shape()).toEqual([["cps-token", "committed"], ["leg-concurrency", "released"], ["spend", "released"]]);
    expect(await ledgerEvents()).toEqual(["held:leg-concurrency", "held:spend", "committed:cps-token", "committed:leg-concurrency", "committed:spend",
      "released:leg-concurrency", "released:spend"]);
  });

  it("the agent hangs up before the dispatch, or never joins: nothing sent, everything held is released", async () => {
    const { a, dial } = await placed(false);
    expect(await hangUp(worker.engine, { ...a, interactionId: dial.interactionId })).toEqual({ status: "ended" });
    expect(await shape()).toEqual([["leg-concurrency", "released"], ["spend", "released"]]);
    const b = await agent("bea@example.com");
    const second = await dials(b, "0831234567");
    await sql`UPDATE outbound_attempts SET created_at = created_at - interval '11 seconds' WHERE id = ${second.attemptId}`;
    await sweepOutbound(worker.engine);
    expect((await ledger()).filter(r => r.subject_ref === second.attemptId).map(r => [r.class, r.state, r.released_reason]))
      .toEqual([["leg-concurrency", "released", "not-placed:agent-not-joined"], ["spend", "released", "not-placed:agent-not-joined"]]);
  });

  it("a lost response (5xx) is unknown: everything stays committed, shown as unsettled-unknown (RSV-17), and no settle pass touches it", async () => {
    world.mode.originate = "applied-5xx";
    await placed();
    const [cmd] = await originations();
    expect(cmd.state).toBe("uncertain");
    expect(await shape()).toEqual([["cps-token", "committed"], ["leg-concurrency", "committed"], ["spend", "committed"]]);
    await settleReservations(worker.engine, {});
    expect((await shape()).filter(([c]) => c !== "cps-token")).toEqual([["leg-concurrency", "committed"], ["spend", "committed"]]);
    const report = await capReport(db, "tnt_tx");
    expect(report.find(r => r.class === "spend" && r.scopeKey === CLIENT)).toMatchObject({ cap: CLIENT_DAILY_BUDGET_USD, held: 0, committed: 0, unsettledUnknown: Number(MAX_USD), settled: 0 });
    // Review F4 I2: the client's legs follow the agents signed in (rule 10), so the ledger tracks them uncapped.
    expect(report.find(r => r.class === "leg-concurrency" && r.scopeKey === CLIENT)).toMatchObject({ cap: null, unsettledUnknown: 1, committed: 0 });
  });

  it("RSV-9: an agent lost after the answer releases nothing — the caller's leg is still up and still costs", async () => {
    const { room } = await placed();
    const [o] = originates();
    world.join(o.callSid!, o.label!);
    await deliver([status(o.callSid!, "in-progress", { AnsweredTime: new Date(Date.now() - 500).toISOString() })]);
    await deliver([{ route: "conference-status", fields: conferenceEvent("participant-leave", { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call,
      ConnectionId: TX_AGENT.connection, FriendlyName: room.mediaSessionId, ParticipantLabel: room.legId, SequenceNumber: "90" }) }]);
    expect(await events("interaction.orphaned")).toHaveLength(1);
    await settleReservations(worker.engine, {});
    expect((await shape()).filter(([c]) => c !== "cps-token")).toEqual([["leg-concurrency", "committed"], ["spend", "committed"]]);
  });
});

describe("settled by evidence (RSV-10, RSV-15), expiry alerts (RSV-11), the ledger's own record (RSV-16, RSV-17)", () => {
  async function answeredAndEnded() {
    await placed();
    const [o] = originates();
    await deliver([status(o.callSid!, "in-progress", { AnsweredTime: new Date(Date.now() - 60_000).toISOString() }), status(o.callSid!, "completed",
      { AnsweredTime: new Date(Date.now() - 60_000).toISOString(), CallDuration: "60" })]);
    expect((await db.select().from(interactions))[0].state).toBe("closed");
    return o.callSid!;
  }

  it("the leg's end settles its slot; the bill, read once its records have posted, settles the spend at what was billed — and the declared rate stays its floor", async () => {
    // 0046: South Africa at Telnyx's published (declared) rate — USD 0.30/min from this US line — and a day big enough for it.
    await restoreDeclaredRates();
    await setCap("spend", CLIENT, 100); await setCap("spend", ACCOUNT, 100);
    const callSid = await answeredAndEnded();
    const [held] = (await ledger()).filter(r => r.class === "spend");
    expect(held.quote).toMatchObject({ country: "ZA", kind: "mobile", origin: "*", lines: expect.arrayContaining([
      expect.objectContaining({ charge: "termination", usdPerMin: 0.3, source: "declared" })]) });
    const leg = (await db.select().from(legs).where(eq(legs.role, "customer")))[0];
    expect(leg.state).toBe("ended");
    const asked: string[] = [];
    const billAt = (rate: number) => async (id: string): Promise<LegBill> => { asked.push(id); return id === callSid
      ? { callControlId: id, callLegId: "leg-uuid", usd: rate + 0.002, records: [
        { type: "sip-trunking", id: "leg-uuid", cost: rate, currency: "USD", billedSeconds: 60, rate, direction: "outbound", country: "ZA", tnType: "mobile" },
        { type: "call-control", id: "leg-uuid", cost: 0.002, currency: "USD", billedSeconds: 60, rate: 0.002, direction: "outbound", country: null, tnType: null }] }
      : { callControlId: id, callLegId: "agent-uuid", usd: 0.004, records: [{ type: "webrtc", id: "agent-uuid", cost: 0.004, currency: "USD", billedSeconds: 60, rate: 0.004,
        direction: "outbound", country: null, tnType: null }] }; };
    // Inside the lag: the slot is settled, the spend waits for its records.
    await overSecond();
    await settleReservations(worker.engine, { bill: billAt(0.2301) });
    expect(await shape()).toEqual([["cps-token", "settled"], ["leg-concurrency", "settled"], ["spend", "committed"]]);
    expect(asked).toEqual([]);
    const age = async () => {
      await sql.unsafe(`UPDATE legs SET ended_at = COALESCE(ended_at, clock_timestamp()) - interval '6 minutes'`);
      await sql.unsafe(`UPDATE interactions SET closed_at = closed_at - interval '6 minutes'`);
      await sql.unsafe(`UPDATE reservations SET committed_at = committed_at - interval '6 minutes'`);
    };
    await age();
    await settleReservations(worker.engine, { bill: billAt(0.2301) });
    expect(asked).toContain(callSid);
    const [spend] = (await ledger()).filter(r => r.class === "spend");
    // The customer's leg (0.2301 + 0.002) and the agent's (0.004): what Telnyx billed, not the maximum.
    expect([spend.state, spend.settle_source, spend.settled_amount]).toEqual(["settled", "billed", "0.236100"]);
    const za = () => sql`SELECT usd_per_min::float8 AS rate, source, samples, note FROM call_rates WHERE driver = 'telnyx' AND country = 'ZA'
      AND number_kind = 'mobile' AND origin = '*' AND component = 'termination'`;
    // The declared (published) rate is a floor (orchestrator ruling): a cheaper bill (Vodacom, 0.2301) leaves it at 0.30.
    expect(await za()).toEqual([{ rate: 0.3, source: "declared", samples: 1, note: expect.stringMatching(/^Telnyx published rate/) }]);
    // The day's budget counts the bill, not the maximum.
    expect((await capReport(db, "tnt_tx")).find(r => r.class === "spend" && r.scopeKey === CLIENT)).toMatchObject({ settled: 0.2361, committed: 0, held: 0 });
    // A dearer bill raises it (0.31), and it says what it raised; a cheaper one after never lowers it.
    const at = { country: "ZA", kind: "mobile", origin: "*" };
    await db.transaction(tx => learnTerminationRate(tx, at, { usdPerMin: 0.31, incrementSeconds: 60 }, "a dearer bill"));
    expect(await za()).toEqual([{ rate: 0.31, source: "billed", samples: 2, note: expect.stringMatching(/raised the declared 0\.300000/) }]);
    await db.transaction(tx => learnTerminationRate(tx, at, { usdPerMin: 0.23, incrementSeconds: 60 }, "a Telkom bill"));
    expect(await za()).toEqual([{ rate: 0.31, source: "billed", samples: 3, note: expect.stringMatching(/raised the declared/) }]);
  });

  it("RSV-15: no bill a day after the call — settled at its maximum (we assume we paid), and said so", async () => {
    await answeredAndEnded();
    await sql.unsafe(`UPDATE legs SET ended_at = COALESCE(ended_at, clock_timestamp()) - interval '25 hours'`);
    await sql.unsafe(`UPDATE interactions SET closed_at = closed_at - interval '25 hours'`);
    await sql.unsafe(`UPDATE reservations SET committed_at = committed_at - interval '25 hours'`);
    await settleReservations(worker.engine, {});
    const [spend] = (await ledger()).filter(r => r.class === "spend");
    expect([spend.state, spend.settle_source, spend.settled_amount, spend.bill]).toEqual(["settled", "maximum", MAX_USD, { reason: "no-bill-reader" }]);
  });

  it("a bill not posted yet is asked for again later, never settled at zero", async () => {
    await answeredAndEnded();
    await sql.unsafe(`UPDATE legs SET ended_at = COALESCE(ended_at, clock_timestamp()) - interval '6 minutes'`);
    await sql.unsafe(`UPDATE interactions SET closed_at = closed_at - interval '6 minutes'`);
    await sql.unsafe(`UPDATE reservations SET committed_at = committed_at - interval '6 minutes'`);
    let asks = 0;
    const empty = async (id: string): Promise<LegBill> => { asks++; return { callControlId: id, callLegId: "x", records: [], usd: 0 }; };
    await settleReservations(worker.engine, { bill: empty });
    const [spend] = (await ledger()).filter(r => r.class === "spend");
    expect([spend.state, (spend.bill as { error: string }).error]).toEqual(["committed", "no-records-yet"]);
    const first = asks;
    await settleReservations(worker.engine, { bill: empty });
    expect(asks).toBe(first); // not before ten minutes
  });

  it("RSV-11: a reservation past twice its purpose's maximum raises one alert and stays exactly as it was", async () => {
    world.mode.originate = "applied-5xx";
    await placed();
    await sql`UPDATE reservations SET expires_at = clock_timestamp() - interval '1 second' WHERE class <> 'cps-token'`;
    await settleReservations(worker.engine, {});
    await settleReservations(worker.engine, {});
    expect((await events("alert.raised")).filter(x => x.kind === "reservation_expired")).toHaveLength(2); // one per reservation, once each
    expect((await shape()).filter(([c]) => c !== "cps-token")).toEqual([["leg-concurrency", "committed"], ["spend", "committed"]]);
    expect((await ledgerEvents()).filter(x => x.startsWith("expired:"))).toEqual(["expired:leg-concurrency", "expired:spend"]);
  });

  it("RSV-16: the ledger's events are append-only", async () => {
    await dials(await agent());
    await expect(sql`UPDATE reservation_events SET type = 'released'`).rejects.toThrow(/append-only/);
    await expect(sql`DELETE FROM reservation_events`).rejects.toThrow(/append-only/);
  });

  it("RSV-17 / Settings → Calling: the day's budget per client and for the provider account — billed, committed, unknown, held — and what a typical call to each allowed country sets aside", async () => {
    await placed();
    await dials(await agent("bea@example.com"), "0831234567");
    const { budget } = await readCalling("tnt_tx");
    expect(budget.scopes.find(s => s.class === "spend" && s.kind === "client")).toMatchObject({ label: "Codefox", cap: CLIENT_DAILY_BUDGET_USD, committed: Number(MAX_USD),
      held: Number(MAX_USD), unsettledUnknown: 0, settled: 0 });
    expect(budget.scopes.find(s => s.class === "spend" && s.kind === "account")).toMatchObject({ label: "Phone provider account", cap: 25 });
    expect(budget.scopes.find(s => s.class === "leg-concurrency" && s.kind === "client")).toMatchObject({ cap: null, committed: 1, held: 1 });
    // 0081: a mobile in each allowed country (ZA by default), from the default line (the test world's US number), for an hour.
    expect(budget.examples.map(x => [x.country, x.origin, x.rateSource])).toEqual([["ZA", "*", "test"]]);
    expect(budget.providerCap).toMatchObject({ usdPerDay: 25, default: 25, profileDailyLimitUsd: 25 });
    expect(budget.longestCallMinutes).toBe(60);
  });
});
