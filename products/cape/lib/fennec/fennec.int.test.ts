import { createServer, type Server } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Plan 06 P1 (stage 9): every call goes to Fennec once, survives a crash, and is retried until Fennec takes it or says
 * no — against a fake Fennec that verifies with the shared `verifySignature` and parses with the shared schema, as the
 * real receiver does. The recording route Fennec plays from is checked here too.
 */
const SECRET = vi.hoisted(() => {
  const secret = "cape-fennec-pair-secret-0123456789abcdef";
  process.env.CAPE_FENNEC_SECRET = secret;
  // The file route reads the environment as the app does; the deliveries take the fake's real origin below.
  process.env.FENNEC_ORIGIN = "http://127.0.0.1:9";
  return secret;
});

const { sql, db } = await import("@/lib/db/client");
const { env } = await import("@/lib/config/env");
const { verifySignature, SIGNATURE_HEADER } = await import("@codefox/shared/contracts/hmac.ts");
const { codefoxEventSchema } = await import("@codefox/shared/contracts/events.ts");
const { fileFetchPayload, requestedByPayload, APP_HEADER, ORG_HEADER, REQUESTED_BY_HEADER, REQUESTED_BY_SIGNATURE_HEADER } = await import("@codefox/shared/contracts/files.ts");
const { signBody } = await import("@codefox/shared/contracts/hmac.ts");
const { TIMESTAMP_HEADER } = await import("@codefox/shared/contracts/feed-client.ts");
const { dispatchCleanup } = await import("@/lib/executor/cleanup");
const { callFixture } = await import("@/lib/test/calls");
const { hangUp, wrapUp } = await import("@/lib/engine/agent");
const { configureVoicemail, ensureProfileV } = await import("@/lib/engine/voicemail");
const { listAlerts } = await import("@/lib/lead/alerts");
const { putLink } = await import("@/lib/fennec/settings");
const { exportCalls, fennecRunner, fennecOutbox, sendAgain } = await import("@/lib/fennec/deliver");
const { GET: fileRoute } = await import("@/app/api/files/[objectId]/route");
const { recordings, recordingSegments } = await import("@/lib/db/schema/recordings");

type Reply = number | "hang";
const fake = { server: null as Server | null, origin: "", received: [] as Record<string, unknown>[], replies: [] as Reply[], bad: 0 };
beforeAll(async () => {
  fake.server = createServer((req, res) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      const reply = fake.replies.shift() ?? 202;
      if (reply === "hang") return; // never answers: the sender's timeout decides
      if (req.url !== "/api/webhooks/cape" || !verifySignature(raw, SECRET, req.headers[SIGNATURE_HEADER] as string | undefined ?? null)) {
        fake.bad++; res.writeHead(401).end(); return;
      }
      const parsed = codefoxEventSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) { fake.bad++; res.writeHead(400).end(); return; }
      if (reply >= 200 && reply < 300) fake.received.push(parsed.data);
      res.writeHead(reply, { "content-type": "application/json" }).end(JSON.stringify({ accepted: true }));
    });
  });
  await new Promise<void>(resolve => fake.server!.listen(0, "127.0.0.1", resolve));
  const address = fake.server!.address();
  fake.origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});
afterAll(async () => { await new Promise(resolve => fake.server?.close(resolve)); });

const CUSTOMER = "CA" + "1".repeat(32), A_LEG = "CA" + "9".repeat(32);
let f: Awaited<ReturnType<typeof callFixture>>;
const e = () => ({ ...env(), FENNEC_ORIGIN: fake.origin, CAPE_FENNEC_SECRET: SECRET });
/** `timeoutMs`: only the pass that meets a Fennec that never answers shortens the sender's own 10 s. Every other delivery
 * keeps it: under 300 ms for all of them, a busy CI box missed it twice in one test. */
const runner = (timeoutMs?: number) => fennecRunner(f.worker.engine, { storageDir: env().STORAGE_DIR, env: e(), timeoutMs, workerId: "test-fennec" });
const pass = (timeoutMs?: number) => runner(timeoutMs).pass(() => false);
const deliveries = () => sql<{ id: string; interaction_id: string; event_type: string; trigger: string | null; state: string; attempts: number;
  last_code: string | null; job_id: string | null }[]>`SELECT id, interaction_id, event_type, trigger, state, attempts, last_code, job_id
  FROM fennec_deliveries ORDER BY created_at, id`;
