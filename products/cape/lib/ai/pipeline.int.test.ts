import { mkdtemp, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, sql as dsql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, sql } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { callFixture } from "@/lib/test/calls";
import { startFakeStt, type FakeStt } from "@/lib/test/fake-stt";
import { ensureProfileB } from "@/lib/engine/recording";
import { ensureProfileV } from "@/lib/engine/voicemail";
import { importCompletedSegments } from "@/lib/recording/import";
import { sweepRecordingRetention } from "@/lib/recording/retention";
import { synthWav } from "@/lib/recording/wav";
import { listCalls } from "@/lib/calls/query";
import { aiOutbox, aiRunner, listAiJobs, retryAiJob } from "./jobs";
import { transcribeHandler } from "./transcribe";
import { groqGatewayAdapter } from "./stt/groq";
import type { SttAdapter, SttSegment } from "./stt/types";
import { addNeverSend, aiPolicyView, putAiPolicy } from "./policy";
import { configureAiGate } from "./facts";
import { patchQueue } from "@/lib/admin/queue";
import { type GatewayState } from "./gateway";
import { CONNECT_ADMIN as TRANSCRIPTS_OFF } from "./gateway";
import { statusOf } from "@/lib/test/fake-llm";
// Twilio parity: Twilio deletes its copies after import too, which closes the A5 gate on a server with no
// backups. This file runs on Twilio and is about the pipeline, so it keeps the provider's copies (`off`): the gate is open.
const keptCopies = vi.hoisted(() => { const was = process.env.CAPE_PROVIDER_RECORDING_DELETE; process.env.CAPE_PROVIDER_RECORDING_DELETE = "off"; return was; });
afterAll(() => { if (keptCopies === undefined) delete process.env.CAPE_PROVIDER_RECORDING_DELETE; else process.env.CAPE_PROVIDER_RECORDING_DELETE = keptCopies; });

/**
 * Plan 05 A1, end to end on the loopback fake of Codefox Admin's transcriber (`POST /api/llm/transcribe`): a recording
 * imports, its AI verdict commits with the import, the job runs beside the tick on the shared outbox, and a two-lane
 * transcript lands — or the call says why not. With Admin connected every request goes to its gateway, which chooses
 * the model, prices it and holds Cape's limits; without it, nothing is sent (one LLM gateway
 * only). The fake hears tones (`lib/test/fake-stt.ts`):
 * 1 kHz is the caller, 2 kHz the agent, 3 kHz the hold chime.
 */
