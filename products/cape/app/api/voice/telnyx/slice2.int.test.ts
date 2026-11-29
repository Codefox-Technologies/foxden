import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "next/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { calendarDays, calendars } from "@/lib/db/schema/calendar";
import { callEvents, interactions, legs } from "@/lib/db/schema/engine";
import { commands, operations } from "@/lib/db/schema/executor";
import { adapterBindings, observationInbox, observations, rawPayloads } from "@/lib/db/schema/observations";
import { reconciliationLookups } from "@/lib/db/schema/reconciliation";
import { recordingProfiles, recordingSegments, recordings } from "@/lib/db/schema/recordings";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { persistDelivery, resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { startFakeTelnyx, type FakeTelnyx } from "@/lib/test/fake-telnyx";
import { telnyxRequest } from "@/lib/test/telnyx";
import { callCompleted, inboundInstruction, recordingStatus, TX } from "@/lib/test/telnyx-fixtures";
import { acquireEngineLease } from "@/lib/engine/lease";
import { acquireExecutorLease, ExecutorGate } from "@/lib/executor/lease";
import { testIdentity } from "@/lib/test/worker";
import { decisionService } from "@/lib/worker/service";
import { planInboundCall } from "@/lib/voice/inbound";
import { configureVoicemail } from "@/lib/engine/voicemail";
import { applyPendingRecordingStatuses, FOREIGN_RECORDING_STATUS_TTL_SECONDS } from "@/lib/engine/recording";
import { correlateInbox } from "@/lib/engine/observe";
import { decide } from "@/lib/engine/decide";
import { queueTermination } from "@/lib/engine/reattach";
import { dispatchCleanup } from "@/lib/executor/cleanup";
import { reconcileUncertain } from "@/lib/executor/reconcile";
import { importCompletedSegments } from "@/lib/recording/import";
import { importOutageVoicemails } from "@/lib/recording/outage";
import { synthWav } from "@/lib/recording/wav";
import { listWorklist } from "@/lib/worklist/query";
import { configuredDriver, connectDriver, getDriver } from "@/lib/driver";
import { telnyxApi } from "@/lib/driver/telnyx/api";
import { telnyxMutations } from "@/lib/driver/telnyx/executor";
import { telnyxOutageListing } from "@/lib/driver/telnyx/outage";
import { telnyxReads } from "@/lib/driver/telnyx/reads";
import { telnyxRecordingDownload } from "@/lib/driver/telnyx/recording";
import { telnyxRenderer } from "@/lib/driver/telnyx/render";
import { connectTelnyx } from "@/lib/driver/telnyx";
import * as incoming from "./incoming/route";
import * as callStatusRoute from "./call-status/route";
import * as recordingStatusRoute from "./recording-status/route";
import * as voicemailDone from "./voicemail-done/route";

/**
 * Telnyx slice 2, reproduce-first: an instance with `CAPE_VOICE_DRIVER=telnyx`
 * answers a Telnyx call end to end — closed hours and "open, nobody available"
 * → the TeXML voicemail document → recording → worklist, exactly as on Twilio
 * — and the executor's reads, termination, recording download and outage
 * recovery run against a loopback fake of the Telnyx REST API. Requests come
 * in through the real `/api/voice/telnyx/*` routes, signed as Telnyx signs
 * (Ed25519 over `timestamp|raw form`); the instruction fetch and call-status
 * bodies are the captured TX-E4 shapes.
 */
const saved = vi.hoisted(() => {
  const keep = { CAPE_VOICE_DRIVER: process.env.CAPE_VOICE_DRIVER, TELNYX_ACCOUNT_SID: process.env.TELNYX_ACCOUNT_SID };
  process.env.CAPE_VOICE_DRIVER = "telnyx";
  process.env.TELNYX_ACCOUNT_SID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"; // = TX.account
  return keep;
});
vi.mock("@/lib/voice/inbound", () => ({ planInboundCall: vi.fn(), reportInboundDelivery: vi.fn() }));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));

const e = env();
const T = `/v2/texml/Accounts/${TX.account}`;
let fake: FakeTelnyx;
let worker: { engine: Awaited<ReturnType<typeof acquireEngineLease>>; executor: Awaited<ReturnType<typeof acquireExecutorLease>>; gate: ExecutorGate };

beforeAll(async () => { fake = await startFakeTelnyx(); });
afterAll(async () => {
  await fake.close();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); fake.reset();
  const engine = await acquireEngineLease(testIdentity());
  const executor = await acquireExecutorLease(testIdentity(), engine, async () => false);
  const gate = new ExecutorGate(executor);
  worker = { engine, executor, gate };
  // The worker a Telnyx instance runs: its scope is the Telnyx account.
  const plan = decisionService(engine, executor, { baseUrl: e.BASE_URL, accountSid: TX.account, planSecret: e.APP_SECRET });
  vi.mocked(planInboundCall).mockImplementation(ctx => gate.run(() => plan(ctx.inboxId)));
  vi.mocked(after).mockImplementation(() => {});
  configureVoicemail(e.BASE_URL);
  await db.insert(tenants).values({ id: "tnt_tx", name: "Codefox" });
  await db.insert(clients).values({ id: "cli_tx", tenantId: "tnt_tx", name: "Codefox" });
  await db.insert(numbers).values({ id: "num_tx", e164: TX.number, tenantId: "tnt_tx", clientId: "cli_tx", label: "Telnyx line", driver: "telnyx" });
  await db.insert(calendars).values({ id: "cal_tx", tenantId: "tnt_tx", name: "Codefox", timeZone: "Africa/Johannesburg",
    weekly: [1, 2, 3, 4, 5].map(day => ({ day, open: "08:00", close: "17:00" })), holidaySet: "za", holidayRule: "sunday-to-monday" });
});