/** Every job of this runner due now, as if its backoff had run out. */
const due = () => sql`UPDATE job_outbox SET run_at = now() WHERE kind = 'fennec.deliver' AND status IN ('pending', 'failed')`;

async function linkOn(enabledAt = "2020-01-01T00:00:00Z") {
  await db.transaction(tx => putLink(tx, { tenantId: f.tenantId, clientId: "cli_calls", enabled: true, orgId: "org_codefox_ai", userId: ADMIN }));
  await sql`UPDATE fennec_links SET enabled_at = ${enabledAt}`;
}
let ADMIN: string;

/** An inbound call Ann answers and both leave: closed, handled. `beforeClose` runs once Ann has left, while the caller's leg
 * is still up (on a real line the caller's end can arrive seconds after hers). */
async function answeredCall(customer = CUSTOMER, agentLeg = A_LEG, beforeClose?: (ref: { userId: string; agentSessionId: string; generation: number;
  interactionId: string }) => Promise<void>) {
  const ann = await f.agent(`ann${customer.slice(-1)}@example.com`, "Ann");
  const c = await f.customerCall(customer);
  const joined = await f.answer(c, ann, agentLeg);
  const id = c.plan.interactionId;
  await hangUp(f.worker.engine, { userId: ann.userId, agentSessionId: ann.agentSessionId, generation: ann.generation, interactionId: id });
  await dispatchCleanup(f.worker.engine, f.worker.gate, async () => {});
  await f.conferenceEvent({ ...c.room, CallSid: agentLeg, ParticipantLabel: joined.plan.legId, StatusCallbackEvent: "participant-leave" });
  await beforeClose?.({ userId: ann.userId, agentSessionId: ann.agentSessionId, generation: ann.generation, interactionId: id });
  await f.conferenceEvent({ ...c.room, CallSid: c.callSid, ParticipantLabel: c.plan.legId, StatusCallbackEvent: "participant-leave" });
  await f.callStatus(c.callSid, "completed");
  await f.conferenceEvent({ ...c.room, StatusCallbackEvent: "conference-end" });
  const [row] = await sql`SELECT state FROM interactions WHERE id = ${id}`;
  if (row.state !== "closed") throw new Error("fixture: call not closed");
  return { id, ann, ref: { userId: ann.userId, agentSessionId: ann.agentSessionId, generation: ann.generation, interactionId: id } };
}
/** A caller who hung up before anyone answered. */
async function missedCall(customer = "CA" + "2".repeat(32)) {
  const c = await f.customerCall(customer);
  await f.conferenceEvent({ ...c.room, CallSid: c.callSid, ParticipantLabel: c.plan.legId, StatusCallbackEvent: "participant-leave" });
  await f.callStatus(c.callSid, "completed");
  await f.conferenceEvent({ ...c.room, StatusCallbackEvent: "conference-end" });
  return c.plan.interactionId;
}
/** That call, made into an outbound call the customer's line refused (busy): a placed attempt with its result. */
async function busyOutbound(id: string, ann: { agentSessionId: string }) {
  await sql`UPDATE interactions SET direction = 'outbound', outcome = 'busy' WHERE id = ${id}`;
  await sql`INSERT INTO call_admissions (id, tenant_id, client_id, interaction_id, phase, purpose, to_e164, from_number_id, verdict, profile_version)
    VALUES ('adm_fennecbusyxxxxxx', ${f.tenantId}, 'cli_calls', ${id}, 'decision', 'service', '+27820000001', 'num_calls', 'admitted', 't')`;
  await sql`INSERT INTO outbound_attempts (id, tenant_id, client_id, interaction_id, agent_session_id, to_e164, from_number_id, purpose, source,
      admission_id, placement, result, ended_at)
    VALUES ('att_fennecbusyxxxxxx', ${f.tenantId}, 'cli_calls', ${id}, ${ann.agentSessionId}, '+27820000001', 'num_calls', 'service', 'dialpad',
      'adm_fennecbusyxxxxxx', 'placed', 'busy', clock_timestamp())`;
}