let f: Awaited<ReturnType<typeof callFixture>>;
let stt: FakeStt, storageDir: string;
const ADMIN = "usr_adminxxxxxxxxxxx";
const T0 = Date.parse("2026-10-11T09:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const tone = (hz: number, ...spans: [number, number][]) => (t: number) => (spans.some(([a, b]) => t >= a && t < b) ? 0.3 * Math.sin(2 * Math.PI * hz * t) : 0);
// 30 s: the caller at 1–4 s and 21–24 s; the agent at 5–8 s and 25–28 s; the hold chime on channel 2 at 10–20 s.
const CALL = () => synthWav(30, [tone(1000, [1, 4], [21, 24]), t => tone(2000, [5, 8], [25, 28])(t) + tone(3000, [10, 20])(t)]);
/** Codefox Admin's transcriber, at the fake. */
const gateway = (): SttAdapter => groqGatewayAdapter({ origin: stt.url, secret: "g".repeat(40) });
const runner = (a: SttAdapter | null = gateway()) => aiRunner(f.worker.engine, { transcribe: transcribeHandler(f.worker.engine, { stt: a, storageDir }) },
  { workerId: "test-worker" });
const pass = (r = runner()) => r.pass(() => false);
const allDue = () => sql`UPDATE job_outbox SET run_at = now() WHERE status IN ('pending', 'failed')`;

let n = 0;
/** A finished call with a stopped recording waiting to import, and its events: the recording's start, and (optionally) a hold. */
async function recordedCall(opts: { wav?: Buffer; channels?: 1 | 2; hold?: [number, number]; caller?: string } = {}) {
  const id = String(++n).padStart(16, "x"), interactionId = `int_${id}`, recordingId = `rec_${id}`, segmentId = `rsg_${id}`;
  const channels = opts.channels ?? 2, profileId = channels === 2 ? "twilio-b-customer-leg" : "twilio-v-voicemail";
  await db.insert(schema.interactions).values({ id: interactionId, tenantId: f.tenantId, clientId: "cli_calls", direction: "inbound", state: "closed",
    numberId: "num_calls", closedAt: new Date() });
  await db.insert(schema.callerNumbers).values({ interactionId, tenantId: f.tenantId, clientId: "cli_calls", startedAt: new Date(), numberClass: "presented", e164: opts.caller ?? "+27820000001" });
  await db.insert(schema.recordings).values({ id: recordingId, interactionId, profileId, mode: "auto", policyVersion: "t", noticeRequirement: "none",
    retentionClass: "t", state: "stopped" });
  const wav = opts.wav ?? (channels === 2 ? CALL() : synthWav(6, [tone(1000, [1, 5])]));
  await db.insert(schema.recordingSegments).values({ id: segmentId, recordingId, profileId, declaredChannels: channels,
    channelMap: channels === 2 ? { "1": "customer", "2": "agent" } : { "1": "customer" }, durationMs: channels === 2 ? 30_000 : 6_000 });
  await db.insert(schema.adapterBindings).values({ id: `bnd_${id}`, driver: "twilio", ourId: segmentId, ourKind: "recording_segment",
    providerId: `RE${id}`, providerScope: "AC" + "0".repeat(32) });
  const event = (type: string, payload: Record<string, unknown>, s: number) => sql`INSERT INTO call_events (id, tenant_id, client_id, interaction_id, type,
    payload, leader_epoch, recorded_at) VALUES (${`evt_${id}${type.length}${s}`.slice(0, 40)}, ${f.tenantId}, 'cli_calls', ${interactionId}, ${type},
    ${JSON.stringify(payload)}::jsonb, 1, ${at(s)})`;
  await event("recording.capturing", { segmentId, recordingId }, 2);
  if (opts.hold) { await event("hold.started", { spanId: "hsp_x" }, opts.hold[0]); await event("hold.ended", { spanId: "hsp_x" }, opts.hold[1]); }
  await importCompletedSegments(f.worker.engine, { storageDir, downloadRecording: async () => ({ status: 200, body: wav }) });
  return { interactionId, recordingId, segmentId };
}
/** Transcription switched on — the tenant's switch, nothing else: which model transcribes is Admin's to say. */
const aiOn = (over: Partial<typeof schema.aiPolicies.$inferInsert> = {}) =>
  db.insert(schema.aiPolicies).values({ tenantId: f.tenantId, transcribe: true, ...over })
    .onConflictDoUpdate({ target: schema.aiPolicies.tenantId, set: { transcribe: true, ...over } });
const callAiRow = async (segmentId: string) => (await db.select().from(schema.callAi).where(eq(schema.callAi.segmentId, segmentId)))[0];
const jobOf = async (segmentId: string) => (await db.execute<{ id: string; status: string; attempts: number; last_error: string | null; run_at: Date }>(
  dsql`SELECT id, status, attempts, last_error, run_at FROM job_outbox WHERE payload->>'segmentId' = ${segmentId}`))[0];
const texts = (t: typeof schema.transcripts.$inferSelect) => Object.fromEntries((t.channels ?? []).map(c => [c.channel, c.utterances.map(u => u.text)]));

beforeAll(async () => { stt = await startFakeStt(); });
afterAll(async () => { await stt.close(); });
beforeEach(async () => {
  f = await callFixture();
  stt.reset();
  storageDir = await mkdtemp(path.join(tmpdir(), "cape-ai-"));
  await ensureProfileB();
  await db.transaction(tx => ensureProfileV(tx));
  await db.insert(schema.users).values({ id: ADMIN, email: "admin@cape.test", name: "Ada Admin", role: "admin" });
});

describe("import → job → transcript (plan 05 A1)", () => {
  it("transcribes each channel on its own through Codefox Admin, cuts hold from channel 2, maps times onto the file, and keeps no words in the log", async () => {
    await aiOn();
    stt.model = "whisper-large-v3";
    const call = await recordedCall({ hold: [12, 22] }); // the chime at 10–20 s of the file
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "queued", ownershipGeneration: 1 });
    await pass();
    // Two requests, one per channel, to Admin's transcriber as app `cape` (and nowhere else); channel 2 lost its 10 s of hold.
    // Each asks for the transcribe tier and names no model: Admin routes it.
    expect(stt.requests.map(r => [r.path, r.headers["x-codefox-app"], r.fields.v, r.fields.model, r.fields.language, r.wav?.channels, r.wav?.durationMs]))
      .toEqual([["/api/llm/transcribe", "cape", "2", undefined, "en", 1, 30_000], ["/api/llm/transcribe", "cape", "2", undefined, "en", 1, 20_000]]);
    expect(stt.requests.every(r => r.fields.vocabulary === undefined)).toBe(true); // no words to expect saved, none sent
    expect(stt.requests.every(r => r.headers.authorization === undefined)).toBe(true); // no vendor key leaves this server
    const [t] = await db.select().from(schema.transcripts);
    expect(texts(t)).toEqual({ 1: ["caller words alpha", "caller words alpha"], 2: ["agent words bravo", "agent words bravo"] });
    // Times are the file's: the agent's second line (25 s) sat at 15 s of the cut audio.
    expect(t.channels!.map(c => c.utterances.map(u => Math.round(u.startMs / 1000)))).toEqual([[1, 21], [5, 25]]);
    expect(t).toMatchObject({ revision: 1, ownershipGeneration: 1, sttRoute: "gateway:transcribe", sttModel: "whisper-large-v3", holdCutMs: 10_000, redactions: {} });
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "ready" });
    expect((await jobOf(call.segmentId)).status).toBe("done");
    // What Admin answered, for the call's audit — never a price: Admin prices it (its `llm_usage`).
    const usage = await db.select().from(schema.aiUsage);
    expect(usage.map(u => [u.kind, u.route, u.model, u.audioMs, u.costUsd, u.costBasis])).toEqual([["stt", "gateway:transcribe", "whisper-large-v3", 30_000, null, null],
      ["stt", "gateway:transcribe", "whisper-large-v3", 20_000, null, null]]);
    // PD-2: the log holds ids and counts — never a word of the call.
    const log = JSON.stringify((await db.select().from(schema.callEvents)).map(e => [e.type, e.payload]));
    expect(log).toContain("transcript.ready");
    expect(log).not.toMatch(/alpha|bravo|chime/);
    expect((await listCalls({ id: ADMIN, role: "admin" })).find(c => c.interactionId === call.interactionId)?.ai).toEqual({ state: "ready", excludedReason: null, failureCode: null });
  });

  it("a voicemail is one lane, the caller's", async () => {
    await aiOn();
    const vm = await recordedCall({ channels: 1 });
    await pass();
    expect(stt.requests).toHaveLength(1);
    const [t] = await db.select().from(schema.transcripts).where(eq(schema.transcripts.segmentId, vm.segmentId));
    expect(t.channels!.map(c => [c.channel, c.role, c.utterances.length])).toEqual([[1, "customer", 1]]);
  });

  it("sends the tenant's words to expect with every lane, as saved in Settings → AI", async () => {
    await aiOn({ vocabulary: ["Codefox", "Cape AI"] });
    await recordedCall();
    await pass();
    expect(stt.requests).toHaveLength(2);
    expect(stt.requests.map(r => r.fields.vocabulary)).toEqual(["Codefox,Cape AI", "Codefox,Cape AI"]);
  });

  it("redacts before storage: an ID read out never reaches the table", async () => {
    await aiOn();
    const call = await recordedCall();
    const said = (seg: SttSegment) => ({ ...seg, text: "my ID is eight oh oh one oh one five oh oh nine oh eight seven" });
    const inner = gateway();
    const a: SttAdapter = { transcribe: async r => { const got = await inner.transcribe(r); return { ...got, segments: got.segments.map(said) }; } };
    await pass(runner(a));
    const [t] = await db.select().from(schema.transcripts);
    expect(JSON.stringify(t.channels)).not.toMatch(/eight oh/);
    expect(t.channels![0].utterances[0].text).toBe("my ID is [number removed]");
    expect(t.redactions).toEqual({ sa_id: 5 }); // two caller lines, two agent lines and the uncut chime, all "said" the ID
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "ready" });
  });
});

