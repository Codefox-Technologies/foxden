import { after } from "next/server";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { admissions, joinTokens, legs } from "@/lib/db/schema/engine";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { adapterBindings, observationInbox, observations } from "@/lib/db/schema/observations";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { persistDelivery, resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { startFakeTelnyx, type FakeRequest, type FakeTelnyx } from "@/lib/test/fake-telnyx";
import { telnyxRequest } from "@/lib/test/telnyx";
import { agentLegInstruction, conferenceEvent, inboundInstruction, probeAgentLeg, realAgentLeg, TX, TX_AGENT } from "@/lib/test/telnyx-fixtures";
import { acquireEngineLease } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate } from "@/lib/executor/lease";
import { testIdentity } from "@/lib/test/worker";
import { acceptService, agentJoinService, decisionService, deviceTokenService } from "@/lib/worker/service";
import { planAgentJoin, planInboundCall } from "@/lib/voice/inbound";
import { configureVoicemail } from "@/lib/engine/voicemail";
import { claimSession } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { listOffers } from "@/lib/agent/session";
import { telnyxApi } from "@/lib/driver/telnyx/api";
import { CREDENTIAL_SWEEP_PACE_MS, CREDENTIAL_TAG, telnyxDeviceCredentials } from "@/lib/driver/telnyx/device";
import { telnyxRenderer } from "@/lib/driver/telnyx/render";
import * as incoming from "./incoming/route";
import * as agentJoin from "./agent-join/route";
import * as conferenceStatus from "./conference-status/route";
import { commands } from "@/lib/db/schema/executor";
import { queueVisits } from "@/lib/db/schema/never-stranded";
import { holdSpans } from "@/lib/db/schema/hold-transfer";
import { holdCall } from "@/lib/engine/hold";
import { dispatchHolds, dispatchRedirects } from "@/lib/executor/cleanup";
import { telnyxMutations } from "@/lib/driver/telnyx/executor";
import { telnyxDriver } from "@/lib/driver/telnyx";
import { sweepQueueVisits } from "@/lib/engine/voicemail";

/**
 * Telnyx slice 3, reproduce-first: the agent's browser leg on Telnyx
 * (DR §3 G1, option A). A staffed Telnyx line puts the caller in the
 * conference; the console accepts, is minted a telephony credential and its
 * JWT on the "Cape agents" credential connection (a loopback fake of the
 * Telnyx API), and its `newCall` — parked by that connection — reaches
 * `/api/voice/telnyx/agent-join` with the join token in `SipHeader_X-Cape-Join`.
 * The route and worker spend the token and answer with the TeXML conference
 * join, exactly as Twilio's TwiML App path does. Signed as Telnyx signs.
 */
const saved = vi.hoisted(() => {
  const keep = { CAPE_VOICE_DRIVER: process.env.CAPE_VOICE_DRIVER, TELNYX_ACCOUNT_SID: process.env.TELNYX_ACCOUNT_SID };
  process.env.CAPE_VOICE_DRIVER = "telnyx";
  process.env.TELNYX_ACCOUNT_SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"; // = TX.account
  return keep;
});
vi.mock("@/lib/voice/inbound", () => ({ planInboundCall: vi.fn(), planAgentJoin: vi.fn(), reportInboundDelivery: vi.fn() }));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));

const e = env();
let fake: FakeTelnyx;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: Awaited<ReturnType<typeof acquireExecutorLease>>; gate: ExecutorGate };
let credentials: ReturnType<typeof telnyxDeviceCredentials>;

