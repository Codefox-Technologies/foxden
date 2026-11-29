import { readFileSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "next/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { callEvents } from "@/lib/db/schema/engine";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { commands, operations } from "@/lib/db/schema/executor";
import { adapterBindings, observationInbox } from "@/lib/db/schema/observations";
import { recordingPolicies } from "@/lib/db/schema/admin";
import { recordingProfiles, recordingSegments, recordings } from "@/lib/db/schema/recordings";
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
import { acceptService, agentJoinService, decisionService, deviceTokenService } from "@/lib/worker/service";
import { planAgentJoin, planInboundCall } from "@/lib/voice/inbound";
import { configureVoicemail, sweepQueueVisits } from "@/lib/engine/voicemail";
import { claimSession } from "@/lib/engine/agent";
import { correlateInbox } from "@/lib/engine/observe";
import { applyPendingRecordingStatuses, ensureProfileB, TELNYX_PROFILE_B } from "@/lib/engine/recording";
import { listOffers } from "@/lib/agent/session";
import { dispatchRecordingStarts, dispatchRedirects } from "@/lib/executor/cleanup";
import { importCompletedSegments, type ImportConfig } from "@/lib/recording/import";
import { synthWav } from "@/lib/recording/wav";
import { telnyxApi } from "@/lib/driver/telnyx/api";
import { telnyxDeviceCredentials } from "@/lib/driver/telnyx/device";
import { telnyxMutations } from "@/lib/driver/telnyx/executor";
import { telnyxRecordingDownload } from "@/lib/driver/telnyx/recording";
import * as incoming from "./incoming/route";
import * as agentJoin from "./agent-join/route";
import * as conferenceStatus from "./conference-status/route";
import * as recordingStatusRoute from "./recording-status/route";

/**
 * Telnyx slice 5, reproduce-first: profile B — a two-channel recording of the
 * customer's own call leg — on TeXML (DR §5 row 5, G4). Against a loopback fake
 * of the Telnyx API, signed as Telnyx signs.
 *
 * The recording is TeXML's "Request recording for a call"
 * (`POST …/Calls/{CallSid}/Recordings.json`, OpenAPI `StartTeXMLCallRecording`)
 * on the CUSTOMER's CallSid, `RecordingChannels=dual`, `RecordingTrack=both`:
 * "first leg on channel A, and the rest on channel B" — the recorded call is
 * the first leg, so the customer is channel 1 and everything they hear is
 * channel 2 (RP-7), whatever order anyone joined in. Started where Twilio's is
 * (the customer confirmed in the room), under the same experiment switch and
 * the same admin policy; imported, verified and classified by the same import.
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
const T = `/v2/texml/Accounts/${TX.account}`;
const START = new RegExp(`^${T}/Calls/([^/]+)/Recordings\\.json$`);
/** The profile-B recording's id at Telnyx (a UUID, as `StartTeXMLCallRecording` answers `sid`). */
const REC_B = "b08f0fa1-a32c-4218-b3b5-9cf78941ccac";
let fake: FakeTelnyx;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: Awaited<ReturnType<typeof acquireExecutorLease>>; gate: ExecutorGate };
let credentials: ReturnType<typeof telnyxDeviceCredentials>;
const AGENT_JOIN_URL = `${e.BASE_URL}/api/voice/telnyx/agent-join`;
/** How the fake answers the start: Telnyx's documented 200 body, or a status. */
let startReply: { status: number };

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
  fake.on("POST", /^\/v2\/telephony_credentials\/([^/]+)\/token$/, () => ({ status: 201, text: "eyJhbGciOiJIUzUxMiJ9.eyJzdWIiOiJ4In0.c2ln" }));
  fake.on("GET", /^\/v2\/credential_connections\/([^/]+)$/, () => ({ json: { data: { id: TX_AGENT.connection, webhook_event_url: AGENT_JOIN_URL,
    webhook_event_failover_url: "", webhook_api_version: "texml", sip_uri_calling_preference: "disabled",
    outbound: { call_parking_enabled: true, outbound_voice_profile_id: null } } } }));
  // OpenAPI `StartTeXMLCallRecording`'s documented 200 body.
  fake.on("POST", START, (_req, m) => startReply.status !== 200 ? { status: startReply.status } : ({ json: { account_sid: TX.account, call_sid: m[1],
    conference_sid: null, channels: 2, sid: REC_B, source: "StartCallRecordingAPI", track: "both", status: "in-progress",
    uri: `${T}/Calls/${m[1]}/Recordings/${REC_B}.json` } }));
}