describe("exclusions are decided in the import and never reach Admin", () => {
  it("AI off (no policy row): 'Not sent to AI · AI is off', no job, zero requests", async () => {
    const call = await recordedCall();
    await pass();
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "excluded", excludedReason: "ai_off", jobId: null });
    expect(await jobOf(call.segmentId)).toBeUndefined();
    expect(stt.requests).toHaveLength(0);
    const events = await db.select().from(schema.callEvents).where(eq(schema.callEvents.type, "ai.excluded"));
    expect(events.map(e => e.payload)).toEqual([{ recordingId: call.recordingId, segmentId: call.segmentId, reason: "ai_off" }]);
  });

  it("the number's switch, the queue's switch, the never-send list and silence each keep a call away", async () => {
    await aiOn();
    await db.update(schema.numbers).set({ aiEnabled: false });
    const a = await recordedCall();
    await db.update(schema.numbers).set({ aiEnabled: true });
    await db.insert(schema.aiNeverSend).values({ id: "ans_xxxxxxxxxxxxxxxx", tenantId: f.tenantId, e164: "+27829999999", addedBy: ADMIN });
    const b = await recordedCall({ caller: "+27829999999" });
    const c = await recordedCall({ wav: synthWav(30, [tone(1000, [1, 2]), tone(2000, [5, 6])]) }); // 2 s of speech
    await pass();
    expect((await callAiRow(a.segmentId)).excludedReason).toBe("number_off");
    expect((await callAiRow(b.segmentId)).excludedReason).toBe("never_send");
    expect((await callAiRow(c.segmentId)).excludedReason).toBe("too_little_speech");
    expect(stt.requests).toHaveLength(0);
  });

  it("21 Oct 2026: Cape keeps no budget — spend recorded before 0083 never keeps a call away; Admin's limits are the ceiling", async () => {
    await aiOn();
    await db.insert(schema.aiUsage).values({ tenantId: f.tenantId, kind: "stt", route: "groq-whisper-large-v3-turbo", model: "whisper-large-v3-turbo",
      costUsd: "99999", costBasis: "billed" });
    const call = await recordedCall();
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "queued" });
    await pass();
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "ready" });
    expect(stt.requests).toHaveLength(2);
  });
});