/** An in-memory telephony-credential API on the fake: list (filtered), create, patch, delete, token. */
interface Cred { id: string; name: string; tag: string; sip_username: string; resource_id: string; expired: boolean; expires_at: string }
let store: Cred[];
/** When each credential DELETE arrived, and how long the fake takes to answer one. */
let deletedAt: number[] = [], deleteDelayMs = 0;
function serveCredentials() {
  let n = 0;
  const match = (q: URLSearchParams, c: Cred) => [["name", c.name], ["tag", c.tag], ["sip_username", c.sip_username], ["resource_id", c.resource_id]]
    .every(([k, v]) => !q.has(`filter[${k}]`) || q.get(`filter[${k}]`) === v);
  // Paged as the real endpoint is (review E1 C3, read-only GET: `meta.total_pages`; `page[size]` 1–250, default 50).
  fake.on("GET", /^\/v2\/telephony_credentials$/, req => {
    const all = store.filter(c => match(req.query, c));
    const size = Number(req.query.get("page[size]") ?? 50), number = Number(req.query.get("page[number]") ?? 1);
    return { json: { data: all.slice((number - 1) * size, number * size),
      meta: { page_number: number, page_size: size, total_results: all.length, total_pages: Math.ceil(all.length / size) } } };
  });
  fake.on("POST", /^\/v2\/telephony_credentials$/, req => {
    const body = JSON.parse(req.body) as { connection_id: string; name: string; tag: string; expires_at: string };
    const c: Cred = { id: `c${++n}0000000-0000-4000-8000-000000000000`.slice(0, 36), name: body.name, tag: body.tag, sip_username: `gencred${n}AbCdEf`,
      resource_id: `connection:${body.connection_id}`, expired: false, expires_at: body.expires_at };
    store.push(c);
    return { status: 201, json: { data: { ...c, sip_password: "never-used" } } };
  });
  fake.on("PATCH", /^\/v2\/telephony_credentials\/([^/]+)$/, (req, m) => {
    const c = store.find(x => x.id === m[1]);
    if (!c) return { status: 404 };
    Object.assign(c, JSON.parse(req.body));
    return { json: { data: c } };
  });
  fake.on("DELETE", /^\/v2\/telephony_credentials\/([^/]+)$/, async (_req, m) => {
    deletedAt.push(Date.now());
    if (deleteDelayMs) await new Promise(resolve => setTimeout(resolve, deleteDelayMs));
    store = store.filter(x => x.id !== m[1]);
    return { json: { data: {} } };
  });
  fake.on("POST", /^\/v2\/telephony_credentials\/([^/]+)\/token$/, (_req, m) => ({ status: 201, text: `eyJhbGciOiJIUzUxMiJ9.eyJzdWIiOiIke${m[1].slice(0, 4)}.c2lnbmF0dXJl` }));
  // Review E0 B1: the credential connection as `scripts/telnyx-setup.ts --apply` leaves it (parked, TeXML, our webhook).
  fake.on("GET", /^\/v2\/credential_connections\/([^/]+)$/, (_req, m) => m[1] === TX_AGENT.connection ? { json: { data: connection } } : { status: 404 });
}
/** Review E0 B1: what the fake says the credential connection is; a test may break it. */
let connection: Record<string, unknown>;
const AGENT_JOIN_URL = `${env().BASE_URL}/api/voice/telnyx/agent-join`;
const parkedConnection = () => ({ id: TX_AGENT.connection, webhook_event_url: AGENT_JOIN_URL, webhook_event_failover_url: "", webhook_api_version: "texml",
  sip_uri_calling_preference: "disabled", outbound: { call_parking_enabled: true, outbound_voice_profile_id: null } });
const credentialCalls = (reqs: FakeRequest[]) => reqs.map(r => `${r.method} ${r.path}`);

beforeAll(async () => { fake = await startFakeTelnyx(); });
afterAll(async () => {
  await fake.close();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); fake.reset(); store = []; connection = parkedConnection(); deletedAt = []; deleteDelayMs = 0;
  serveCredentials();
  const engine = await acquireEngineLease(testIdentity());
  const executor = await acquireExecutorLease(testIdentity(), engine, async () => false);
  const gate = new ExecutorGate(executor);
  worker = { engine, executor, gate };
  credentials = telnyxDeviceCredentials(telnyxApi({ apiKey: "cape-integration-test-telnyx-key", base: fake.url }), TX_AGENT.connection, AGENT_JOIN_URL);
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

async function agent(email = "ann@example.com") {
  const id = "usr_" + email.replace(/[^a-z]/g, "").padEnd(16, "x").slice(0, 16);
  await db.insert(users).values({ id, email, name: email });
  const s = await claimSession(worker.engine, id, null);
  return { userId: id, ...s };
}
/** A staffed Telnyx line: the caller is answered into the conference, and Telnyx confirms them in the room. */
async function waitingCaller() {
  await staffTenant("tnt_tx");
  const res = await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()));
  expect(res.status).toBe(200);
  const doc = await res.text();
  expect(doc).toContain("<Conference");
  const mediaSessionId = /(med_[A-Za-z0-9]{16})<\/Conference>/.exec(doc)![1];
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(doc)![1];
  expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status", conferenceEvent("participant-join",
    { FriendlyName: mediaSessionId, ParticipantLabel: legId, SequenceNumber: "1" })))).status).toBe(204);
  await correlateInbox(worker.engine);
  const [offer] = await listOffers("tnt_tx");
  return { mediaSessionId, legId, interactionId: offer.interactionId };
}
async function acceptAndMint(a: Awaited<ReturnType<typeof agent>>, interactionId: string) {
  const token = await deviceTokenService(credentials)({ ...a });
  if (token.status !== "issued") throw new Error(token.reason);
  const accepted = await acceptService(worker.engine)({ ...a, interactionId });
  if (accepted.status !== "accepted") throw new Error(accepted.reason);
  return { credential: token, joinToken: accepted.joinToken };
}
const fetchJoin = (form: Record<string, string>) => agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", form));