const api = () => telnyxApi({ apiKey: "cape-integration-test-telnyx-key", base: fake.url });
async function forceCalendar(kind: "closed" | "open") {
  const [today] = await sql<{ d: string }[]>`SELECT to_char(clock_timestamp() AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD') AS d`;
  await db.insert(calendarDays).values({ id: "cdy_force", calendarId: "cal_tx", date: today.d, kind, reason: "test" });
}
async function call(form = inboundInstruction()) {
  return incoming.POST(telnyxRequest("/api/voice/telnyx/incoming", form));
}
async function segment() {
  const [s] = await db.select().from(recordingSegments);
  return s;
}
async function recStatus(segmentId: string, status: "in-progress" | "completed", over: Record<string, string> = {}) {
  const res = await recordingStatusRoute.POST(telnyxRequest(`/api/voice/telnyx/recording-status?segment=${segmentId}`, recordingStatus(status, over)));
  expect(res.status).toBe(204);
  await applyPendingRecordingStatuses(worker.engine);
}
async function hangUp(seq = "1") {
  expect((await callStatusRoute.POST(telnyxRequest("/api/voice/telnyx/call-status", callCompleted({ SequenceNumber: seq })))).status).toBe(204);
  await correlateInbox(worker.engine);
}
async function events(type: string) {
  return (await db.select().from(callEvents).orderBy(callEvents.logPosition)).filter(r => r.type === type);
}
const worklist = async () => (await listWorklist("tnt_tx", "open")).items;
const media = (body: Buffer) => { const asked: string[] = []; return { asked, transport: async (url: string) => { asked.push(url); return { status: 200, body }; } }; };

describe("slice 2: the instance runs on Telnyx", () => {
  it("the factory connects the Telnyx driver: account scope; since slice 3 the agents' credential connection is its join app", () => {
    expect(configuredDriver(e)).toBe("telnyx");
    expect(getDriver().id).toBe("telnyx");
    const c = connectDriver(e)!;
    expect(c).toMatchObject({ driver: "telnyx", scope: TX.account, region: null, joinApp: e.TELNYX_CONNECTION_ID });
    expect(c.deviceCredentials).not.toBeNull();
  });
});