beforeEach(async () => {
  f = await callFixture();
  configureVoicemail("https://calls.test.invalid");
  ADMIN = await f.user("admin@example.com", "Admin");
  fake.received = []; fake.replies = []; fake.bad = 0;
});

describe("which calls go, and when", () => {
  it("a wrapped-up call goes once, with its outcome, category and note — never a second time", async () => {
    await linkOn();
    const c = await answeredCall();
    await pass();
    expect(fake.received).toEqual([]); // ended, not yet wrapped up, not yet an hour
    expect(await wrapUp(f.worker.engine, { ...c.ref, outcome: "resolved", note: "Wants a quote by Friday." })).toEqual({ status: "recorded" });
    await pass();
    expect(fake.received).toHaveLength(1);
    expect(fake.received[0]).toMatchObject({ type: "call.completed", source: "cape", orgId: "org_codefox_ai", id: c.id, direction: "inbound",
      externalNumber: "+27820000001", line: "+27100000001", agentEmail: "ann1@example.com", result: "answered", fennecContactId: null,
      disposition: { code: "resolved", label: "Resolved", category: "positive" }, note: "Wants a quote by Friday.", campaign: null, recording: null });
    expect((fake.received[0] as { answeredAt: string | null }).answeredAt).not.toBeNull();
    expect(await deliveries()).toEqual([expect.objectContaining({ interaction_id: c.id, event_type: "call.completed", trigger: "wrap-up", state: "delivered",
      attempts: 1, last_code: "202" })]);
    // A corrected wrap-up, and pass after pass: still one.
    await wrapUp(f.worker.engine, { ...c.ref, outcome: "other", note: null });
    await pass(); await pass();
    expect(fake.received).toHaveLength(1);
    expect(await deliveries()).toHaveLength(1);
  });

  it("a wrap-up saved before the caller's end reached Cape still sends the call at once (real call, 15 Oct)", async () => {
    // P5's first real `fennec-pop`: the agent hung up and saved her wrap-up 8 s before Telnyx reported the caller's leg
    // over, so "a wrap-up after the call closed" never held and the call waited for the hour. The owner's wrap-up decides.
    await linkOn();
    const c = await answeredCall(CUSTOMER, A_LEG, async ref => {
      expect(await wrapUp(f.worker.engine, { ...ref, outcome: "resolved", note: "Saved before the caller's end" })).toEqual({ status: "recorded" });
    });
    await pass();
    expect(fake.received).toEqual([expect.objectContaining({ id: c.id, disposition: expect.objectContaining({ code: "resolved" }),
      note: "Saved before the caller's end" })]);
    expect((await deliveries())[0]).toMatchObject({ trigger: "wrap-up" });
  });

  it("an answered call with no wrap-up goes an hour after it ended, with no disposition", async () => {
    await linkOn();
    const c = await answeredCall();
    await pass();
    expect(fake.received).toEqual([]);
    await sql`UPDATE interactions SET closed_at = closed_at - interval '61 minutes' WHERE id = ${c.id}`;
    await pass();
    expect(fake.received).toEqual([expect.objectContaining({ id: c.id, result: "answered", disposition: null, note: null })]);
    expect((await deliveries())[0]).toMatchObject({ trigger: "no-wrap-up" });
  });

  it("a missed inbound call goes at once (D25): nobody answered, no agent", async () => {
    await linkOn();
    const id = await missedCall();
    await pass();
    expect(fake.received).toEqual([expect.objectContaining({ id, direction: "inbound", result: "missed", agentEmail: null, answeredAt: null,
      talkSec: 0, disposition: null })]);
    expect((await deliveries())[0]).toMatchObject({ trigger: "missed" });
  });

  it("a voicemail goes as a voicemail", async () => {
    await linkOn();
    const id = await missedCall();
    await db.transaction(tx => ensureProfileV(tx));
    await db.insert(recordings).values({ id: "rec_voicemailxxxxxxx", interactionId: id, profileId: "twilio-v-voicemail", mode: "auto", policyVersion: "t",
      noticeRequirement: "t", retentionClass: "t", legalHold: "no", state: "imported" });
    await db.insert(recordingSegments).values({ id: "rsg_voicemailxxxxxxx", recordingId: "rec_voicemailxxxxxxx", profileId: "twilio-v-voicemail",
      declaredChannels: 1, channelMap: { "1": "customer" }, importState: "imported", storageKey: "recordings/none.wav", sha256: "ab".repeat(32) });
    await sql`INSERT INTO worklist_items (id, tenant_id, client_id, interaction_id, number_id, kind, reason, segment_id)
      VALUES ('wli_fennecxxxxxxxxxx', ${f.tenantId}, 'cli_calls', ${id}, 'num_calls', 'voicemail', 'no-agents', 'rsg_voicemailxxxxxxx')`;
    await pass();
    expect(fake.received).toEqual([expect.objectContaining({ id, result: "voicemail" })]);
  });

  it("an outbound call nobody answered goes at once, saying how it ended", async () => {
    await linkOn();
    const ann = await f.agent("ann@example.com", "Ann");
    const id = await missedCall();
    await busyOutbound(id, ann);
    await pass();
    expect(fake.received).toEqual([expect.objectContaining({ id, direction: "outbound", result: "busy", answeredAt: null, disposition: null })]);
    expect((await deliveries())[0]).toMatchObject({ trigger: "unanswered" });
  });

  it("nothing goes with the link off, from before it was switched on, or for an internal call", async () => {
    const before = await missedCall();
    await pass();
    expect(await deliveries()).toEqual([]); // off
    await db.transaction(tx => putLink(tx, { tenantId: f.tenantId, clientId: "cli_calls", enabled: true, orgId: "org_codefox_ai", userId: ADMIN }));
    await pass();
    expect(await deliveries()).toEqual([]); // ended before the link was on: history never goes
    // Internal: the "customer" is one of our own lines.
    const internal = await missedCall("CA" + "3".repeat(32));
    await sql`UPDATE caller_numbers SET e164 = '+27100000001' WHERE interaction_id = ${internal}`;
    await pass();
    expect(await deliveries()).toEqual([]);
    expect(before).not.toBe(internal);
  });

  it("nothing at all without the pair secret, whatever the client's switch says", async () => {
    await linkOn();
    await missedCall();
    await fennecRunner(f.worker.engine, { storageDir: env().STORAGE_DIR, env: { ...e(), CAPE_FENNEC_SECRET: undefined } }).pass(() => false);
    expect(await deliveries()).toEqual([]);
  });
});