describe("slice 3: device credentials on the agents' credential connection", () => {
  it("mints one tagged credential per session with an expiry, extends it on refresh, and gives pre-flight its own", async () => {
    const a = await agent();
    const first = await deviceTokenService(credentials)({ ...a });
    expect(first).toMatchObject({ status: "issued", driver: "telnyx", identity: "gencred1AbCdEf", ttlSeconds: 3600, edge: null });
    if (first.status !== "issued") throw new Error();
    expect(first.token).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(store).toEqual([expect.objectContaining({ name: `cape-call-${a.agentSessionId}`, tag: CREDENTIAL_TAG,
      resource_id: `connection:${TX_AGENT.connection}` })]);
    const lifetime = Date.parse(store[0].expires_at) - Date.now();
    expect(lifetime).toBeGreaterThan(7000_000); expect(lifetime).toBeLessThanOrEqual(7200_000);
    expect(first.expiresAt).toBe(store[0].expires_at);

    fake.requests.length = 0;
    const again = await deviceTokenService(credentials)({ ...a });
    expect(again).toMatchObject({ status: "issued", identity: "gencred1AbCdEf" });
    expect(credentialCalls(fake.requests)).toEqual(["GET /v2/telephony_credentials", `PATCH /v2/telephony_credentials/${store[0].id}`,
      `POST /v2/telephony_credentials/${store[0].id}/token`]);
    expect(store).toHaveLength(1);
    // The bearer never leaves as anything but a bearer: every request carried the API key, none the JWT.
    expect(fake.requests.every(r => r.authorization === "Bearer cape-integration-test-telnyx-key")).toBe(true);

    const probe = await deviceTokenService(credentials)({ ...a, purpose: "preflight" });
    expect(probe).toMatchObject({ status: "issued", identity: "gencred2AbCdEf", ttlSeconds: 120 });
    expect(store.map(c => c.name)).toEqual([`cape-call-${a.agentSessionId}`, `cape-preflight-${a.agentSessionId}`]);
  });

  it("review E1 C3: the sweep reads every page, so expired credentials behind 50 live ones are still deleted", async () => {
    const past = new Date(Date.now() - 60_000).toISOString(), future = new Date(Date.now() + 3600_000).toISOString();
    const cred = (id: string, expires_at: string) => ({ id, name: `cape-call-ses_${id.padEnd(16, "0")}`, tag: CREDENTIAL_TAG, sip_username: `gencred${id}`,
      resource_id: `connection:${TX_AGENT.connection}`, expired: false, expires_at });
    for (let i = 0; i < 60; i++) store.push(cred(`live${i}`, future));
    store.push(cred("old1", past), cred("old2", past));
    expect(await credentials.sweepExpired()).toBe(2);
    expect(store.filter(c => c.id.startsWith("old"))).toEqual([]);
    expect(store).toHaveLength(60);
  });

  /**
   * Reliability A: the sweep ran inside the mint (one delete per expired credential, ~0.12 s each live), so the first
   * console open after a quiet spell waited on it — and at a shift start every console swept the same list at once,
   * past the endpoint's 10 requests/s. It is the worker's background pass now (`lib/engine/main.ts`), serial and paced.
   */
  it("reliability A: a mint deletes nothing and never waits on cleanup, however much has expired", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    for (let i = 0; i < 12; i++) store.push({ id: `old${i}`, name: `cape-call-ses_old${String(i).padStart(13, "0")}`, tag: CREDENTIAL_TAG,
      sip_username: `gencredOld${i}`, resource_id: `connection:${TX_AGENT.connection}`, expired: true, expires_at: past });
    deleteDelayMs = 300; // as a slow day might: 3.6 s for these twelve
    const a = await agent();
    const started = Date.now();
    expect(await deviceTokenService(credentials)({ ...a })).toMatchObject({ status: "issued" });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(fake.requests.filter(r => r.method === "DELETE")).toEqual([]);
    expect(store.filter(c => c.id.startsWith("old"))).toHaveLength(12);
  });

  it("reliability A: the background sweep deletes expired Cape credentials, and nothing else, paced under the endpoint's 10/s", async () => {
    const past = new Date(Date.now() - 60_000).toISOString(), future = new Date(Date.now() + 3600_000).toISOString();
    store.push({ id: "old1", name: "cape-call-ses_old0000000000000", tag: CREDENTIAL_TAG, sip_username: "gencredOld", resource_id: `connection:${TX_AGENT.connection}`, expired: true, expires_at: past },
      { id: "old2", name: "cape-preflight-ses_old0000000000000", tag: CREDENTIAL_TAG, sip_username: "gencredOld2", resource_id: `connection:${TX_AGENT.connection}`, expired: false, expires_at: past },
      { id: "old3", name: "cape-call-ses_old1111111111111", tag: CREDENTIAL_TAG, sip_username: "gencredOld3", resource_id: `connection:${TX_AGENT.connection}`, expired: true, expires_at: past },
      { id: "live", name: "cape-call-ses_live000000000000", tag: CREDENTIAL_TAG, sip_username: "gencredLive", resource_id: `connection:${TX_AGENT.connection}`, expired: false, expires_at: future },
      { id: "theirs", name: "someone-else", tag: "other", sip_username: "gencredTheirs", resource_id: `connection:${TX_AGENT.connection}`, expired: true, expires_at: past });
    expect(await credentials.sweepExpired()).toBe(3);
    expect(store.map(c => c.id).sort()).toEqual(["live", "theirs"]);
    for (let i = 1; i < deletedAt.length; i++) expect(deletedAt[i] - deletedAt[i - 1]).toBeGreaterThanOrEqual(CREDENTIAL_SWEEP_PACE_MS - 5);
    // A pass told to stop does so between deletes.
    store.push({ id: "old4", name: "cape-call-ses_old4444444444444", tag: CREDENTIAL_TAG, sip_username: "gencredOld4", resource_id: `connection:${TX_AGENT.connection}`, expired: true, expires_at: past });
    expect(await credentials.sweepExpired({ stopped: () => true })).toBe(0);
  });

  it("a stale session is refused before Telnyx is asked for anything", async () => {
    const a = await agent();
    expect(await deviceTokenService(credentials)({ ...a, generation: a.generation + 1 })).toEqual({ status: "refused", reason: "stale_session" });
    expect(fake.requests).toHaveLength(0);
  });
});