describe("closed hours → voicemail (CH-1), end to end on Telnyx", () => {
  it("answers with TeXML voicemail, binds under the Telnyx account, records mono WAV, closes, lists it and imports one channel", async () => {
    await forceCalendar("closed");
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/xml; charset=utf-8");
    const doc = await res.text();
    const seg = await segment();
    const [command] = await db.select().from(commands);
    expect(command.desiredEffect.kind).toBe("voicemail.answer");
    expect(doc).toBe(telnyxRenderer.voicemail(command.desiredEffect.plan as never));
    expect(doc).toContain(`<Say voice="Polly.Ayanda-Neural">Thank you for calling. We are closed right now.`);
    expect(doc).toContain(`channels="single" format="wav" action="${e.BASE_URL}/api/voice/telnyx/voicemail-done"`);
    expect(doc).toContain(`recordingStatusCallback="${e.BASE_URL}/api/voice/telnyx/recording-status?segment=${seg.id}"`);
    const bindings = await db.select().from(adapterBindings).where(eq(adapterBindings.ourKind, "leg"));
    expect(bindings.map(b => [b.driver, b.providerScope, b.providerId])).toEqual([["telnyx", TX.account, TX.call]]);
    expect(seg.profileId).toBe("telnyx-v-voicemail");
    expect((await db.select().from(recordingProfiles))[0]).toMatchObject({ id: "telnyx-v-voicemail", driver: "telnyx", declaredChannels: 1, evidenceRef: null });
    expect((await events("inbound.plan_committed"))[0].payload).toMatchObject({ treatment: "voicemail", treatmentReason: "closed-hours", numberId: "num_tx" });

    // The <Record action> ends the call.
    const done = await voicemailDone.POST(telnyxRequest("/api/voice/telnyx/voicemail-done", { AccountSid: TX.account, CallSid: TX.call, ConnectionId: TX.app,
      RecordingSid: TX.recording, RecordingDuration: "5" }));
    expect(done.status).toBe(200);
    expect(await done.text()).toBe(`<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>`);

    await recStatus(seg.id, "in-progress");
    expect((await db.select().from(operations).where(eq(operations.id, command.operationId)))[0].state).toBe("effected");
    await recStatus(seg.id, "completed");
    expect(await events("voicemail.recorded")).toHaveLength(1);
    await hangUp();
    const [i] = await db.select().from(interactions);
    expect(i).toMatchObject({ state: "closed", outcome: "voicemail" });
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "voicemail", reason: "closed-hours", interactionId: i.id,
      numberLabel: "Telnyx line", callerNumber: TX.caller, voicemail: { segmentId: seg.id, durationMs: 5000, importState: "pending" } })]);

    // RC-5/RC-6 on Telnyx: a fresh media URL from the API, downloaded at once, the key never sent to the media host.
    fake.on("GET", new RegExp(`^${T}/Recordings/${TX.recording}\\.json$`), () => ({ json: { sid: TX.recording, status: "completed", channels: 1,
      media_url: "https://media.test.invalid/rec.wav?X-Amz-Expires=600" } }));
    const m = media(synthWav(5, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)]));
    await importCompletedSegments(worker.engine, { storageDir: await mkdtemp(path.join(tmpdir(), "cape-tx-")),
      downloadRecording: telnyxRecordingDownload(api(), TX.account, m.transport) });
    expect(m.asked).toEqual(["https://media.test.invalid/rec.wav?X-Amz-Expires=600"]);
    expect(fake.requests.map(r => [r.method, r.path, r.authorization])).toEqual([["GET", `${T}/Recordings/${TX.recording}.json`, "Bearer cape-integration-test-telnyx-key"]]);
    expect(await segment()).toMatchObject({ importState: "imported", declaredChannels: 1 });
  });

  /** A closed-hours voicemail recorded and completed at Telnyx, then imported from `body`. */
  async function importVoicemail(body: Buffer) {
    await forceCalendar("closed");
    expect((await call()).status).toBe(200);
    const seg = await segment();
    await recStatus(seg.id, "in-progress");
    await recStatus(seg.id, "completed");
    fake.on("GET", new RegExp(`^${T}/Recordings/${TX.recording}\\.json$`), () => ({ json: { sid: TX.recording, status: "completed", channels: 1,
      media_url: "https://media.test.invalid/rec.wav?X-Amz-Expires=600" } }));
    const dir = await mkdtemp(path.join(tmpdir(), "cape-tx-"));
    await importCompletedSegments(worker.engine, { storageDir: dir, downloadRecording: telnyxRecordingDownload(api(), TX.account, media(body).transport), attempts: 1 });
    return { seg: await segment(), dir };
  }

  it("founder's ruling 7 Oct: a wideband caller's 16 kHz voicemail (G.722 on-net, E8 failure 1) is imported as it is — stored byte for byte, analysed at 16 kHz", async () => {
    const body = synthWav(5, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)], 16000);
    const { seg, dir } = await importVoicemail(body);
    expect(seg).toMatchObject({ importState: "imported", declaredChannels: 1, durationMs: 5000, storageKey: `recordings/${seg.id}.wav` });
    expect((await readFile(path.join(dir, seg.storageKey!))).equals(body)).toBe(true);
    expect((await events("recording.imported"))[0].payload).toMatchObject({ faults: [], channels: 1, sampleRate: 16000 });
    expect(await events("recording.import_failed")).toEqual([]);
  });

  it("founder's ruling 7 Oct: any other rate is still refused (44.1 kHz)", async () => {
    const { seg } = await importVoicemail(synthWav(5, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)], 44100));
    expect(seg).toMatchObject({ importState: "failed", storageKey: null });
    expect((await events("recording.import_failed"))[0].payload).toMatchObject({ faults: ["sample_rate_44100"] });
  });

  it("a caller who hangs up during the message is a closed-hours missed call", async () => {
    await forceCalendar("closed");
    expect((await call()).status).toBe(200);
    await hangUp();
    expect((await db.select().from(interactions))[0].outcome).toBe("closed-hours");
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "missed", reason: "closed-hours", voicemail: null })]);
  });
});