describe("failures: retries, terminal codes, no fallback", () => {
  it("a gateway that is down is retried with backoff, and ends route_down after six attempts", async () => {
    await aiOn();
    const call = await recordedCall();
    stt.mode = "down";
    await pass();
    let job = await jobOf(call.segmentId);
    expect([job.status, job.attempts]).toEqual(["failed", 1]);
    expect(job.last_error).toMatch(/^route_down: Codefox Admin 503/);
    // A gateway that answered with an error, like a request that never answered, records nothing here: Admin meters it.
    expect(await db.select().from(schema.aiUsage)).toHaveLength(0);
    const wait = (new Date(job.run_at).getTime() - Date.now()) / 60_000;
    expect(wait).toBeGreaterThan(0.9); expect(wait).toBeLessThan(1.1); // 1² minutes
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "queued" }); // waiting out its backoff reads "Queued for AI"
    for (let i = 2; i <= 6; i++) { await allDue(); await pass(); }
    job = await jobOf(call.segmentId);
    expect([job.status, job.attempts]).toEqual(["dead", 6]);
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "failed", failureCode: "route_down" });
    expect(stt.requests).toHaveLength(6);
    expect(await listAiJobs(f.tenantId)).toEqual([expect.objectContaining({ id: job.id, status: "dead", code: "route_down", retryable: true, callState: "failed" })]);
    // Settings → AI's Retry: a new generation, fresh attempts; the gateway is back.
    stt.mode = "ok";
    const log = async () => {};
    expect(await retryAiJob({ userId: ADMIN, log }, f.tenantId, job.id)).toEqual({ status: "queued" });
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "queued", ownershipGeneration: 2, failureCode: null });
    await pass();
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "ready" });
    expect((await db.select().from(schema.transcripts))[0].ownershipGeneration).toBe(2);
  });

  it("a refusal is terminal at once: route_refused, one request", async () => {
    await aiOn();
    const call = await recordedCall();
    stt.mode = "refuse";
    await pass();
    expect((await jobOf(call.segmentId)).status).toBe("dead");
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "failed", failureCode: "route_refused" });
    expect(stt.requests).toHaveLength(1);
  });

  it("Codefox Admin not connected fails route_unconfigured, naming how to connect it", async () => {
    await aiOn();
    const call = await recordedCall();
    await pass(runner(null));
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "failed", failureCode: "route_unconfigured" });
    expect((await jobOf(call.segmentId)).last_error).toMatch(/^route_unconfigured: no transcriber: Cape is not connected to Codefox Admin's AI gateway \(CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET\)/);
    expect(stt.requests).toHaveLength(0);
  });

  it("our copy is the only audio: gone is audio_missing, changed is hash_mismatch, deleted is audio_deleted", async () => {
    await aiOn();
    const gone = await recordedCall(), changed = await recordedCall(), deleted = await recordedCall();
    const key = async (s: string) => path.join(storageDir, (await db.select().from(schema.recordingSegments).where(eq(schema.recordingSegments.id, s)))[0].storageKey!);
    await unlink(await key(gone.segmentId));
    await writeFile(await key(changed.segmentId), synthWav(1, [() => 0, () => 0]));
    await sql`UPDATE recording_segments SET storage_key = NULL, deleted_at = clock_timestamp(), deleted_reason = 'retention' WHERE id = ${deleted.segmentId}`;
    await pass(); await pass();
    expect(await callAiRow(gone.segmentId)).toMatchObject({ state: "failed", failureCode: "audio_missing" });
    expect(await callAiRow(changed.segmentId)).toMatchObject({ state: "failed", failureCode: "hash_mismatch" });
    expect(await callAiRow(deleted.segmentId)).toMatchObject({ state: "excluded", excludedReason: "audio_deleted" });
    expect(stt.requests).toHaveLength(0);
  });
});