describe("slice 3: the agent's browser leg joins a staffed Telnyx call", () => {
  it("staffed line → offer → accept → parked fetch with X-Cape-Join → TeXML join; receipt keeps only the hash; binding under telnyx", async () => {
    const call = await waitingCaller();
    const a = await agent();
    const { credential, joinToken } = await acceptAndMint(a, call.interactionId);
    const res = await fetchJoin(agentLegInstruction(credential.identity, joinToken));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/xml; charset=utf-8");
    const doc = await res.text();
    const [leg] = await db.select().from(legs).where(eq(legs.role, "agent"));
    expect(leg).toMatchObject({ agentSessionId: a.agentSessionId, agentSessionGeneration: a.generation });
    expect(doc).toBe(`<?xml version="1.0" encoding="UTF-8"?><Response><Dial timeLimit="14400"><Conference statusCallback="${e.BASE_URL}/api/voice/telnyx/conference-status" statusCallbackEvent="start end join leave speaker" statusCallbackMethod="POST" endConferenceOnExit="false" startConferenceOnEnter="false" muted="false" participantLabel="${leg.id}" beep="false">${call.mediaSessionId}</Conference></Dial></Response>`);
    const [admission] = await db.select().from(admissions).where(eq(admissions.legId, leg.id));
    expect(admission).toMatchObject({ role: "agent", state: "admitted", mediaSessionId: call.mediaSessionId });
    const bindings = await db.select().from(adapterBindings).where(eq(adapterBindings.providerId, TX_AGENT.call));
    expect(bindings.map(b => [b.driver, b.providerScope, b.ourId])).toEqual([["telnyx", TX.account, leg.id]]);
    const [token] = await db.select().from(joinTokens);
    expect(token.usedAt).not.toBeNull();
    const [receipt] = await db.select().from(observationInbox).where(eq(observationInbox.eventType, "instruction-request:agent-join"));
    expect(receipt).toMatchObject({ state: "applied", signatureVerified: "yes" });
    const [raw] = await sql<{ driver: string; body: Record<string, unknown> }[]>`SELECT driver, body FROM raw_payloads WHERE id = ${receipt.rawPayloadRef}`;
    expect(raw.driver).toBe("telnyx");
    expect(raw.body).toMatchObject({ tokenHash: token.tokenHash, bodyRedacted: true,
      fieldPolicy: { id: "telnyx-agent-join-v2", omittedBody: { fieldCount: 1, names: ["SipHeader_X-Cape-Join"] } } });
    expect(JSON.stringify(raw)).not.toContain(joinToken);
    expect(new URLSearchParams(Buffer.from(raw.body.bytes as string, "base64").toString())).toEqual(new URLSearchParams({
      AccountSid: TX.account, CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, CallStatus: "in-progress", CallerId: credential.identity,
      CallingPartyType: "sip", ConnectionId: TX_AGENT.connection, Direction: "inbound", From: `sip:${credential.identity}@sip.telnyx.com`,
      FromSipUri: `${credential.identity}@sip.telnyx.com`, To: "cape-agent-join", ToSipUri: "cape-agent-join@sip.telnyx.com" }));
    expect(await listOffers("tnt_tx")).toEqual([]);

    // DV C3a: the agent leg's conference callback names the credential connection — ours, applied, not quarantined.
    expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status", conferenceEvent("participant-join",
      { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId,
        ParticipantLabel: leg.id, SequenceNumber: "2" })))).status).toBe(204);
    await correlateInbox(worker.engine);
    const joined = (await db.select().from(observations)).filter(o => o.type === "member.joined");
    expect(joined.map(o => o.legId)).toEqual(expect.arrayContaining([leg.id]));
    const quarantined = await db.select().from(observationInbox).where(eq(observationInbox.state, "quarantined"));
    expect(quarantined).toEqual([]);
    expect(telnyxRenderer.contentType).toBe("text/xml; charset=utf-8");
  });

  it("30 Sep real call: the captured parked fetch (Direction=inbound, scheme-less From) joins the session's offer", async () => {
    const call = await waitingCaller();
    const a = await agent();
    const { credential, joinToken } = await acceptAndMint(a, call.interactionId);
    const res = await fetchJoin(realAgentLeg(credential.identity, joinToken));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(`>${call.mediaSessionId}</Conference>`);
    const [leg] = await db.select().from(legs).where(eq(legs.role, "agent"));
    expect(leg).toMatchObject({ agentSessionId: a.agentSessionId });
    const [receipt] = await db.select().from(observationInbox).where(eq(observationInbox.eventType, "instruction-request:agent-join"));
    expect(receipt.state).toBe("applied");
  });

  it("30 Sep real call #2 (inbox 479): the probe fetch — From/FromSipUri = cape-probe@sip.telnyx.eu — joins the token's session, asking Telnyx nothing", async () => {
    const call = await waitingCaller();
    const a = await agent();
    const { joinToken } = await acceptAndMint(a, call.interactionId);
    fake.requests.length = 0;
    const res = await fetchJoin(probeAgentLeg(joinToken));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(`>${call.mediaSessionId}</Conference>`);
    expect(fake.requests).toEqual([]);
    const [leg] = await db.select().from(legs).where(eq(legs.role, "agent"));
    expect(leg).toMatchObject({ agentSessionId: a.agentSessionId, agentSessionGeneration: a.generation });
    const [receipt] = await db.select().from(observationInbox).where(eq(observationInbox.eventType, "instruction-request:agent-join"));
    expect(receipt.state).toBe("applied");
    const [raw] = await sql<{ body: Record<string, string> }[]>`SELECT body FROM raw_payloads WHERE id = ${receipt.rawPayloadRef}`;
    // The page's caller id stays on the receipt as evidence.
    expect(Object.fromEntries(new URLSearchParams(Buffer.from(raw.body.bytes, "base64").toString()))).toMatchObject({
      From: "cape-probe@sip.telnyx.eu", FromSipUri: "cape-probe@sip.telnyx.eu" });
  });

  it("the token is the credential: a forged From/FromSipUri, or another session's credential, joins the TOKEN's session (intended)", async () => {
    const call = await waitingCaller();
    const a = await agent();
    const b = await agent("bob@example.com");
    const { joinToken } = await acceptAndMint(a, call.interactionId);
    const other = await deviceTokenService(credentials)({ ...b });
    if (other.status !== "issued") throw new Error(other.reason);
    // Telnyx asserts nothing about the device that placed the leg (inbox 479), so the random, single-use,
    // short-lived token minted only to `a`'s authenticated console names the session and the offer.
    const res = await fetchJoin(agentLegInstruction(other.identity, joinToken, { From: "x@attacker.example", FromSipUri: "x@attacker.example" }));
    expect(res.status).toBe(200);
    const [leg] = await db.select().from(legs).where(eq(legs.role, "agent"));
    expect(leg).toMatchObject({ agentSessionId: a.agentSessionId });
  });

  it("an expired token, a spent token, and a tokenless leg are refused", async () => {
    const call = await waitingCaller();
    const a = await agent();
    const { credential, joinToken } = await acceptAndMint(a, call.interactionId);
    await sql`UPDATE join_tokens SET expires_at = clock_timestamp() - interval '1 second'`;
    expect(await (await fetchJoin(realAgentLeg(credential.identity, joinToken))).text()).toBe("token_expired");
    const next = await acceptService(worker.engine)({ ...a, interactionId: call.interactionId });
    if (next.status !== "accepted") throw new Error(next.reason);
    expect((await fetchJoin(realAgentLeg(credential.identity, next.joinToken, { CallSid: "v3:FreshLegFreshLegFreshL_0123" }))).status).toBe(200);
    expect(await (await fetchJoin(realAgentLeg(credential.identity, next.joinToken, { CallSid: "v3:SecondLegSecondLegSec_0123" }))).text()).toBe("token_spent");
    expect((await fetchJoin(realAgentLeg(credential.identity, null, { CallSid: "v3:NoTokenLegNoTokenLeg_0123" }))).status).toBe(403);
    expect(await acceptService(worker.engine)({ ...a, interactionId: call.interactionId })).toEqual({ status: "refused", reason: "offer_gone" });
    expect(await db.select().from(legs).where(eq(legs.role, "agent"))).toHaveLength(1);
  });

  it("another connection, a missing header, an unknown token, a replayed token and a stale session are all refused", async () => {
    const call = await waitingCaller();
    const a = await agent();
    const { credential, joinToken } = await acceptAndMint(a, call.interactionId);

    // Another connection on the same account: quarantined, no decision, token untouched.
    const other = await fetchJoin(agentLegInstruction(credential.identity, joinToken, { ConnectionId: TX.app }));
    expect(other.status).toBe(403);
    // No header: quarantined.
    expect((await fetchJoin(agentLegInstruction(credential.identity, null))).status).toBe(403);
    // A well-formed token nobody minted: quarantined.
    expect((await fetchJoin(agentLegInstruction(credential.identity, "u".repeat(43), { CallSid: "v3:UnknownLegUnknownLegU_0123" }))).status).toBe(403);
    expect((await db.select().from(joinTokens))[0].usedAt).toBeNull();
    const quarantined = await db.select().from(observationInbox).where(eq(observationInbox.state, "quarantined"));
    expect(quarantined).toHaveLength(3);

    // A reload supersedes the session: its token is refused, and the refusal spends it.
    const reclaimed = await claimSession(worker.engine, a.userId, null);
    expect(reclaimed.generation).toBe(a.generation + 1);
    const stale = await fetchJoin(agentLegInstruction(credential.identity, joinToken, { CallSid: "v3:StaleLegStaleLegStaleL_0123" }));
    expect(stale.status).toBe(409);
    expect(await stale.text()).toBe("stale_session");
    const replay = await fetchJoin(agentLegInstruction(credential.identity, joinToken, { CallSid: "v3:ReplayLegReplayLegReplay_0123" }));
    expect(await replay.text()).toBe("token_spent");
    expect(await db.select().from(legs).where(eq(legs.role, "agent"))).toEqual([]);
  });

  it("an open Telnyx line with an agent present is staffed: the caller waits in the conference, not voicemail", async () => {
    await staffTenant("tnt_tx");
    const res = await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()));
    const doc = await res.text();
    expect(doc).toContain("<Conference");
    expect(doc).not.toContain("<Record");
  });
});