describe("open, nobody available → voicemail (MW-2) on Telnyx", () => {
  it("an open line with no agent present answers with the no-agents voicemail", async () => {
    await forceCalendar("open");
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Nobody is available");
    const seg = await segment();
    await recStatus(seg.id, "in-progress");
    await recStatus(seg.id, "completed", { RecordingDuration: "7" });
    await hangUp();
    expect((await db.select().from(interactions))[0].outcome).toBe("voicemail");
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "voicemail", reason: "no-agents" })]);
  });

  // Real Telnyx voicemails: RecordingDuration 7 s for a 5.58 s WAV, and
  // 11 s for 6.5 s. Telnyx's duration is an upper bound, not the file's length.
  // Review E1 B2: an empty or near-empty file is not a delivered voicemail. 0 frames and under 0.5 s fail.
  // Reliability B dropped E1 B2's other floor, "a shortfall over 11 s is truncation": `trim="trim-silence"`
  // takes the caller's leading silence too, and Telnyx's `timeout` never ends a recording on it — 105 harness
  // voicemails, each the same intact 8 s tone, came in 2.4–13.9 s short of RecordingDuration (10–22 s). A file
  // cut in transit is refused by its own header instead (`wav_truncated`, below).
  // The whole table is `lib/recording/wav.test.ts`'s (`durationFault`); one row each way runs through a whole call here.
  it.each([[5.58, 7, "imported"], [0, 7, "failed"]] as const)("a %s s WAV Telnyx reports as %s s is %s", async (seconds, reported, state) => {
    await forceCalendar("open");
    expect((await call()).status).toBe(200);
    const seg = await segment();
    await recStatus(seg.id, "in-progress");
    await recStatus(seg.id, "completed", { RecordingDuration: String(reported) });
    await hangUp();
    fake.on("GET", new RegExp(`^${T}/Recordings/${TX.recording}\\.json$`), () => ({ json: { sid: TX.recording, status: "completed", channels: 1,
      media_url: "https://media.test.invalid/rec.wav" } }));
    const m = media(synthWav(seconds, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)]));
    await importCompletedSegments(worker.engine, { storageDir: await mkdtemp(path.join(tmpdir(), "cape-tx-")),
      downloadRecording: telnyxRecordingDownload(api(), TX.account, m.transport), attempts: 1 });
    expect(await segment()).toMatchObject({ importState: state });
  });

  it("the 8 Oct `closed` failure, real numbers: an intact 8.137 s message reported as 22 s (15:03:46.763 → 15:04:08.063) imports", async () => {
    await forceCalendar("closed");
    expect((await call()).status).toBe(200);
    const seg = await segment();
    await recStatus(seg.id, "in-progress");
    await recStatus(seg.id, "completed", { RecordingDuration: "22", RecordingStartTime: "2026-10-08T15:03:46.763088Z", RecordingEndTime: "2026-10-08T15:04:08.063087Z" });
    await hangUp();
    fake.on("GET", new RegExp(`^${T}/Recordings/${TX.recording}\\.json$`), () => ({ json: { sid: TX.recording, status: "completed", channels: 1,
      media_url: "https://media.test.invalid/rec.wav" } }));
    const m = media(synthWav(8.137, [t => 0.3 * Math.sin(2 * Math.PI * 1000 * t)]));
    await importCompletedSegments(worker.engine, { storageDir: await mkdtemp(path.join(tmpdir(), "cape-tx-")),
      downloadRecording: telnyxRecordingDownload(api(), TX.account, m.transport), attempts: 1 });
    expect(await segment()).toMatchObject({ importState: "imported", durationMs: 8137 });
    expect(await events("recording.import_failed")).toEqual([]);
  });

  it("a WAV cut short in transit (its header declares more audio than arrived) is refused by name", async () => {
    await forceCalendar("closed");
    expect((await call()).status).toBe(200);
    const seg = await segment();
    await recStatus(seg.id, "in-progress");
    await recStatus(seg.id, "completed", { RecordingDuration: "12" });
    await hangUp();
    fake.on("GET", new RegExp(`^${T}/Recordings/${TX.recording}\\.json$`), () => ({ json: { sid: TX.recording, status: "completed", channels: 1,
      media_url: "https://media.test.invalid/rec.wav" } }));
    const whole = synthWav(8, [t => 0.3 * Math.sin(2 * Math.PI * 1000 * t)]);
    const m = media(whole.subarray(0, 44 + 8000 * 2 * 3)); // 3 s of the 8 the header declares
    await importCompletedSegments(worker.engine, { storageDir: await mkdtemp(path.join(tmpdir(), "cape-tx-")),
      downloadRecording: telnyxRecordingDownload(api(), TX.account, m.transport), attempts: 1 });
    expect(await segment()).toMatchObject({ importState: "failed", storageKey: null });
    expect((await events("recording.import_failed"))[0].payload).toMatchObject({ faults: ["wav_truncated_48000_of_128000"] });
  });

  it("and without a message it is a no-agents missed call", async () => {
    await forceCalendar("open");
    expect((await call()).status).toBe(200);
    await hangUp();
    expect((await db.select().from(interactions))[0].outcome).toBe("rejected");
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "missed", reason: "no-agents" })]);
  });

  it("a redelivered instruction fetch for a call already planned is refused, never planned twice", async () => {
    await forceCalendar("open");
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(409);
    expect(await db.select().from(interactions)).toHaveLength(1);
  });
});

describe("what the Telnyx voice URL refuses — each an error status, so the call reaches the fallback", () => {
  const refusal = async () => {
    const [row] = await db.select({ inbox: observationInbox, raw: rawPayloads }).from(observationInbox)
      .innerJoin(rawPayloads, eq(rawPayloads.id, observationInbox.rawPayloadRef));
    return { state: row.inbox.state, disposition: row.raw.body?.disposition };
  };
  it.each([
    ["another TeXML app on the account", { ConnectionId: "5555" }, 403, "invalid_inbound_identity"],
    ["another account", { AccountSid: "0c5f1e2a-7d3b-4c8e-9a16-5b2f4e8d7c01" }, 403, "invalid_inbound_identity"],
    ["a Twilio call id", { CallSid: "CA" + "1".repeat(32) }, 403, "invalid_inbound_identity"],
    ["an outbound leg", { Direction: "outbound-api" }, 403, "invalid_inbound_identity"],
    ["a number that is not ours", { To: "+14155550100" }, 503, "unattributed:unknown_number"],
  ])("%s", async (_, over, status, reason) => {
    const res = await call(inboundInstruction(over));
    expect(res.status).toBe(status);
    expect(await refusal()).toEqual({ state: "quarantined", disposition: expect.objectContaining({ reason: expect.stringContaining(reason.split(":")[0]) }) });
    expect(await db.select().from(commands)).toEqual([]);
  });
  it("a Twilio number's call cannot be answered on the Telnyx route (05 ID-5)", async () => {
    await db.update(numbers).set({ driver: "twilio" }).where(eq(numbers.id, "num_tx"));
    expect((await call()).status).toBe(503);
    expect(await refusal()).toEqual({ state: "quarantined", disposition: expect.objectContaining({ reason: "number_driver_not_telnyx" }) });
  });
});