describe("ownership generation (06 r2 [M3])", () => {
  it("a result from a superseded generation is discarded — what Admin answered is still recorded", async () => {
    await aiOn();
    const call = await recordedCall();
    stt.mode = "slow"; stt.slowMs = 50;
    stt.during = async () => { stt.during = null; await sql`UPDATE call_ai SET ownership_generation = ownership_generation + 1 WHERE segment_id = ${call.segmentId}`; };
    await pass();
    expect(await db.select().from(schema.transcripts)).toHaveLength(0);
    expect(await callAiRow(call.segmentId)).toMatchObject({ ownershipGeneration: 2, state: "transcribing" });
    expect((await db.select().from(schema.aiUsage)).length).toBe(1); // channel 2 was never sent
    expect((await jobOf(call.segmentId)).status).toBe("done");
  });

  it("switching AI off mid-request excludes the call and discards what comes back", async () => {
    await aiOn();
    const call = await recordedCall();
    stt.mode = "slow"; stt.slowMs = 50;
    const req = new Request("https://calls.test.invalid/api/admin/ai-policy", { headers: { "user-agent": "t" } });
    stt.during = async () => { stt.during = null; await putAiPolicy({ userId: ADMIN, req }, { CAPE_VOICE_DRIVER: "twilio" } as never, f.tenantId, { transcribe: false, redact: true }); };
    await pass();
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "excluded", excludedReason: "ai_off", ownershipGeneration: 2 });
    expect(await db.select().from(schema.transcripts)).toHaveLength(0);
    const [logged] = await db.select().from(schema.accessLog);
    expect(logged).toMatchObject({ action: "admin.ai_policy.update" });
  });

  it("a job whose engine stopped mid-request is reaped and re-leased; one aborted at shutdown goes back uncounted", async () => {
    await aiOn();
    const call = await recordedCall();
    const [crashed] = await aiOutbox.leaseJobs(db, "crashed-worker", 1);
    expect(crashed.attempts).toBe(1);
    await sql`UPDATE job_outbox SET lease_expires_at = now() - interval '1 second' WHERE id = ${crashed.id}`;
    stt.mode = "slow"; stt.slowMs = 200;
    const r = runner();
    const running = r.pass(() => false); // reaps, then leases it again (attempt 2)
    await new Promise(res => setTimeout(res, 100));
    r.abort();
    await running;
    const job = await jobOf(call.segmentId);
    expect([job.status, job.attempts]).toEqual(["pending", 1]);
    stt.mode = "ok";
    await pass();
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "ready" });
    expect((await jobOf(call.segmentId)).attempts).toBe(2);
  });
});