beforeAll(async () => { fake = await startFakeTelnyx(); });
afterAll(async () => {
  await fake.close();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); fake.reset();
  startReply = { status: 200 };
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
  await ensureProfileB();
  await db.insert(tenants).values({ id: "tnt_tx", name: "Codefox" });
  await db.insert(clients).values({ id: "cli_tx", tenantId: "tnt_tx", name: "Codefox" });
  await db.insert(numbers).values({ id: "num_tx", e164: TX.number, tenantId: "tnt_tx", clientId: "cli_tx", label: "Telnyx line", driver: "telnyx" });
  await db.insert(calendars).values({ id: "cal_tx", tenantId: "tnt_tx", name: "Codefox", timeZone: "Africa/Johannesburg",
    weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" });
  const [today] = await sql<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS d`;
  await db.insert(calendarDays).values({ id: "cdy_force", calendarId: "cal_tx", date: today.d, kind: "open", reason: "test" });
});

const api = () => telnyxApi({ apiKey: KEY, base: fake.url });
const start = () => dispatchRecordingStarts(worker.engine, worker.gate, telnyxMutations(api(), TX.account, e.BASE_URL).startRecording);
const starts = () => fake.requests.filter(r => r.method === "POST" && START.test(r.path));
const startCommands = async () => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "recording.start");
const events = async (type: string) => (await db.select().from(callEvents).orderBy(callEvents.logPosition)).filter(r => r.type === type);
/** A profile-B status callback as `StartTeXMLCallRecording` sends it (OpenAPI `TexmlRecording*WebhookSchema`): no `?segment=`, source API, 2 channels. */
async function recStatus(status: "in-progress" | "completed" | "absent", over: Record<string, string> = {}) {
  const fields = recordingStatus(status === "absent" ? "in-progress" : status, { RecordingSid: REC_B, RecordingSource: "StartCallRecordingAPI",
    RecordingChannels: "2", ...over });
  if (status === "absent") fields.RecordingStatus = "absent";
  delete fields.RecordingUrl; // SendRecordingUrl=false
  const res = await recordingStatusRoute.POST(telnyxRequest("/api/voice/telnyx/recording-status", fields));
  expect(res.status).toBe(204);
  await applyPendingRecordingStatuses(worker.engine);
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
  return { mediaSessionId, legId, interactionId: offer.interactionId, doc };
}
async function agentAnswers(call: Awaited<ReturnType<typeof waitingCaller>>) {
  await db.insert(users).values({ id: "usr_annxxxxxxxxxxxxx", email: "ann@example.com", name: "Ann" });
  const a = { userId: "usr_annxxxxxxxxxxxxx", ...await claimSession(worker.engine, "usr_annxxxxxxxxxxxxx", null) };
  const token = await deviceTokenService(credentials)({ ...a });
  if (token.status !== "issued") throw new Error(token.reason);
  const accepted = await acceptService(worker.engine)({ ...a, interactionId: call.interactionId });
  if (accepted.status !== "accepted") throw new Error(accepted.reason);
  const res = await agentJoin.POST(telnyxRequest("/api/voice/telnyx/agent-join", agentLegInstruction(token.identity, accepted.joinToken)));
  expect(res.status).toBe(200);
  const legId = /participantLabel="(leg_[A-Za-z0-9]{16})"/.exec(await res.text())![1];
  expect((await conferenceStatus.POST(telnyxRequest("/api/voice/telnyx/conference-status", conferenceEvent("participant-join",
    { CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, ConnectionId: TX_AGENT.connection, FriendlyName: call.mediaSessionId,
      ParticipantLabel: legId, SequenceNumber: "2" })))).status).toBe(204);
  await correlateInbox(worker.engine);
}
/** The media host: one fixed body for every signed link. */
const media = (body: Buffer) => { const asked: string[] = []; return { asked, transport: async (url: string) => { asked.push(url); return { status: 200, body }; } }; };
/** One import pass. A fault is final on the first attempt here (`attempts: 1`): these tests are about the checks; the retries have their own. */
async function importWith(body: Buffer, mediaUrl = "https://media.test.invalid/rec-b.wav?X-Amz-Expires=600", retry: Pick<ImportConfig, "attempts" | "retryAfterSeconds"> = { attempts: 1 }) {
  fake.on("GET", new RegExp(`^${T}/Recordings/${REC_B}\\.json$`), () => ({ json: { sid: REC_B, status: "completed", channels: 2,
    source: "StartCallRecordingAPI", media_url: mediaUrl } }));
  const m = media(body), dir = await mkdtemp(path.join(tmpdir(), "cape-t5-"));
  await importCompletedSegments(worker.engine, { storageDir: dir, downloadRecording: telnyxRecordingDownload(api(), TX.account, m.transport), ...retry });
  return { ...m, dir };
}
/** Synthesized MP3s encoded as Telnyx's real call recording is (see `lib/recording/mp3.test.ts`). */
const mp3 = (name: string) => readFileSync(path.join(process.cwd(), "lib/recording/__fixtures__", name));
const MP3_URL = "https://media.test.invalid/rec-b.mp3?X-Amz-Expires=600";
const beep = (t: number) => Math.floor(t * 2) % 2 === 0;
const tone = (hz: number, on: (t: number) => boolean) => (t: number) => (on(t) ? 0.4 * Math.sin(2 * Math.PI * hz * t) : 0);

describe("slice 5: profile B on Telnyx — the customer's own leg, two channels", () => {
  it("declares its own profile, with G4's evidence for inbound and outbound calls (0079; RP-1, RP-4)", async () => {
    const profiles = await db.select().from(recordingProfiles);
    expect(profiles.map(p => p.id)).toEqual([TELNYX_PROFILE_B]);
    expect(profiles[0]).toMatchObject({ id: "telnyx-b-customer-leg", driver: "telnyx", declaredChannels: 2, startBoundary: "join",
      topologies: ["inbound-main-customer", "outbound-main-customer"], evidenceRef: expect.stringMatching(/^inbound-main-customer: customer on channel 1 in 296\/296 real Telnyx calls/) });
  });

  it("the customer confirmed in the room plans the recording; the executor sends ONE dual-channel start on the customer's CallSid, binds its sid, never sends again", async () => {
    const call = await waitingCaller();
    const [rec] = await db.select().from(recordings);
    expect(rec).toMatchObject({ state: "planned", profileId: TELNYX_PROFILE_B, interactionId: call.interactionId });
    const [seg] = await db.select().from(recordingSegments);
    expect(seg).toMatchObject({ profileId: TELNYX_PROFILE_B, declaredChannels: 2, channelMap: { "1": "customer", "2": "customer-hears" } });
    expect((await startCommands()).map(c => [c.state, c.desiredEffect.legId, c.desiredEffect.channels])).toEqual([["pending", call.legId, 2]]);

    await start();
    expect(starts().map(r => r.path)).toEqual([`${T}/Calls/${TX.call}/Recordings.json`]);
    expect(Object.fromEntries(starts()[0].form)).toEqual({ RecordingChannels: "dual", RecordingTrack: "both", PlayBeep: "false",
      RecordingStatusCallback: `${e.BASE_URL}/api/voice/telnyx/recording-status`, RecordingStatusCallbackMethod: "POST",
      RecordingStatusCallbackEvent: "in-progress completed absent", SendRecordingUrl: "false" });
    expect(starts()[0].authorization).toBe(`Bearer ${KEY}`);
    expect((await startCommands()).map(c => c.state)).toEqual(["accepted"]);
    const [binding] = await db.select().from(adapterBindings).where(eq(adapterBindings.ourKind, "recording_segment"));
    expect(binding).toMatchObject({ driver: "telnyx", providerScope: TX.account, providerId: REC_B, ourId: seg.id });

    fake.requests.length = 0;
    await start();
    expect(fake.requests).toEqual([]);
  });

  it("follows Telnyx's statuses and imports a verified two-channel file with the E4 verdict: customer on channel 1", async () => {
    await waitingCaller();
    await start();
    await recStatus("in-progress");
    expect((await db.select().from(recordings))[0].state).toBe("capturing");
    expect((await db.select().from(operations).where(eq(operations.kind, "start-recording")))[0].state).toBe("effected");
    expect((await db.select().from(observationInbox).where(eq(observationInbox.eventType, "recording-status"))).map(r => r.state)).toEqual(["applied"]);
    await recStatus("completed", { RecordingDuration: "4" });
    expect((await db.select().from(recordings))[0].state).toBe("stopped");
    expect((await events("recording.completed"))[0].payload).toMatchObject({ providerChannels: "2", durationSeconds: 4 });

    // The caller's 1 kHz probe on channel A (1), the agent's 2 kHz on B (2), alternating.
    const wav = synthWav(4, [tone(1000, beep), tone(2000, t => !beep(t))]);
    const m = await importWith(wav);
    expect(m.asked).toEqual(["https://media.test.invalid/rec-b.wav?X-Amz-Expires=600"]);
    const [seg] = await db.select().from(recordingSegments);
    expect(seg).toMatchObject({ importState: "imported", durationMs: 4000, storageKey: `recordings/${seg.id}.wav` });
    const [imported] = await events("recording.imported");
    expect(imported.payload).toMatchObject({ channels: 2, e4: expect.objectContaining({ verdict: "customer-on-channel-1" }) });
  });

  it("a hand-made call with no probe tones: the import's talk spans say which channel spoke when (the founder's proof)", async () => {
    await waitingCaller();
    await start();
    await recStatus("completed", { RecordingDuration: "6" });
    // The caller talks 0.5–2.5 s with the agent muted; the agent 3.5–5.5 s with the caller muted. Voice-ish: 300 Hz with a 4 Hz wobble.
    const voice = (from: number, to: number) => (t: number) => (t >= from && t < to ? 0.3 * Math.sin(2 * Math.PI * 300 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t)) : 0);
    await importWith(synthWav(6, [voice(0.5, 2.5), voice(3.5, 5.5)]));
    const [imported] = await events("recording.imported");
    expect(imported.payload).toMatchObject({ importState: "imported", e4: expect.objectContaining({ verdict: "no-probe" }) });
    expect((imported.payload as { talk: { spans: unknown } }).talk.spans).toEqual([{ channel: 1, fromMs: 500, toMs: 2500 }, { channel: 2, fromMs: 3500, toMs: 5500 }]);
  });

  it("a mono file under the two-channel profile fails the import (channel count from the profile, never a guess)", async () => {
    await waitingCaller();
    await start();
    await recStatus("completed", { RecordingDuration: "2" });
    await importWith(synthWav(2, [tone(1000, beep)]));
    expect((await db.select().from(recordingSegments))[0]).toMatchObject({ importState: "failed", storageKey: null });
    expect((await events("recording.import_failed"))[0].payload).toMatchObject({ faults: ["channels_1_declared_2"] });
  });

  it("an MP3 (all Telnyx serves for a REST-started call recording) is decoded and verified; the ORIGINAL is stored, hashed, and says which channel spoke", async () => {
    await waitingCaller();
    await start();
    await recStatus("completed", { RecordingDuration: "6" });
    const file = mp3("stereo-talk-8k.mp3");
    const m = await importWith(file, MP3_URL);
    expect(m.asked).toEqual([MP3_URL]);
    const [seg] = await db.select().from(recordingSegments);
    const sha256 = createHash("sha256").update(file).digest("hex");
    expect(seg).toMatchObject({ importState: "imported", storageKey: `recordings/${seg.id}.mp3`, sha256 });
    expect(Math.abs(seg.durationMs! - 6000)).toBeLessThan(250);
    expect((await readFile(path.join(m.dir, seg.storageKey!))).equals(file)).toBe(true);
    expect((await db.select().from(recordings))[0].state).toBe("imported");
    const [imported] = await events("recording.imported");
    expect(imported.payload).toMatchObject({ faults: [], channels: 2, format: "mp3", sampleRate: 8000, sha256, e4: expect.objectContaining({ verdict: "no-probe" }) });
    expect((imported.payload as { talk: { spans: Array<{ channel: number }> } }).talk.spans.map(s => s.channel)).toEqual([1, 2]);
  });

  // Reliability B: Telnyx's `RecordingDuration` is whole seconds that land up to ~0.9 s either side of its own
  // millisecond length (`RecordingEndTime − RecordingStartTime`, which is the v2 resource's `duration_millis`), and an MP3
  // decodes up to ~0.3 s longer than that length. Measured on 218 real two-channel recordings: decoded − RecordingDuration
  // ran −3164…+1136 ms (8 refused at > +1000), decoded − (end − start) ran −3284…+316 ms (none over). The real failure:
  // rsg_o4DcNqOKi4buwwsP, RecordingDuration 17, 11:52:32.000578 → 11:52:49.920581 (17 920 ms), 18 136 ms decoded.
  const REAL_SPAN = { RecordingDuration: "17", RecordingStartTime: "2026-10-08T11:52:32.000578Z", RecordingEndTime: "2026-10-08T11:52:49.920581Z" };
  const twoTone = (seconds: number) => synthWav(seconds, [tone(1000, beep), tone(2000, t => !beep(t))]);

  it("the bound is Telnyx's millisecond length, not its whole seconds: 18 136 ms against 17 s / 17 920 ms imports (the 8 Oct failure)", async () => {
    await waitingCaller();
    await start();
    await recStatus("completed", REAL_SPAN);
    expect((await db.select().from(recordingSegments))[0].durationMs).toBe(17920);
    expect((await events("recording.completed"))[0].payload).toMatchObject({ durationSeconds: 17, durationMs: 17920 });
    await importWith(twoTone(18.136));
    expect((await db.select().from(recordingSegments))[0]).toMatchObject({ importState: "imported", durationMs: 18136 });
    expect(await events("recording.import_failed")).toEqual([]);
  });

  it("a file more than 1 s longer than that length is still refused: 19 s against 17 920 ms", async () => {
    await waitingCaller();
    await start();
    await recStatus("completed", REAL_SPAN);
    await importWith(twoTone(19), MP3_URL, { attempts: 1 });
    expect((await db.select().from(recordingSegments))[0]).toMatchObject({ importState: "failed", storageKey: null });
    expect((await events("recording.import_failed"))[0].payload).toMatchObject({ faults: ["duration_19000_vs_17920"] });
  });

  it("a callback without the two times keeps the whole seconds, as before", async () => {
    await waitingCaller();
    await start();
    await recStatus("completed", { RecordingDuration: "17" });
    expect((await db.select().from(recordingSegments))[0].durationMs).toBe(17000);
  });

  // Reliability B: a refused file was final on the first pass, nothing alerted, and the call page said "Refresh to check again".
  it("a refused file is downloaded afresh and checked again before it is final; a pass inside the wait leaves it alone", async () => {
    await waitingCaller();
    await start();
    await recStatus("completed", { RecordingDuration: "2" });
    const mono = synthWav(2, [tone(1000, beep)]);
    expect((await importWith(mono, undefined, {})).asked).toHaveLength(1); // the defaults: 3 attempts, 60 s apart
    expect((await db.select().from(recordingSegments))[0]).toMatchObject({ importState: "pending", storageKey: null, durationMs: 2000 });
    expect((await db.select().from(recordings))[0].state).toBe("stopped");
    expect((await events("recording.import_retry")).map(r => r.payload)).toEqual([expect.objectContaining({ attempt: 1, of: 3, faults: ["channels_1_declared_2"] })]);
    expect(await events("recording.import_failed")).toEqual([]);
    expect((await importWith(mono, undefined, {})).asked).toEqual([]); // inside the wait: not even downloaded

    await importWith(mono, undefined, { retryAfterSeconds: 0 });
    expect((await db.select().from(recordingSegments))[0].importState).toBe("pending");
    await importWith(mono, undefined, { retryAfterSeconds: 0 });
    const [seg] = await db.select().from(recordingSegments);
    expect(seg).toMatchObject({ importState: "failed", storageKey: null });
    expect((await db.select().from(recordings))[0].state).toBe("failed");
    expect((await events("recording.import_retry")).map(r => (r.payload as { attempt: number }).attempt)).toEqual([1, 2]);
    const [failed] = await events("recording.import_failed");
    expect(failed.payload).toMatchObject({ attempts: 3, faults: ["channels_1_declared_2"] });
    const [alert] = await events("alert.raised");
    expect(alert).toMatchObject({ interactionId: failed.interactionId, payload: { kind: "recording_import_failed", segmentId: seg.id, faults: ["channels_1_declared_2"], attempts: 3 } });
    expect(await importWith(mono, undefined, { retryAfterSeconds: 0 })).toMatchObject({ asked: [] }); // final: never fetched again
  });

  it("a file cut short in transit passes on the next fresh download", async () => {
    await waitingCaller();
    await start();
    await recStatus("completed", { RecordingDuration: "4" });
    const whole = twoTone(4);
    await importWith(whole.subarray(0, 44 + 8000 * 4 * 2), undefined, { retryAfterSeconds: 0 }); // 2 s of the 4 its header declares
    expect((await events("recording.import_retry"))[0].payload).toMatchObject({ faults: ["wav_truncated_64000_of_128000"] });
    await importWith(whole, undefined, { retryAfterSeconds: 0 });
    expect((await db.select().from(recordingSegments))[0]).toMatchObject({ importState: "imported", durationMs: 4000 });
    expect(await events("recording.import_failed")).toEqual([]);
    expect(await events("alert.raised")).toEqual([]);
  });

  it("a failed start (5xx) is uncertain and never repeated (RP-5); Telnyx's own in-progress callback then binds it by CallSid (EX-17)", async () => {
    await waitingCaller();
    startReply = { status: 502 };
    await start();
    expect((await startCommands()).map(c => c.state)).toEqual(["uncertain"]);
    fake.requests.length = 0;
    await start();
    expect(starts()).toEqual([]);
    await recStatus("in-progress");
    expect((await events("recording.correlated"))[0].payload).toMatchObject({ by: "call-sid" });
    expect((await db.select().from(recordings))[0].state).toBe("capturing");
    expect((await startCommands()).map(c => c.state)).toEqual(["accepted"]);
  });

  it("`absent` (documented for this endpoint) fails the recording rather than quarantining the callback", async () => {
    await waitingCaller();
    await start();
    await recStatus("absent");
    expect((await db.select().from(recordings))[0].state).toBe("failed");
    expect(await events("recording.absent")).toHaveLength(1);
  });

  it("production (0079): no switch in the environment — the policy and the number decide, and the caller hears the notice before joining", async () => {
    const call = await waitingCaller();
    // The last thing said before the conference, in the caller's own committed document.
    expect(call.doc).toMatch(/>This call may be recorded for quality and training\.<\/Say><Dial /);
    const [joined] = (await events("inbound.plan_committed")).filter(e => (e.payload as { treatment: string }).treatment === "queue");
    expect(joined.payload).toMatchObject({ recordingNotice: "This call may be recorded for quality and training." });
    expect(await db.select().from(recordings)).toMatchObject([{ profileId: TELNYX_PROFILE_B, interactionId: call.interactionId, noticeRequirement: "spoken-before-join",
      noticeEvidence: [{ kind: "spoken-before-join", text: "This call may be recorded for quality and training." }] }]);
    await start();
    expect(starts().map(r => r.path)).toEqual([`${T}/Calls/${TX.call}/Recordings.json`]);
  });

  it("an answered call: the agent joining starts nothing more — one recording per interaction, on the customer's leg only", async () => {
    const call = await waitingCaller();
    await start();
    await agentAnswers(call);
    await start();
    expect(starts().map(r => r.path)).toEqual([`${T}/Calls/${TX.call}/Recordings.json`]);
    expect(await db.select().from(recordings)).toHaveLength(1);
  });
});

/**
 * Review E7 B2: profile B starts when the caller is confirmed in the room —
 * queue entry — so a caller nobody answers reaches max wait with it running,
 * and the redirect's voicemail `<Record>` would start a second recording on
 * the same call. Telnyx documents neither concurrent recordings on one call nor
 * whether a redirect stops a REST-started one. So the Telnyx redirect stops the
 * call's running recordings first (`UpdateTeXMLCallRecording`, `Status=stopped`),
 * then sends the document: the voicemail never depends on that behaviour.
 */
describe("E7 B2: max wait with profile B running — the call recording is stopped before the voicemail redirect", () => {
  const RECORDINGS = new RegExp(`^${T}/Calls/([^/]+)/Recordings\\.json$`);
  const STOP = new RegExp(`^${T}/Calls/([^/]+)/Recordings/([^/]+)\\.json$`);
  const CALL = new RegExp(`^${T}/Calls/([^/]+)$`);
  let listedRecordings: Array<{ sid: string; status: string; source: string }> | null;
  let stopStatus: number;
  beforeEach(() => {
    stopStatus = 200;
    listedRecordings = [{ sid: REC_B, status: "in-progress", source: "StartCallRecordingAPI" }];
    // OpenAPI `FetchTeXMLCallRecordings` (200 `recordings[]`) and `UpdateTeXMLCallRecording`.
    fake.on("GET", RECORDINGS, (_req, m) => listedRecordings ? { json: { recordings: listedRecordings.map(r => ({ ...r, account_sid: TX.account, call_sid: m[1],
      channels: 2 })), page: 0, page_size: 20 } } : { status: 500 });
    fake.on("POST", STOP, (req, m) => stopStatus !== 200 ? { status: stopStatus } : ({ json: { sid: m[2], call_sid: m[1], status: req.form.get("Status") } }));
    fake.on("POST", CALL, (_req, m) => ({ json: { sid: m[1] } }));
  });
  async function reachMaxWait() {
    await waitingCaller();
    await start();
    await recStatus("in-progress");
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '121 seconds'`;
    await sweepQueueVisits(worker.engine);
    expect((await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect")).toHaveLength(1);
    fake.requests.length = 0;
    await dispatchRedirects(worker.engine, worker.gate, telnyxMutations(api(), TX.account, e.BASE_URL).redirect);
    return fake.requests.filter(r => r.method === "POST").map(r => ({ path: r.path, form: Object.fromEntries(r.form) }));
  }

  it("stops the running profile-B recording, then redirects into the voicemail document", async () => {
    const sent = await reachMaxWait();
    expect(sent.map(r => r.path)).toEqual([`${T}/Calls/${TX.call}/Recordings/${REC_B}.json`, `${T}/Calls/${TX.call}`]);
    expect(sent[0].form).toEqual({ Status: "stopped" });
    expect(sent[1].form.Texml).toContain("<Record");
    expect((await db.select().from(commands)).filter(c => c.desiredEffect.kind === "call.redirect").map(c => c.state)).toEqual(["accepted"]);
  });

  it("telnyx-recheck: Telnyx's list never shows a running recording (empty here, as on the real line): the call's own profile-B recording is stopped anyway, then the redirect", async () => {
    listedRecordings = [];
    const sent = await reachMaxWait();
    expect(sent.map(r => r.path)).toEqual([`${T}/Calls/${TX.call}/Recordings/${REC_B}.json`, `${T}/Calls/${TX.call}`]);
    expect(sent[0].form).toEqual({ Status: "stopped" });
  });

  it("a recording already completed is left alone; the redirect goes", async () => {
    listedRecordings = [{ sid: REC_B, status: "completed", source: "StartCallRecordingAPI" }];
    expect((await reachMaxWait()).map(r => r.path)).toEqual([`${T}/Calls/${TX.call}`]);
  });

  it("the recordings list failing never strands the caller: our own recording is still stopped (telnyx-recheck), and the redirect goes", async () => {
    listedRecordings = null;
    expect((await reachMaxWait()).map(r => r.path)).toEqual([`${T}/Calls/${TX.call}/Recordings/${REC_B}.json`, `${T}/Calls/${TX.call}`]);
  });

  it("a stop Telnyx refuses (5xx) never strands the caller either: the redirect still goes", async () => {
    stopStatus = 502;
    expect((await reachMaxWait()).map(r => r.path)).toEqual([`${T}/Calls/${TX.call}/Recordings/${REC_B}.json`, `${T}/Calls/${TX.call}`]);
  });

  it("no profile-B recording on the call (recording off): no read, no stop — the redirect alone, as before", async () => {
    await db.insert(recordingPolicies).values({ tenantId: "tnt_tx", recordCalls: false, retentionDays: 365 });
    await waitingCaller();
    await sql`UPDATE queue_visits SET entered_at = entered_at - interval '121 seconds'`;
    await sweepQueueVisits(worker.engine);
    fake.requests.length = 0;
    await dispatchRedirects(worker.engine, worker.gate, telnyxMutations(api(), TX.account, e.BASE_URL).redirect);
    expect(fake.requests.map(r => `${r.method} ${r.path}`)).toEqual([`POST ${T}/Calls/${TX.call}`]);
  });
});