describe("the executor on Telnyx against a fake REST API (CAPE_TELNYX_API_BASE)", () => {
  async function voicemailCall() {
    await forceCalendar("closed");
    expect((await call()).status).toBe(200);
    const [leg] = await db.select().from(legs);
    const [i] = await db.select().from(interactions);
    const { commandId } = await decide(worker.engine, d => queueTermination(d, { tenantId: i.tenantId, clientId: i.clientId, interactionId: i.id }, leg.id));
    return commandId;
  }
  const command = async (id: string) => (await db.select().from(commands).where(eq(commands.id, id)))[0];
  const dispatchedAgo = (commandId: string, ms: number) => sql`UPDATE command_submissions SET pre_send_at = clock_timestamp() - ${ms} * interval '1 millisecond',
    dispatched_at = clock_timestamp() - ${ms} * interval '1 millisecond' WHERE command_id = ${commandId}`;

  it("leg.terminate-obsolete: one POST Status=completed with the bearer; a 5xx leaves it uncertain; the reconciler's call fetch settles it", async () => {
    const id = await voicemailCall();
    fake.on("POST", new RegExp(`^${T}/Calls/`), () => ({ status: 502 }));
    await dispatchCleanup(worker.engine, worker.gate, telnyxMutations(api(), TX.account, e.BASE_URL).terminate);
    expect(fake.requests.map(r => [r.method, r.path, r.form.toString(), r.authorization]))
      .toEqual([["POST", `${T}/Calls/${TX.call}`, "Status=completed", "Bearer cape-integration-test-telnyx-key"]]);
    expect((await command(id)).state).toBe("uncertain");

    fake.reset();
    fake.on("GET", new RegExp(`^${T}/Calls/(v3:[^/]+)$`), (_, m) => ({ json: { sid: m[1], status: "completed" } }));
    await dispatchedAgo(id, 11_000);
    await reconcileUncertain(worker.engine, worker.executor, telnyxReads(api(), TX.account, TX.app));
    expect((await command(id)).state).toBe("accepted");
    expect(fake.requests.map(r => [r.method, r.path])).toEqual([["GET", `${T}/Calls/${TX.call}`]]);
    expect((await db.select().from(reconciliationLookups))[0]).toMatchObject({ lookupKind: "telnyx.call.fetch", result: "found" });
  });

  it("a 200 accepts at once; the mutations refuse another account before sending anything", async () => {
    const id = await voicemailCall();
    fake.on("POST", new RegExp(`^${T}/Calls/`), () => ({ json: { status: "completed" } }));
    await dispatchCleanup(worker.engine, worker.gate, telnyxMutations(api(), TX.account, e.BASE_URL).terminate);
    expect((await command(id)).state).toBe("accepted");
    fake.reset();
    fake.on("POST", new RegExp(`^${T}/Calls/`), () => ({ json: { status: "in-progress" } }));
    await expect(telnyxMutations(api(), TX.account, e.BASE_URL).terminate({ accountSid: "0c5f1e2a-7d3b-4c8e-9a16-5b2f4e8d7c01", callSid: TX.call })).rejects.toThrow("cleanup_account_mismatch");
    await expect(telnyxMutations(api(), TX.account, e.BASE_URL).redirect({ accountSid: TX.account, callSid: TX.call, twiml: "<Response/>" })).resolves.toBeUndefined();
    expect(fake.requests.map(r => r.form.toString())).toEqual(["Texml=%3CResponse%2F%3E"]);
  });
});