describe("D18 and A5", () => {
  it("retention deletes a transcript's text with its audio; the row and its counts stay", async () => {
    await aiOn();
    const call = await recordedCall();
    await pass();
    await sql`UPDATE recording_segments SET created_at = clock_timestamp() - interval '400 days' WHERE id = ${call.segmentId}`;
    await sweepRecordingRetention(f.worker.engine, { storageDir });
    const [t] = await db.select().from(schema.transcripts);
    expect(t).toMatchObject({ channels: null, deletedReason: "retention" });
    expect(t.audioSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("AI switches on only while recordings are backed up or the provider keeps its copies, and only once Codefox Admin can do the work", async () => {
    const req = new Request("https://calls.test.invalid/api/admin/ai-policy", { headers: { "user-agent": "t" } });
    const on = { transcribe: true, redact: true };
    const pair = { CODEFOX_AUTH_ORIGIN: "http://admin.test", CODEFOX_AUTH_FEED_SECRET: "s".repeat(40) };
    const ok: GatewayState = { reached: true, origin: pair.CODEFOX_AUTH_ORIGIN, status: statusOf() };
    const deleting = { CAPE_VOICE_DRIVER: "telnyx", ...pair } as never;
    expect(await putAiPolicy({ userId: ADMIN, req }, deleting, f.tenantId, on, { gateway: ok })).toEqual({ status: "refused", code: "backups_not_safe" });
    expect((await aiPolicyView(deleting, f.tenantId, undefined, { gateway: ok })).gate).toMatchObject({ canEnable: false, providerDeletion: "on", backups: { tone: "danger" } });
    // Not connected: no AI at all, said plainly with what to set — there is no key of this server's own to fall back on.
    const kept = { CAPE_VOICE_DRIVER: "telnyx", CAPE_PROVIDER_RECORDING_DELETE: "off" } as never;
    expect(await putAiPolicy({ userId: ADMIN, req }, kept, f.tenantId, on)).toEqual({ status: "refused", code: "transcription_unavailable", detail: TRANSCRIPTS_OFF });
    expect((await aiPolicyView(kept, f.tenantId)).transcription).toEqual({ model: null, via: null, reach: { ok: false, problem: "not_connected", blocking: true, detail: TRANSCRIPTS_OFF } });
    // Connected is the access feed's pair alone, as in Fennec — and connecting switches nothing on: until an
    // admin saves Settings → AI, the policy is off and no call is sent.
    const gateway = { CAPE_VOICE_DRIVER: "telnyx", CAPE_PROVIDER_RECORDING_DELETE: "off", ...pair } as never;
    expect(await aiPolicyView(gateway, f.tenantId, undefined, { gateway: ok })).toMatchObject({ saved: false,
      policy: { transcribe: false, summarise: false, redact: true }, transcription: { reach: { ok: true, problem: null } } });
    // A CAPE_LLM_GATEWAY left in an old .env is read by nothing: half the pair is still not connected.
    const halfPair = { CAPE_VOICE_DRIVER: "telnyx", CAPE_PROVIDER_RECORDING_DELETE: "off", CAPE_LLM_GATEWAY: "on", CODEFOX_AUTH_ORIGIN: "http://admin.test" } as never;
    expect(await putAiPolicy({ userId: ADMIN, req }, halfPair, f.tenantId, on)).toMatchObject({ status: "refused", code: "transcription_unavailable", detail: TRANSCRIPTS_OFF });
    // Admin holding no key for its transcription model is said, and switching on refused: no call could be transcribed.
    const noKey: GatewayState = { reached: true, origin: pair.CODEFOX_AUTH_ORIGIN, status: statusOf({ transcribe: { model: "whisper-large-v3-turbo", configured: false } }) };
    expect(await putAiPolicy({ userId: ADMIN, req }, gateway, f.tenantId, on, { gateway: noKey })).toMatchObject({ status: "refused", code: "transcription_unavailable",
      detail: expect.stringMatching(/^Foxden Admin \(http:\/\/admin\.test\) routes Cape's transcripts to whisper-large-v3-turbo but holds no key/) });
    const saved = await putAiPolicy({ userId: ADMIN, req }, gateway, f.tenantId, on, { gateway: ok });
    expect(saved.status === "ok" && saved.view).toMatchObject({ saved: true, policy: { transcribe: true, summarise: false, redact: true, languages: ["en"] },
      transcription: { model: "whisper-large-v3-turbo", reach: { ok: true, problem: null } },
      // What Admin routes Cape's summaries to, read from its status — never a model Cape chose.
      summaries: { model: "claude-opus-5-5", reach: { ok: true } },
      gateway: { reached: true, usageUrl: "http://admin.test/usage", limits: { dailyCalls: 3, dailyCallLimit: 500, configured: false, refusal: null } } });
    expect(saved.status === "ok" && Object.keys(saved.view.policy).sort()).toEqual(["languages", "redact", "summarise", "transcribe", "vocabulary"]); // no model, route or budget (0084: and the words to expect)
    expect(await db.select().from(schema.accessLog)).toHaveLength(1);
    // Admin not answering is shown, never refused on: the jobs meet it and fail visibly if it stays down.
    const silent: GatewayState = { reached: false, origin: pair.CODEFOX_AUTH_ORIGIN, problem: "gateway_unreachable" };
    const view = await aiPolicyView(gateway, f.tenantId, undefined, { gateway: silent });
    expect(view.gateway).toMatchObject({ reached: false, problem: expect.stringMatching(/didn't answer Cape's status check/), limits: null });
    expect(view.transcription.reach).toMatchObject({ ok: false, problem: "gateway_unreachable", blocking: false });
  });

  it("without Admin, a leftover vendor key switches nothing on: transcription and summaries both refuse, naming Admin", async () => {
    const req = new Request("https://calls.test.invalid/api/admin/ai-policy", { headers: { "user-agent": "t" } });
    const own = { ANTHROPIC_API_KEY: "sk-ant-own-key-not-real", AI_MODEL_BEST: "claude-sonnet-5", AI_TRANSCRIBE_API_KEY: "gsk-own-key-not-real",
      AI_TRANSCRIBE_API_URL: "https://api.groq.com/openai/v1/audio/transcriptions", AI_TRANSCRIBE_MODEL: "whisper-large-v3-turbo" };
    const ownKey = { CAPE_VOICE_DRIVER: "telnyx", CAPE_PROVIDER_RECORDING_DELETE: "off", ...own } as never;
    expect(await putAiPolicy({ userId: ADMIN, req }, ownKey, f.tenantId, { transcribe: true, redact: true })).toEqual({ status: "refused", code: "transcription_unavailable", detail: TRANSCRIPTS_OFF });
    expect(await putAiPolicy({ userId: ADMIN, req }, ownKey, f.tenantId, { transcribe: false, redact: true, summarise: true }))
      .toMatchObject({ status: "refused", code: "summaries_unavailable" });
    const view = await aiPolicyView(ownKey, f.tenantId);
    expect(view).toMatchObject({ transcription: { model: null, via: null, reach: { problem: "not_connected" } },
      summaries: { model: null, via: null, reach: { problem: "not_connected" } }, gateway: null });
    expect(JSON.stringify(view)).not.toContain(own.ANTHROPIC_API_KEY);
    // Connected, the same keys change nothing: Admin's, on the models its status says it routes to.
    const pair = { CODEFOX_AUTH_ORIGIN: "http://admin.test", CODEFOX_AUTH_FEED_SECRET: "s".repeat(40) };
    const both = { CAPE_VOICE_DRIVER: "telnyx", CAPE_PROVIDER_RECORDING_DELETE: "off", ...pair, ...own } as never;
    const ok: GatewayState = { reached: true, origin: pair.CODEFOX_AUTH_ORIGIN, status: statusOf() };
    expect(await aiPolicyView(both, f.tenantId, undefined, { gateway: ok })).toMatchObject({ summaries: { model: "claude-opus-5-5", via: "admin", reach: { ok: true } },
      transcription: { via: "admin", reach: { ok: true } } });
  });

  // Each status refusal's code (a limit, Cape switched off, no key for its transcripts) is gateway.test.ts's "ends a job
  // before sending on a refusal Admin has already said it would give"; one proves the job asks before any audio is sent.
  it("through the gateway, Admin's refusals end a transcription before any audio is sent, each as itself: a limit reached", async () => {
    await aiOn();
    const sent: string[] = [];
    const a = groqGatewayAdapter({ origin: "http://admin.test", secret: "g".repeat(40),
      fetchImpl: (async (url: string) => { sent.push(url); return new Response("{}", { status: 500 }); }) as unknown as typeof fetch });
    const status = statusOf({ limit: { allowed: false, code: "daily_call_limit_exceeded" } });
    const call = await recordedCall();
    const r = aiRunner(f.worker.engine, { transcribe: transcribeHandler(f.worker.engine, { stt: a, storageDir,
      gateway: async () => ({ reached: true, origin: "http://admin.test", status }) }) }, { workerId: "test-worker" });
    await r.pass(() => false);
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "failed", failureCode: "gateway_limit_reached" });
    expect(sent).toEqual([]);
  });
});

// Review 7b's proofs (`EC-build/7b-ai-pipeline/review-proofs/review7b.int.test.ts`), their final assertions inverted,
// and the ruling's own cases: eligibility judged again before every send, on Retry and after every admin change.
const objector = "+27821112222";
const admin = () => ({ userId: ADMIN, req: new Request("https://calls.test.invalid/api/admin/ai", { headers: { "user-agent": "t" } }) });
describe("review 7b C1: exclusions are judged again, not trusted from the import", () => {
  it("R-A1: a number put on the never-send list while its job waits in backoff is not sent again — the call says why", async () => {
    await aiOn();
    const call = await recordedCall({ caller: objector });
    stt.mode = "down";
    await pass();                                         // attempt 1: 503, backoff 1 min
    expect(stt.requests).toHaveLength(1);
    expect((await addNeverSend(admin(), f.tenantId, { e164: objector }, "ZA")).status).toBe("ok");
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "excluded", excludedReason: "never_send" });
    stt.mode = "ok"; stt.requests.length = 0;
    await allDue(); await pass();
    expect(stt.requests.length).toBe(0);
    expect(await db.select().from(schema.transcripts)).toHaveLength(0);
  });

  it("R-A1b: listed straight in the table (no admin route), the job's own check before sending stops it", async () => {
    await aiOn();
    const call = await recordedCall({ caller: objector });
    await db.insert(schema.aiNeverSend).values({ id: "ans_reviewzzzzzzzzz", tenantId: f.tenantId, e164: objector, addedBy: ADMIN });
    await pass();
    expect(stt.requests.length).toBe(0);
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "excluded", excludedReason: "never_send" });
    expect((await db.select().from(schema.callEvents).where(eq(schema.callEvents.type, "ai.excluded"))).map(e => e.payload.reason)).toEqual(["never_send"]);
  });

  it("R-A2: Retry judges the call again — on the never-send list (and its line off) it is refused, excluded, and nothing is sent", async () => {
    await aiOn();
    const call = await recordedCall({ caller: objector });
    stt.mode = "refuse";
    await pass();
    const job = await jobOf(call.segmentId);
    expect(job.status).toBe("dead");
    await db.insert(schema.aiNeverSend).values({ id: "ans_reviewyyyyyyyyy", tenantId: f.tenantId, e164: objector, addedBy: ADMIN });
    await db.update(schema.numbers).set({ aiEnabled: false });
    stt.mode = "ok"; stt.requests.length = 0;
    expect(await retryAiJob({ userId: ADMIN, log: async () => {} }, f.tenantId, job.id)).toEqual({ status: "excluded", reason: "number_off" });
    await allDue(); await pass();
    expect(stt.requests.length).toBe(0);
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "excluded", excludedReason: "number_off" });
  });

  it("a queue switched off while its call waits out a retry stops it, through the manager's own save", async () => {
    await aiOn();
    const queueId = "que_reviewxxxxxxxxx";
    await db.insert(schema.queues).values({ id: queueId, tenantId: f.tenantId, clientId: "cli_calls", name: "Support" });
    const call = await recordedCall();
    await sql`INSERT INTO queue_visits (id, tenant_id, client_id, interaction_id, queue_id, entered_at, max_wait_seconds, sl_threshold_seconds,
      short_abandon_seconds) VALUES ('qvs_reviewxxxxxxxxx', ${f.tenantId}, 'cli_calls', ${call.interactionId}, ${queueId},
      clock_timestamp(), 120, 20, 5)`;
    stt.mode = "down";
    await pass();
    expect(stt.requests).toHaveLength(1);
    await patchQueue(admin(), queueId, { aiEnabled: false }, f.tenantId);
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "excluded", excludedReason: "queue_off" });
    stt.mode = "ok"; stt.requests.length = 0;
    await allDue(); await pass();
    expect(stt.requests).toHaveLength(0);
  });

  it("R-B (I1): retention deleting the audio mid-request ends the work — nothing is kept, the call says why, D18 holds", async () => {
    await aiOn();
    const call = await recordedCall();
    stt.mode = "slow"; stt.slowMs = 20;
    stt.during = async () => {
      stt.during = null;
      await sql`UPDATE recording_segments SET created_at = clock_timestamp() - interval '400 days' WHERE id = ${call.segmentId}`;
      expect((await sweepRecordingRetention(f.worker.engine, { storageDir })).deleted).toBe(1);
    };
    await pass();
    const [seg] = await db.select().from(schema.recordingSegments).where(eq(schema.recordingSegments.id, call.segmentId));
    expect(seg.deletedAt).not.toBeNull();
    expect(await db.select().from(schema.transcripts)).toHaveLength(0);
    expect(stt.requests).toHaveLength(1);             // channel 2 was never sent
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "excluded", excludedReason: "audio_deleted" });
  });

  it("retention deleting the audio while the call is still queued cancels it, and nothing is ever sent", async () => {
    await aiOn();
    const call = await recordedCall();
    await sql`UPDATE recording_segments SET created_at = clock_timestamp() - interval '400 days' WHERE id = ${call.segmentId}`;
    await sweepRecordingRetention(f.worker.engine, { storageDir });
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "excluded", excludedReason: "audio_deleted" });
    await pass();
    expect(stt.requests).toHaveLength(0);
  });

  it("I1 on its own: a commit whose audio was deleted after the last send keeps nothing", async () => {
    await aiOn();
    const call = await recordedCall();
    stt.mode = "slow"; stt.slowMs = 20;
    let n = 0;
    stt.during = async () => {
      if (++n < 2) return;                                // the second lane: delete the audio row's file behind the job's back
      stt.during = null;
      await sql`UPDATE recording_segments SET deleted_at = clock_timestamp(), deleted_reason = 'retention', storage_key = NULL WHERE id = ${call.segmentId}`;
    };
    await pass();
    expect(await db.select().from(schema.transcripts)).toHaveLength(0);
    expect(await callAiRow(call.segmentId)).toMatchObject({ state: "excluded", excludedReason: "audio_deleted" });
  });

  it("R-C: with the backup gate red, AI stays on but is paused — new calls are not queued, and the screen says so", async () => {
    const pair = { CODEFOX_AUTH_ORIGIN: "http://admin.test", CODEFOX_AUTH_FEED_SECRET: "s".repeat(40) };
    const ok: GatewayState = { reached: true, origin: pair.CODEFOX_AUTH_ORIGIN, status: statusOf() };
    const kept = { CAPE_VOICE_DRIVER: "telnyx", CAPE_PROVIDER_RECORDING_DELETE: "off", ...pair } as never;
    expect((await putAiPolicy(admin(), kept, f.tenantId, { transcribe: true, redact: true }, { gateway: ok })).status).toBe("ok");
    const deleting = { CAPE_VOICE_DRIVER: "telnyx", ...pair } as never;
    configureAiGate(deleting);
    try {
      const view = await aiPolicyView(deleting, f.tenantId, undefined, { gateway: ok });
      expect([view.policy.transcribe, view.gate.canEnable]).toEqual([true, false]);
      expect((await putAiPolicy(admin(), deleting, f.tenantId, { transcribe: true, redact: true, summarise: false }, { gateway: ok })).status).toBe("ok");
      const call = await recordedCall();
      expect(await callAiRow(call.segmentId)).toMatchObject({ state: "excluded", excludedReason: "backups_not_safe" });
      await pass();
      expect(stt.requests).toHaveLength(0);
    } finally { configureAiGate(null); }
  });
});

describe("review 7b C2 end to end: a card read in groups across utterances never reaches the table", () => {
  it("four groups, four utterances, removed as one card", async () => {
    await aiOn();
    await recordedCall();
    let lane = 0;
    const groups: SttSegment[] = [["4111", 1], ["1111", 3.5], ["1111", 6], ["1111", 8.5]].map(([t, s]) =>
      ({ start: Number(s), end: Number(s) + 0.8, text: String(t), confidence: 0.9, noSpeechProb: null }));
    const a: SttAdapter = { transcribe: async r => { lane++; await r.onAnswered?.(r.durationMs, "whisper-large-v3-turbo");
      return { language: "en", model: "whisper-large-v3-turbo", segments: lane === 1 ? groups : [] }; } };
    await pass(runner(a));
    const [t] = await db.select().from(schema.transcripts);
    expect(JSON.stringify(t.channels)).not.toMatch(/4111|1111/);
    expect(t.redactions).toEqual({ card: 1 });
  });
});