describe("delivery: retries, dead letters, crashes", () => {
  it("retries a 500 and a timeout on the outbox's backoff, then delivers", async () => {
    await linkOn();
    const id = await missedCall();
    fake.replies = [500];
    await pass();
    expect(await deliveries()).toEqual([expect.objectContaining({ state: "pending", attempts: 1, last_code: "500" })]);
    const [job] = await sql`SELECT status, run_at > now() + interval '1 minute' AS later FROM job_outbox WHERE kind = 'fennec.deliver'`;
    expect(job).toEqual({ status: "failed", later: true }); // 2^1 minutes
    fake.replies = ["hang"];
    await due(); await pass(300); // Fennec never answers: the sender gives up at its timeout
    expect(await deliveries()).toEqual([expect.objectContaining({ state: "pending", attempts: 2, last_code: "timeout" })]);
    await due(); await pass();
    expect(await deliveries()).toEqual([expect.objectContaining({ state: "delivered", attempts: 3, last_code: "202" })]);
    expect(fake.received.map(r => r.id)).toEqual([id]);
  });

  it("a 400 is dead at once — a contract bug, not a blip — and the leads are told; Send again delivers it", async () => {
    await linkOn();
    await missedCall();
    fake.replies = [400];
    await pass();
    const [d] = await deliveries();
    expect(d).toMatchObject({ state: "dead", attempts: 1, last_code: "400" });
    const { alerts } = await listAlerts();
    expect(alerts).toEqual([expect.objectContaining({ kind: "fennec_undelivered", title: "Fennec hasn't taken 1 call" })]);
    // A second dead delivery within the hour is not a second alert.
    await missedCall("CA" + "4".repeat(32));
    fake.replies = [422];
    await pass();
    expect((await listAlerts()).alerts).toHaveLength(1);
    expect(await db.transaction(tx => sendAgain(tx, f.tenantId, d.id))).toBe("queued");
    await pass();
    expect((await deliveries()).find(x => x.id === d.id)).toMatchObject({ state: "delivered", attempts: 1, last_code: "202" });
    expect(await db.transaction(tx => sendAgain(tx, f.tenantId, d.id))).toBe("not_dead");
  });

  it("dead after twelve attempts", async () => {
    await linkOn();
    await missedCall();
    fake.replies = [503];
    await pass();
    await sql`UPDATE job_outbox SET attempts = 11 WHERE kind = 'fennec.deliver'`;
    fake.replies = [503];
    await due(); await pass();
    expect(await deliveries()).toEqual([expect.objectContaining({ state: "dead", last_code: "503" })]);
    expect((await sql`SELECT status FROM job_outbox WHERE kind = 'fennec.deliver'`)[0].status).toBe("done");
  });

  it("an engine crash between the wrap-up and the POST still delivers: the job outlives the worker", async () => {
    await linkOn();
    const c = await answeredCall();
    await wrapUp(f.worker.engine, { ...c.ref, outcome: "resolved", note: null });
    expect(await exportCalls({ storageDir: env().STORAGE_DIR, env: e() })).toEqual({ completed: 1, analyzed: 0, deleted: 0 });
    // A worker leased the job and died holding it.
    const [crashed] = await fennecOutbox.leaseJobs(db, "crashed-worker", 1, undefined, ["fennec.deliver"]);
    expect(crashed).toBeDefined();
    await sql`UPDATE job_outbox SET lease_expires_at = now() - interval '1 second' WHERE id = ${crashed.id}`;
    await pass();
    expect(fake.received.map(r => r.id)).toEqual([c.id]);
    expect(await deliveries()).toEqual([expect.objectContaining({ state: "delivered" })]);
  });

  it("the AI runner never leases a delivery, and a delivery runner never leases AI work", async () => {
    await linkOn();
    await missedCall();
    await exportCalls({ storageDir: env().STORAGE_DIR, env: e() });
    const { aiOutbox, AI_JOB_KINDS } = await import("@/lib/ai/jobs");
    expect(await aiOutbox.leaseJobs(db, "ai", 5, undefined, AI_JOB_KINDS)).toEqual([]);
    await aiOutbox.enqueueJob(db, "ai.backfill", {}, { idempotencyKey: "ai.backfill:test" });
    expect((await fennecOutbox.leaseJobs(db, "fennec", 5, undefined, ["fennec.deliver"])).map(j => j.kind)).toEqual(["fennec.deliver"]);
  });
});