// DY B1: the media host is a third party answering a pre-signed URL. A 403
// (expired link), 404/410 or 5xx is retried on a later pass with a URL the API
// issues afresh, with backoff, and fails only once the budget is spent. The read
// client, the download's every status and its back-off are unit-tested
// (`lib/driver/telnyx/reads.test.ts`, `recording.test.ts`); here, what the import makes of them.
describe("the recording download retries a refused media link with a fresh URL (DY B1)", () => {
  async function recordedVoicemail() {
    await forceCalendar("closed");
    expect((await call()).status).toBe(200);
    const seg = await segment();
    await recStatus(seg.id, "in-progress");
    await recStatus(seg.id, "completed", { RecordingDuration: "5" });
    await hangUp();
    let issued = 0;
    fake.on("GET", new RegExp(`^${T}/Recordings/${TX.recording}\\.json$`), () => ({ json: { sid: TX.recording, status: "completed", channels: 1,
      media_url: `https://media.test.invalid/rec.wav?X-Amz-Signature=${++issued}` } }));
    return seg;
  }
  const wav = synthWav(5, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)]);
  const scripted = (statuses: number[]) => {
    const asked: string[] = [];
    return { asked, transport: async (url: string) => { asked.push(url); const status = statuses[asked.length - 1] ?? 200;
      return { status, body: status === 200 ? wav : Buffer.from("<Error><Code>AccessDenied</Code></Error>") }; } };
  };
  // The download's own attempt budget is under test here, so the import's (Reliability B) is one attempt.
  // The driver's own media back-off is what these tests drive, so the import's not-ready back-off (review F1b, which
  // doubles from 10 s alongside it in production) is set to no wait here; its attempts still count.
  const pass = async (download: ReturnType<typeof telnyxRecordingDownload>) =>
    importCompletedSegments(worker.engine, { storageDir: await mkdtemp(path.join(tmpdir(), "cape-tx-")), downloadRecording: download, attempts: 1,
      notReadyRetrySeconds: 0 });

  it("an expired link (403) stays pending, and the next pass downloads a fresh URL and imports", async () => {
    await recordedVoicemail();
    const m = scripted([403, 200]);
    const download = telnyxRecordingDownload(api(), TX.account, m.transport, { attempts: 3, backoffMs: 0 });
    await pass(download);
    expect(await segment()).toMatchObject({ importState: "pending" });
    expect(await events("recording.import_failed")).toHaveLength(0);
    await pass(download);
    expect(m.asked).toEqual(["https://media.test.invalid/rec.wav?X-Amz-Signature=1", "https://media.test.invalid/rec.wav?X-Amz-Signature=2"]);
    expect(await segment()).toMatchObject({ importState: "imported" });
  });

  it("a media host that keeps answering 500 fails once the attempt budget is spent, with a fault that says so", async () => {
    const status = 500;
    await recordedVoicemail();
    const m = scripted([status, status, status]);
    const download = telnyxRecordingDownload(api(), TX.account, m.transport, { attempts: 3, backoffMs: 0 });
    await pass(download); await pass(download);
    expect(await segment()).toMatchObject({ importState: "pending" });
    await pass(download);
    expect(new Set(m.asked).size).toBe(3);
    expect(await segment()).toMatchObject({ importState: "failed" });
    expect((await events("recording.import_failed"))[0].payload).toMatchObject({ faults: [`media_http_${status}_after_3_attempts`] });
  });

  it("a status outside the retry set (401) still fails at once, as before", async () => {
    await recordedVoicemail();
    await pass(telnyxRecordingDownload(api(), TX.account, scripted([401]).transport, { attempts: 3, backoffMs: 0 }));
    expect(await segment()).toMatchObject({ importState: "failed" });
    expect((await events("recording.import_failed"))[0].payload).toMatchObject({ faults: ["http_401"] });
  });
});