/**
 * Review E0, reproduce-first: each test failed on 86939abf5.
 *
 * Slice 4 gave Telnyx hold and the menu (`slice4.int.test.ts`). A1/A2/B3 still
 * pin what a driver WITHOUT them does (`holdsMembers`/`answersMenus` false),
 * so here the Telnyx driver is switched back to its slice-3 declaration.
 */
describe("review E0: what a line on a driver without hold or menu does, and what the agent leg must prove", () => {
  beforeEach(() => { telnyxDriver.holdsMembers = false; telnyxDriver.answersMenus = false; });
  afterEach(() => { telnyxDriver.holdsMembers = true; telnyxDriver.answersMenus = true; });
  /** A staffed call with the agent's browser leg confirmed in the room. */
  async function joined() {
    const call = await waitingCaller();
    const a = await agent();
    const { credential, joinToken } = await acceptAndMint(a, call.interactionId);
    expect((await fetchJoin(agentLegInstruction(credential.identity, joinToken))).status).toBe(200);
    const [leg] = await db.select().from(legs).where(eq(legs.role, "agent"));
    expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status", conferenceEvent("participant-join",
      { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId,
        ParticipantLabel: leg.id, SequenceNumber: "2" })))).status).toBe(204);
    await correlateInbox(worker.engine);
    return { call, a, leg, credential };
  }
  const mutations = () => telnyxMutations(telnyxApi({ apiKey: "cape-integration-test-telnyx-key", base: fake.url }), TX.account, env().BASE_URL);
  const holdCommands = async () => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "member.hold");

  it("A1: Hold on Telnyx is refused hold_unsupported — no command, no span, nothing sent — and the credential says so", async () => {
    const { call, a, credential } = await joined();
    expect(credential).toMatchObject({ driver: "telnyx", holds: false });
    fake.requests.length = 0;
    expect(await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: true })).toEqual({ status: "refused", reason: "hold_unsupported" });
    expect(await holdCall(worker.engine, { ...a, interactionId: call.interactionId, hold: false })).toEqual({ status: "refused", reason: "hold_unsupported" });
    await dispatchHolds(worker.engine, worker.gate, mutations().hold);
    expect(await holdCommands()).toEqual([]);
    expect(await db.select().from(holdSpans)).toEqual([]);
    expect(fake.requests).toEqual([]);
  });

  it("A2: the agent leg drops on a staffed Telnyx call → no hold; the caller is re-queued, and max wait redirects them to voicemail", async () => {
    const { call, leg } = await joined();
    expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status", conferenceEvent("participant-leave",
      { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId,
        ParticipantLabel: leg.id, SequenceNumber: "3" })))).status).toBe(204);
    await correlateInbox(worker.engine);
    expect(await holdCommands()).toEqual([]);
    // Back on the never-stranded rails: a fresh visit with the queue's max wait, and the call offered for re-attach.
    const visits = await db.select().from(queueVisits).orderBy(queueVisits.enteredAt);
    expect(visits.map(v => [v.cause, v.state, v.exitReason])).toEqual([["entry", "left", "answered"], ["rescue", "waiting", null]]);
    expect(visits[1].maxWaitSeconds).toBe(120);
    expect((await listOffers("tnt_tx")).map(o => o.interactionId)).toEqual([call.interactionId]);
    // Nobody re-attaches: the rescue visit's max wait passes, and the caller is redirected to the voicemail document.
    await sweepQueueVisits(worker.engine);
    expect((await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue")))[0].state).toBe("waiting");
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '121 seconds' WHERE cause = 'rescue'`;
    await sweepQueueVisits(worker.engine);
    expect((await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue")))[0]).toMatchObject({ state: "left", exitReason: "timed-out", next: "voicemail" });
    fake.on("POST", /^\/v2\/texml\/Accounts\/[^/]+\/Calls\/[^/]+$/, () => ({ json: { sid: TX.call } }));
    fake.requests.length = 0;
    await dispatchRedirects(worker.engine, worker.gate, mutations().redirect);
    const posts = fake.requests.filter(r => r.method === "POST");
    expect(posts.map(r => r.path)).toEqual([`/v2/texml/Accounts/${TX.account}/Calls/${TX.call}`]);
    expect(posts[0].form.get("Texml")).toContain("<Record");
  });

  it("A2: a superseded console (a new claim) on Telnyx re-queues the caller instead of holding them", async () => {
    const { a } = await joined();
    await claimSession(worker.engine, a.userId, null);
    expect(await holdCommands()).toEqual([]);
    expect((await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue"))).map(v => v.state)).toEqual(["waiting"]);
  });

  it("A2: a caller the agent re-attaches to leaves the rescue visit answered, and is never redirected", async () => {
    const { call, a, leg } = await joined();
    expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status", conferenceEvent("participant-leave",
      { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId,
        ParticipantLabel: leg.id, SequenceNumber: "3" })))).status).toBe(204);
    await correlateInbox(worker.engine);
    const again = await acceptService(worker.engine)({ ...a, interactionId: call.interactionId });
    if (again.status !== "accepted") throw new Error(again.reason);
    const second = "v3:SecondLegSecondLegSecond_0123";
    expect((await fetchJoin(agentLegInstruction("gencred1AbCdEf", again.joinToken, { CallSid: second, CallSidLegacy: second }))).status).toBe(200);
    const [leg2] = (await db.select().from(legs).where(eq(legs.role, "agent"))).filter(l => l.id !== leg.id);
    expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status", conferenceEvent("participant-join",
      { CallSid: second, CallSidLegacy: second, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId,
        ParticipantLabel: leg2.id, SequenceNumber: "4" })))).status).toBe(204);
    await correlateInbox(worker.engine);
    expect((await db.select().from(queueVisits).where(eq(queueVisits.cause, "rescue")))[0]).toMatchObject({ state: "left", exitReason: "answered" });
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '1 hour'`;
    await sweepQueueVisits(worker.engine);
    expect((await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect")).toEqual([]);
  });

  it("B1: no browser credential is minted while the connection is not parked, not TeXML, or not webhooked to us; the check is cached", async () => {
    const a = await agent();
    for (const broken of [{ outbound: { call_parking_enabled: false } }, { webhook_api_version: "2" },
      { webhook_event_url: "https://elsewhere.example/hook" }, { webhook_event_failover_url: "https://elsewhere.example/fail" },
      // Review E1 B1: SIP-URI calls into the connection must be off. The live connection read `null` — not "disabled".
      { sip_uri_calling_preference: "unrestricted" }, { sip_uri_calling_preference: "internal" }, { sip_uri_calling_preference: null }]) {
      connection = { ...parkedConnection(), ...broken };
      const fresh = telnyxDeviceCredentials(telnyxApi({ apiKey: "cape-integration-test-telnyx-key", base: fake.url }), TX_AGENT.connection, AGENT_JOIN_URL);
      await expect(deviceTokenService(fresh)({ ...a })).rejects.toThrow(/^telnyx_connection_unsafe/);
      await expect(deviceTokenService(fresh)({ ...a, purpose: "preflight" })).rejects.toThrow(/^telnyx_connection_unsafe/);
      expect(store).toEqual([]);
    }
    connection = parkedConnection();
    fake.requests.length = 0;
    expect((await deviceTokenService(credentials)({ ...a })).status).toBe("issued");
    expect((await deviceTokenService(credentials)({ ...a })).status).toBe("issued");
    expect(fake.requests.filter(r => r.path.startsWith("/v2/credential_connections/")).map(r => r.method)).toEqual(["GET"]);
  });

  it("B2: an outbound leg, or another account, is refused before any decision; From/FromSipUri gate nothing", async () => {
    const call = await waitingCaller();
    const a = await agent();
    const { credential, joinToken } = await acceptAndMint(a, call.interactionId);
    const u = credential.identity;
    for (const [i, over] of ([
      { Direction: "outbound" },
      { AccountSid: "00000000-0000-4000-8000-000000000000" },
    ] as Record<string, string>[]).entries()) {
      const form = agentLegInstruction(u, joinToken, { CallSid: `v3:ForgedLegForgedLegForged_000${i}`, ...over });
      expect((await fetchJoin(form)).status, JSON.stringify(over)).toBe(403);
    }
    expect((await db.select().from(joinTokens))[0].usedAt).toBeNull();
    expect(await db.select().from(legs).where(eq(legs.role, "agent"))).toEqual([]);
    // A foreign SIP host and no FromSipUri at all: the genuine token still joins.
    const form = agentLegInstruction(u, joinToken, { From: `sip:${u}@attacker.example` });
    delete form.FromSipUri;
    expect((await fetchJoin(form)).status).toBe(200);
  });

  it("E1 B1: an outside call into the agents' connection carrying a live token is refused — it is not addressed to cape-agent-join", async () => {
    const call = await waitingCaller();
    const a = await agent();
    const { credential, joinToken } = await acceptAndMint(a, call.interactionId);
    // The reviewer's shape: a PSTN caller dialling the credential's SIP URI, with the token in X-Cape-Join.
    const res = await fetchJoin(probeAgentLeg(joinToken, { CallingPartyType: "pstn", From: "+15555550100", FromSipUri: "+15555550100@203.0.113.9:5060",
      To: credential.identity, ToSipUri: `${credential.identity}@sip.telnyx.com` }));
    expect(res.status).toBe(403);
    expect(await db.select().from(legs).where(eq(legs.role, "agent"))).toEqual([]);
    expect((await db.select().from(joinTokens))[0].usedAt).toBeNull();
    // The genuine leg, addressed to cape-agent-join on either edge, still joins with the same token.
    expect((await fetchJoin(probeAgentLeg(joinToken, { ToSipUri: "cape-agent-join@sip.telnyx.com" }))).status).toBe(200);
  });

  it("B3: a staffed menu-routed Telnyx number gets Cape's voicemail, not a 503", async () => {
    await staffTenant("tnt_tx");
    await db.update(numbers).set({ menuTemplate: "menu", menuSettings: { prompt: "For sales press 1.",
      options: [{ digit: "1", label: "Sales", target: { kind: "queue" } }], timeoutSeconds: 5 } }).where(eq(numbers.id, "num_tx"));
    const res = await incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", inboundInstruction()));
    expect(res.status).toBe(200);
    const doc = await res.text();
    expect(doc).toContain("<Record");
    expect(doc).toContain("Nobody is available");
    expect((await db.select().from(commands)).map(c => c.desiredEffect.kind)).toEqual(["voicemail.answer"]);
  });
});