describe("call.analyzed and call.deleted", () => {
  async function transcribed(id: string) {
    await db.transaction(tx => ensureProfileV(tx));
    await db.insert(recordings).values({ id: "rec_fennecxxxxxxxxxx", interactionId: id, profileId: "twilio-v-voicemail", mode: "auto", policyVersion: "t",
      noticeRequirement: "t", retentionClass: "t", legalHold: "no", state: "imported" });
    await db.insert(recordingSegments).values({ id: "rsg_fennecxxxxxxxxxx", recordingId: "rec_fennecxxxxxxxxxx", profileId: "twilio-v-voicemail",
      declaredChannels: 2, channelMap: { "1": "customer", "2": "mix" }, importState: "imported", storageKey: "recordings/fennec.wav", sha256: "ab".repeat(32) });
    await sql`INSERT INTO call_ai (segment_id, interaction_id, tenant_id, client_id, state) VALUES ('rsg_fennecxxxxxxxxxx', ${id}, ${f.tenantId}, 'cli_calls', 'ready')`;
    await sql`INSERT INTO transcripts (id, segment_id, interaction_id, tenant_id, client_id, revision, ownership_generation, stt_route, stt_model, channels, audio_sha256)
      VALUES ('trn_fennecxxxxxxxxxx', 'rsg_fennecxxxxxxxxxx', ${id}, ${f.tenantId}, 'cli_calls', 1, 1, 'groq-whisper-large-v3-turbo', 'whisper',
        ${JSON.stringify([{ channel: 1, role: "customer", utterances: [{ startMs: 0, endMs: 900, text: "Hello.", lang: "en", confidence: null }] },
          { channel: 2, role: "agent", utterances: [{ startMs: 1000, endMs: 2000, text: "Hi, Codefox.", lang: "en", confidence: null }] }])}::jsonb, ${"ab".repeat(32)})`;
  }

  it("waits for its call.completed to be taken, then sends the transcript", async () => {
    await linkOn();
    const c = await answeredCall();
    await transcribed(c.id);
    fake.replies = [500];
    await wrapUp(f.worker.engine, { ...c.ref, outcome: "resolved", note: null });
    await pass(); // completed is queued and fails once
    expect((await deliveries()).map(d => d.event_type)).toEqual(["call.completed"]);
    await due(); await pass(); // completed taken; analyzed queued on the next pass
    await pass();
    expect(fake.received.map(r => r.type)).toEqual(["call.completed", "call.analyzed"]);
    expect(fake.received[1]).toMatchObject({ id: "trn_fennecxxxxxxxxxx", callId: c.id, transcript: "Customer: Hello.\nAgent: Hi, Codefox.", summary: null,
      language: "en" });
    await pass();
    expect(fake.received).toHaveLength(2);
    // Settings → Fennec's "calls in Fennec" counts the call once, not its two deliveries.
    expect((await (await import("@/lib/fennec/admin")).fennecView(f.tenantId)).counts).toMatchObject({ delivered: 1 });
  });

  it("retention's deletion goes as call.deleted, and Cape's own copy of what it sent goes with it", async () => {
    await linkOn();
    const id = await missedCall();
    await pass();
    expect(fake.received).toHaveLength(1);
    await transcribed(id);
    await sql`UPDATE recording_segments SET deleted_at = now(), deleted_reason = 'retention', storage_key = NULL`;
    await sql`UPDATE transcripts SET channels = NULL, deleted_at = now(), deleted_reason = 'retention'`;
    await f.worker.engine && (await import("@/lib/engine/decide")).decide(f.worker.engine, d => d.event("recording.deleted",
      { recordingId: "rec_fennecxxxxxxxxxx", segmentId: "rsg_fennecxxxxxxxxxx", reason: "retention" }, { tenantId: f.tenantId, clientId: "cli_calls", interactionId: id }));
    await pass();
    expect(fake.received.map(r => r.type)).toEqual(["call.completed", "call.deleted"]);
    expect(fake.received[1]).toMatchObject({ id, reason: "retention" });
    expect(await sql`SELECT event_type, body IS NULL AS cleared FROM fennec_deliveries ORDER BY created_at`).toEqual([
      { event_type: "call.completed", cleared: true }, { event_type: "call.deleted", cleared: false }]);
    // A call Fennec was told to delete is no longer "in Fennec".
    expect((await (await import("@/lib/fennec/admin")).fennecView(f.tenantId)).counts).toMatchObject({ delivered: 0 });
  });
});