describe("outage recovery through the Telnyx reads (00 §2.4, VM-1)", () => {
  const OUTAGE_CALL = "v3:OutageCallOutageCallOutageCallOutageCall0001";
  const REC = "7a1c2e3f-4b5d-4e6f-8a9b-0c1d2e3f4a5b";
  function providerLists(callSid = OUTAGE_CALL) {
    // Like the real API (seen live): next_page_uri names `Calls.json?…`, which 404s; `Calls?…` answers.
    fake.on("GET", new RegExp(`^${T}/Calls$`), req => req.query.get("Page") ? { json: { calls: [], next_page_uri: `${T}/Calls.json?Page=2` } }
      : { json: { calls: [{ sid: callSid, to: TX.number, from: TX.caller, status: "completed",
      start_time: "Wed, 30 Sep 2026 06:05:45 +0000", end_time: "Wed, 30 Sep 2026 06:06:30 +0000" }], next_page_uri: `${T}/Calls.json?Page=1&PageToken=abc` } });
    fake.on("GET", new RegExp(`^${T}/Calls\\.json$`), () => ({ status: 404 }));
    // Review EB B4: the number is on our TeXML app; decision D23: unchanged since before the call, as is the app, whose voice URL is ours.
    fake.on("GET", /^\/v2\/phone_numbers$/, req => ({ json: { data: [{ phone_number: req.query.get("filter[phone_number]"), connection_id: TX.app,
      updated_at: "2026-09-30T06:01:43.633Z" }] } }));
    fake.on("GET", new RegExp(`^/v2/texml_applications/${TX.app}$`), () => ({ json: { data: { id: TX.app, voice_url: `${e.BASE_URL}/api/voice/telnyx/incoming`,
      updated_at: "2026-09-30T05:41:57Z" } } }));
    fake.on("GET", new RegExp(`^${T}/Calls/[^/]+/Recordings\\.json$`), () => ({ json: { recordings: [
      { sid: REC, call_sid: callSid, source: "RecordVerb", status: "completed", channels: 1, duration: "9", start_time: "Wed, 30 Sep 2026 06:05:58 +0000" },
      { sid: "8b2d3f40-5c6e-4f70-9bac-1d2e3f4a5b6c", call_sid: callSid, source: "RecordVerb", status: "completed", channels: 2, duration: "9" },
      { sid: "9c3e4051-6d7f-4081-acbd-2e3f4a5b6c7d", call_sid: callSid, source: "DialVerb", status: "completed", channels: 1, duration: "9" },
    ] } }));
  }

  it("a voicemail the fallback Bin took while we were down becomes an outage voicemail on the worklist, and imports", async () => {
    providerLists();
    const report = await importOutageVoicemails(worker.engine, telnyxOutageListing(api(), TX.account, TX.app, e.BASE_URL), { lookbackHours: 24 });
    expect(report).toEqual({ callsSeen: 1, recordingsSeen: 1, recovered: 0, outageImported: 1, callsKnown: 0, capped: [] });
    const list = fake.requests.find(r => r.path === `${T}/Calls`)!;
    expect(list.query.get("To")).toBe(TX.number);
    // The real TeXML API refuses PageSize > 20 with a 422 (seen live not in the docs).
    expect(Number(list.query.get("PageSize"))).toBeLessThanOrEqual(20);
    expect(list.query.get("StartTime>")).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    const [i] = await db.select().from(interactions);
    expect(i).toMatchObject({ state: "closed", outcome: "voicemail", startedAt: new Date("2026-09-30T06:05:45Z") });
    const [b] = await db.select().from(adapterBindings).where(eq(adapterBindings.ourKind, "recording_segment"));
    expect([b.driver, b.providerScope, b.providerId]).toEqual(["telnyx", TX.account, REC]);
    expect(await segment()).toMatchObject({ profileId: "telnyx-v-voicemail", durationMs: 9000, outageRoutedHere: true });
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "voicemail", reason: "outage", callerNumber: TX.caller })]);
    // Idempotent on the recording's binding.
    expect(await importOutageVoicemails(worker.engine, telnyxOutageListing(api(), TX.account, TX.app, e.BASE_URL), { lookbackHours: 24 })).toMatchObject({ outageImported: 0 });

    fake.on("GET", new RegExp(`^${T}/Recordings/${REC}\\.json$`), () => ({ json: { status: "completed", media_url: "https://media.test.invalid/o.wav" } }));
    const m = media(synthWav(9, [t => 0.3 * Math.sin(2 * Math.PI * 440 * t)]));
    await importCompletedSegments(worker.engine, { storageDir: await mkdtemp(path.join(tmpdir(), "cape-tx-")), downloadRecording: telnyxRecordingDownload(api(), TX.account, m.transport) });
    expect(await segment()).toMatchObject({ importState: "imported" });
  });

  it("stage 3d: a busy day can't hide a voicemail — every page of the window is read, 20 at a time, and a call already read is not asked again", async () => {
    // 250 ended calls to our number, newest first as the API lists them; the fallback's voicemail is on the 241st.
    const calls = Array.from({ length: 250 }, (_, i) => ({ sid: `v3:Busy${String(i).padStart(4, "0")}${"x".repeat(32)}`, to: TX.number, from: TX.caller, status: "completed",
      start_time: new Date(Date.UTC(2026, 8, 30, 16) - i * 120_000).toUTCString().replace("GMT", "+0000"),
      end_time: new Date(Date.UTC(2026, 8, 30, 16) - i * 120_000 + 60_000).toUTCString().replace("GMT", "+0000") }));
    const voicemailCall = calls[240].sid;
    fake.on("GET", new RegExp(`^${T}/Calls$`), req => {
      const size = Number(req.query.get("PageSize")), page = Number(req.query.get("Page") ?? 0);
      if (size > 20) return { status: 422 }; // as the live API does
      const more = (page + 1) * size < calls.length;
      return { json: { calls: calls.slice(page * size, (page + 1) * size),
        next_page_uri: more ? `${T}/Calls.json?${new URLSearchParams({ ...Object.fromEntries(req.query), Page: String(page + 1) })}` : null } };
    });
    fake.on("GET", new RegExp(`^${T}/Calls\.json$`), () => ({ status: 404 }));
    fake.on("GET", /^\/v2\/phone_numbers$/, req => ({ json: { data: [{ phone_number: req.query.get("filter[phone_number]"), connection_id: TX.app, updated_at: "2026-09-29T06:01:43Z" }] } }));
    fake.on("GET", new RegExp(`^/v2/texml_applications/${TX.app}$`), () => ({ json: { data: { id: TX.app, voice_url: `${e.BASE_URL}/api/voice/telnyx/incoming`, updated_at: "2026-09-29T05:41:57Z" } } }));
    fake.on("GET", new RegExp(`^${T}/Calls/([^/]+)/Recordings\\.json$`), (_, m) => ({ json: { recordings: decodeURIComponent(m[1]) === voicemailCall
      ? [{ sid: REC, call_sid: voicemailCall, source: "RecordVerb", status: "completed", channels: 1, duration: "9", start_time: calls[240].start_time }]
      // Every other call has profile B's two-channel recording and nothing a fallback made.
      : [{ sid: "8b2d3f40-5c6e-4f70-9bac-1d2e3f4a5b6c", call_sid: decodeURIComponent(m[1]), source: "StartCallRecordingAPI", status: "completed", channels: 2 }] } }));
    const listing = telnyxOutageListing(api(), TX.account, TX.app, e.BASE_URL, () => Date.UTC(2026, 8, 30, 18));
    const report = await importOutageVoicemails(worker.engine, listing, { lookbackHours: 48 });
    expect(report).toEqual({ callsSeen: 250, recordingsSeen: 1, recovered: 0, outageImported: 1, callsKnown: 0, capped: [] });
    const pages = fake.requests.filter(r => r.path === `${T}/Calls`);
    expect(pages).toHaveLength(13);
    expect(pages.every(r => Number(r.query.get("PageSize")) === 20)).toBe(true);
    expect(await worklist()).toEqual([expect.objectContaining({ kind: "voicemail", reason: "outage" })]);
    // The next pass reads every page again, but asks for recordings only on the call that had a fallback's — the rest
    // were read long after they ended with none on them.
    const before = fake.requests.length;
    expect(await importOutageVoicemails(worker.engine, listing, { lookbackHours: 48 })).toEqual({ callsSeen: 250, recordingsSeen: 1, recovered: 0, outageImported: 0,
      callsKnown: 249, capped: [] });
    expect(fake.requests.slice(before).filter(r => r.path.endsWith("/Recordings.json")).map(r => decodeURIComponent(r.path))).toEqual([`${T}/Calls/${voicemailCall}/Recordings.json`]);
  });

  it("asks Telnyx only about the Telnyx numbers: a Twilio number's calls are not listed (DY C2, ID-5)", async () => {
    await db.insert(numbers).values({ id: "num_tw", e164: "+14155550100", tenantId: "tnt_tx", clientId: "cli_tx", label: "Twilio line", driver: "twilio" });
    providerLists();
    await importOutageVoicemails(worker.engine, telnyxOutageListing(api(), TX.account, TX.app, e.BASE_URL), { lookbackHours: 24 });
    expect(fake.requests.filter(r => r.path === `${T}/Calls` && !r.query.get("Page")).map(r => r.query.get("To"))).toEqual([TX.number]);
  });
});