describe("the recording Fennec plays (/api/files/[objectId])", () => {
  const SEG = "rsg_fennecxxxxxxxxxx";
  const path_ = `/api/files/${SEG}`;
  function signed(opts: { org?: string; secret?: string; at?: number; path?: string; signRequester?: boolean } = {}) {
    const ts = String(Math.floor((opts.at ?? Date.now()) / 1000)), org = opts.org ?? "org_codefox_ai";
    return new Request(`${env().BASE_URL}${opts.path ?? path_}`, { headers: { [TIMESTAMP_HEADER]: ts, [APP_HEADER]: "fennec", [ORG_HEADER]: org,
      [REQUESTED_BY_HEADER]: "rep@codefox.ai",
      ...(opts.signRequester ? { [REQUESTED_BY_SIGNATURE_HEADER]:
        signBody(requestedByPayload(ts, "fennec", opts.path ?? path_, org, "rep@codefox.ai"), opts.secret ?? SECRET) } : {}),
      [SIGNATURE_HEADER]: signBody(fileFetchPayload(ts, "fennec", opts.path ?? path_, org), opts.secret ?? SECRET) } });
  }
  const call = (req: Request, id = SEG) => fileRoute(req, { params: Promise.resolve({ objectId: id }) });
  const log = () => sql`SELECT user_id, app, action, subject, detail FROM access_log ORDER BY id`;

  async function exported() {
    await linkOn();
    const id = await missedCall();
    await db.transaction(tx => ensureProfileV(tx));
    const dir = path.join(env().STORAGE_DIR, "recordings");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "fennec.wav"), Buffer.from("RIFF-fennec-audio"));
    await db.insert(recordings).values({ id: "rec_fennecxxxxxxxxxx", interactionId: id, profileId: "twilio-v-voicemail", mode: "auto", policyVersion: "t",
      noticeRequirement: "t", retentionClass: "t", legalHold: "no", state: "imported" });
    await db.insert(recordingSegments).values({ id: SEG, recordingId: "rec_fennecxxxxxxxxxx", profileId: "twilio-v-voicemail", declaredChannels: 2,
      channelMap: { "1": "customer", "2": "mix" }, importState: "imported", storageKey: "recordings/fennec.wav", sha256: "ab".repeat(32) });
    await pass();
    expect(fake.received[0]).toMatchObject({ recording: { app: "cape", objectId: SEG, href: `${env().BASE_URL}/api/files/${SEG}`, bytes: 17,
      contentType: "audio/wav", orgId: "org_codefox_ai" } });
    return id;
  }

  // Review M11 (security): the requester header is not covered by the signature, so the log says it was claimed.
  it("serves a signed fetch of an exported call's recording, and logs it as Fennec's (its named user as claimed)", async () => {
    await exported();
    const res = await call(signed());
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("RIFF-fennec-audio");
    expect(await log()).toEqual([{ user_id: null, app: "fennec", action: "fennec.recording", subject: `recording:${SEG}`,
      detail: { outcome: "served", requestedByClaimed: "rep@codefox.ai" } }]);
  });

  // Review F6 (security M11, Fennec's half): Fennec now signs the name too; then the log says who, not who was claimed.
  it("logs the Fennec user as proven when Fennec signed the name", async () => {
    await exported();
    expect((await call(signed({ signRequester: true }))).status).toBe(200);
    expect(await log()).toEqual([{ user_id: null, app: "fennec", action: "fennec.recording", subject: `recording:${SEG}`,
      detail: { outcome: "served", requestedBy: "rep@codefox.ai" } }]);
  });

  it("refuses a bad signature, a stale timestamp, another org, and a call never sent — each logged", async () => {
    await exported();
    expect((await call(signed({ secret: "x".repeat(40) }))).status).toBe(401);
    expect((await call(signed({ at: Date.now() - 301_000 }))).status).toBe(401);
    expect((await call(signed({ org: "org_other_ai" }))).status).toBe(403);
    // Another recording of ours that never went to Fennec.
    await db.insert(recordingSegments).values({ id: "rsg_notsentxxxxxxxxx", recordingId: "rec_fennecxxxxxxxxxx", profileId: "twilio-v-voicemail",
      declaredChannels: 2, channelMap: { "1": "customer", "2": "mix" }, importState: "imported", storageKey: "recordings/fennec.wav", sha256: "cd".repeat(32) });
    const other = await call(signed({ path: "/api/files/rsg_notsentxxxxxxxxx" }), "rsg_notsentxxxxxxxxx");
    expect([other.status, await other.json()]).toEqual([403, { error: "not_exportable" }]);
    // The link switched off: nothing more is served.
    await db.transaction(tx => putLink(tx, { tenantId: f.tenantId, clientId: "cli_calls", enabled: false, orgId: "org_codefox_ai", userId: ADMIN }));
    expect((await call(signed())).status).toBe(403);
    expect((await log()).map(r => (r.detail as { outcome: string }).outcome)).toEqual(["bad_signature", "stale_request", "org_mismatch", "not_exportable", "not_exportable"]);
  });

  it("a recording retention deleted is gone", async () => {
    await exported();
    await sql`UPDATE recording_segments SET deleted_at = now(), deleted_reason = 'retention', storage_key = NULL`;
    expect((await call(signed())).status).toBe(404);
  });
});