describe("receipts never strand (DV B1/C6)", () => {
  it("a Telnyx call-status stranded before normalization is recovered by the connected driver's sweep", async () => {
    await forceCalendar("closed");
    expect((await call()).status).toBe(200);
    const r = await persistDelivery({ driver: "telnyx", eventType: "call-status", stableKey: null, signatureVerified: true,
      verification: { result: { valid: true, keyUsed: "current" }, validator: "cape-ed25519/v1", mode: "ed25519-timestamp-body", keyIds: {}, configId: "x" },
      receivedAt: new Date(), rawBody: Buffer.from(new URLSearchParams(callCompleted()).toString()), contentType: "application/x-www-form-urlencoded",
      url: `${e.BASE_URL}/api/voice/telnyx/call-status`, headers: {}, idempotencyToken: null });
    await connectTelnyx({ ...e, CAPE_TELNYX_API_BASE: fake.url })!.normalizePending();
    expect((await db.select().from(observations).where(eq(observations.inboxId, r.inboxId)))[0]).toMatchObject({ type: "leg.ended", ownershipState: "attributed" });
    await correlateInbox(worker.engine);
    expect((await db.select().from(interactions))[0].state).toBe("closed");
  });

  it("another driver's recording-status receipt is refused after an hour, not left pending for good; a fresh one waits", async () => {
    const twilio = (sid: string) => persistDelivery({ driver: "twilio", eventType: "recording-status", stableKey: `recording-status|AC|${sid}|completed`, signatureVerified: true,
      verification: { result: { valid: true, keyUsed: "current" }, validator: "twilio", mode: "form", keyIds: {}, configId: "x" },
      receivedAt: new Date(), rawBody: Buffer.from(`AccountSid=AC${"0".repeat(32)}&RecordingSid=${sid}&RecordingStatus=completed`),
      contentType: "application/x-www-form-urlencoded", url: `${e.BASE_URL}/api/voice/recording-status`, headers: {}, idempotencyToken: null });
    const old = await twilio("RE" + "1".repeat(32)), fresh = await twilio("RE" + "2".repeat(32));
    await sql`UPDATE observation_inbox SET received_at = received_at - ${FOREIGN_RECORDING_STATUS_TTL_SECONDS + 60} * interval '1 second' WHERE id = ${String(old.inboxId)}`;
    await applyPendingRecordingStatuses(worker.engine);
    const state = async (id: bigint) => (await db.select().from(observationInbox).where(eq(observationInbox.id, id)))[0].state;
    expect(await state(old.inboxId)).toBe("refused");
    expect(await state(fresh.inboxId)).toBe("pending");
    const [raw] = await db.select().from(rawPayloads).innerJoin(observationInbox, eq(observationInbox.rawPayloadRef, rawPayloads.id)).where(eq(observationInbox.id, old.inboxId));
    expect(raw.raw_payloads.body?.disposition).toEqual({ state: "refused", reason: "recording_status_not_instance_driver" });
    expect(await db.select().from(recordings)).toEqual([]);
  });
});
