import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql as dsql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { callEvents, resources } from "@/lib/db/schema/engine";
import { commands, commandSubmissions, operations, unresolvedExecutions } from "@/lib/db/schema/executor";
import { adapterBindings, observationInbox, observations } from "@/lib/db/schema/observations";
import { recordings, recordingSegments } from "@/lib/db/schema/recordings";
import { executorInventories, reconciliationLookups } from "@/lib/db/schema/reconciliation";
import { clients, numbers, tenants } from "@/lib/db/schema/scope";
import { decide } from "@/lib/engine/decide";
import { correlateInbox } from "@/lib/engine/observe";
import { sweepDeadlines } from "@/lib/engine/deadlines";
import { applyPendingRecordingStatuses, ensureProfileB } from "@/lib/engine/recording";
import { newId } from "@/lib/ids";
import { persistDelivery, resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { configureVoicemail } from "@/lib/engine/voicemail";
import { testIdentity, workerFixture } from "@/lib/test/worker";
import { normalizePendingCallStatusReceipts } from "@/lib/driver/twilio/call-observation";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { dispatchCleanup, dispatchRecordingStarts } from "./cleanup";
import { recoverExecutor } from "./inventory";
import { acquireExecutorLease, ExecutorGate, heartbeatExecutor } from "./lease";
import { backgroundPass } from "@/lib/engine/background-pass";
import { heartbeatEngine } from "@/lib/engine/lease";
import type { InventoryPage, ProviderReads } from "@/lib/driver/types";
import { reconcileUncertain } from "./reconcile";
import { listUnresolved } from "./unresolved-list";
import { importOutageVoicemails } from "@/lib/recording/outage";
import { twilioOutageListing, type OutageProvider } from "@/lib/driver/twilio/outage";
import { listWorklist } from "@/lib/worklist/query";

const requireApiUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/require-api-user", () => ({ requireApiUser }));

const e = env();
const account = e.TWILIO_ACCOUNT_SID!;
const CALL = "CA" + "1".repeat(32);
const RE = "RE" + "4".repeat(32), RE2 = "RE" + "5".repeat(32);
const address = "+27100000001";
let worker: Awaited<ReturnType<typeof workerFixture>>;

function form(eventType: string, fields: Record<string, string>, stableKey: string | null = null) {
  return persistDelivery({ driver: "twilio", eventType, stableKey, signatureVerified: true,
    verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
    rawBody: Buffer.from(new URLSearchParams(fields).toString()), contentType: "application/x-www-form-urlencoded",
    url: e.BASE_URL, headers: {}, idempotencyToken: null });
}
async function newPlan(callSid = CALL) {
  const r = await form("instruction-request:incoming", { AccountSid: account, CallSid: callSid, To: address, Direction: "inbound" });
  const reply = await worker.plan(r.inboxId);
  if (reply.status !== "planned") throw new Error(`fixture refused: ${JSON.stringify(reply).slice(0, 300)}`);
  return reply;
}
async function joined(p: Awaited<ReturnType<typeof newPlan>>, generation = 1) {
  const r = await persistDelivery({ driver: "twilio", eventType: "member.joined", stableKey: null, signatureVerified: true,
    verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"), receivedAt: new Date(),
    rawBody: Buffer.from("join"), contentType: "text/plain", url: e.BASE_URL, headers: {}, idempotencyToken: null });
  const [inbox] = await db.select().from(observationInbox).where(eq(observationInbox.id, r.inboxId));
  await db.insert(observations).values({ id: newId("obs"), tenantId: "tnt_rec", clientId: "cli_rec", ownershipState: "attributed",
    adapterConnectionId: inbox.adapterConnectionId, adapterConnectionGeneration: inbox.adapterConnectionGeneration, receiveOrdinal: inbox.receiveOrdinal,
    type: "member.joined", receivedAt: new Date(), timingQuality: "unknown", clockQuality: "unknown", inboxId: r.inboxId,
    interactionId: p.plan.interactionId, legId: p.plan.legId, mediaSessionId: p.plan.mediaSessionId, admissionId: p.plan.admissionId,
    causingOperationId: p.plan.operationId, causingCommandId: p.commandId, causingSubmissionId: p.submissionId,
    generationsEchoed: { routingGeneration: generation }, payload: { planRevision: p.plan.planRevision },
    completeness: "observed", source: "provider-event", rawPayloadRef: inbox.rawPayloadRef });
  await correlateInbox(worker.engine);
}
const byKind = async (kind: string) => (await db.select().from(commands)).filter(c => c.desiredEffect.kind === kind);
const command = async (id: string) => (await db.select().from(commands).where(eq(commands.id, id)))[0];
const events = async (type: string) => (await db.select().from(callEvents)).filter(ev => ev.type === type);
const record = async (commandId: string) => (await db.select().from(unresolvedExecutions).where(eq(unresolvedExecutions.commandId, commandId)))[0];
/** Pretend the first dispatch happened `ms` ago (the RN-8 anchor). */
const dispatchedAgo = (commandId: string, ms: number) =>
  sql`UPDATE command_submissions SET pre_send_at = clock_timestamp() - ${ms} * interval '1 millisecond',
    dispatched_at = clock_timestamp() - ${ms} * interval '1 millisecond' WHERE command_id = ${commandId}`;
const expire = (operationId: string) => sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE id = ${operationId}`;

function reads(over: Partial<ProviderReads> = {}): ProviderReads {
  return { fetchCall: async () => ({ status: "in-progress" }), listCallRecordings: async () => [], fetchParticipant: async () => null,
    listInProgress: async () => ({ sids: [], next: null }), ...over };
}
function pages(kind: "calls" | "conferences", count: number, per = 2): (k: "calls" | "conferences") => Promise<InventoryPage> {
  const page = (i: number): InventoryPage => ({ sids: Array.from({ length: per }, (_, j) => `${kind === "calls" ? "CA" : "CF"}${String(i * per + j).padStart(32, "0")}`),
    next: i + 1 < count ? async () => page(i + 1) : null });
  return async k => k === kind ? page(0) : { sids: [], next: null };
}

async function uncertainCleanup() {
  const p = await newPlan();
  await sql`UPDATE interactions SET routing_generation = 2`;
  await joined(p);
  await dispatchCleanup(worker.engine, worker.gate, async () => { throw new Error("injected: applied, then HTTP 500"); });
  const [c] = await byKind("leg.terminate-obsolete");
  expect(c.state).toBe("uncertain");
  return c;
}
async function callStatus(status = "completed") {
  await form("call-status", { AccountSid: account, CallSid: CALL, CallStatus: status, SequenceNumber: "9" });
  await normalizePendingCallStatusReceipts(account);
  await correlateInbox(worker.engine);
}
async function recordingStatus(fields: Record<string, string>, callSid = CALL) {
  await form("recording-status", { AccountSid: account, CallSid: callSid, RecordingStartTime: new Date().toUTCString(), ...fields },
    `recording-status|${account}|${fields.RecordingSid}|${fields.RecordingStatus}`);
  await applyPendingRecordingStatuses(worker.engine);
}
async function uncertainRecordingStart() {
  await joined(await newPlan());
  await dispatchRecordingStarts(worker.engine, worker.gate, async () => { throw new Error("injected: applied, connection dropped"); });
  const [c] = await byKind("recording.start");
  expect(c.state).toBe("uncertain");
  return c;
}
/** A second planned start on the same customer leg — the ambiguity EX-17 must refuse to guess through. */
async function secondRecordingStart(first: typeof commands.$inferSelect) {
  return decide(worker.engine, async d => {
    const recordingId = newId("rec"), segmentId = newId("rsg"), operationId = newId("opr"), commandId = newId("cmd");
    const [rec] = await d.tx.select().from(recordings).where(eq(recordings.id, String(first.desiredEffect.recordingId)));
    await d.tx.insert(recordings).values({ ...rec, id: recordingId, createdAt: undefined });
    await d.tx.insert(recordingSegments).values({ id: segmentId, recordingId, profileId: rec.profileId, declaredChannels: 2, channelMap: { "1": "customer", "2": "customer-hears" } });
    const [leg] = await d.tx.select().from(resources).where(eq(resources.id, first.resourceId));
    const expectations = await d.revise([{ resourceId: leg.id, kind: "leg", observedRevision: leg.currentRevision, barrierSeq: leg.barrierSeq }]);
    await d.tx.insert(operations).values({ id: operationId, tenantId: first.tenantId, clientId: first.clientId, interactionId: first.interactionId,
      kind: "start-recording", effectObservation: "recording.capturing", effectDeadline: dsql`clock_timestamp() + interval '30 seconds'` });
    await d.tx.insert(commands).values({ ...first, id: commandId, operationId, affectedResources: expectations.map(r => r.resourceId), resourceExpectations: expectations,
      decisionSeq: d.seq, decisionOrdinal: d.ordinal(), leaderEpoch: d.leaderEpoch, createdAt: undefined, settledAt: null,
      desiredEffect: { ...first.desiredEffect, recordingId, segmentId } });
    await d.tx.insert(commandSubmissions).values({ id: newId("sub"), commandId, executorEpoch: worker.executor.executorEpoch, requestFingerprint: "x",
      knowledgeState: "execution-unknown", dispatchedAt: new Date() });
    return commandId;
  });
}

beforeEach(async () => {
  await resetDb(); resetWebhookConnection(); worker = await workerFixture();
  await db.insert(tenants).values({ id: "tnt_rec", name: "Reconcile" });
  await db.insert(clients).values({ id: "cli_rec", tenantId: "tnt_rec", name: "Reconcile" });
  await db.insert(numbers).values({ id: "num_rec", e164: address, tenantId: "tnt_rec", clientId: "cli_rec", label: "Reconcile" });
  await staffTenant("tnt_rec"); // MW-2: an unstaffed tenant goes straight to voicemail
  configureVoicemail(e.BASE_URL);
  await ensureProfileB();
});
afterEach(() => { vi.restoreAllMocks(); });

describe("RN-4: the provider's call-status promotes a convergent cleanup", () => {
  it("accepts an uncertain termination when Twilio reports the leg completed", async () => {
    const c = await uncertainCleanup();
    await callStatus();
    expect(await command(c.id)).toMatchObject({ state: "accepted", failureReason: null, settledAt: expect.any(Date) });
    expect((await db.select().from(operations).where(eq(operations.id, c.operationId)))[0].state).toBe("effected");
    expect((await events("cleanup.effected"))[0].payload).toMatchObject({ commandId: c.id, commandAccepted: true });
  });
  it("accepts it late too, closing the open record by evidence while the operation stays failed (OP-2)", async () => {
    const c = await uncertainCleanup();
    await expire(c.operationId); await sweepDeadlines(worker.engine);
    expect(await record(c.id)).toMatchObject({ disposition: "open" });
    expect(await events("execution.unresolved_opened")).toHaveLength(1);
    await callStatus();
    expect((await command(c.id)).state).toBe("accepted");
    expect((await db.select().from(operations).where(eq(operations.id, c.operationId)))[0].state).toBe("failed");
    const closed = await record(c.id);
    expect(closed.disposition).toBe("closed-by-evidence");
    expect(closed.evidence.at(-1)).toMatchObject({ source: "provider-callback", lookupKind: "call-status", result: "completed" });
    expect(await events("cleanup.termination_observed")).toHaveLength(1);
  });
});

describe("EX-17: an unbound recording SID correlates to the one uncertain start on its CallSid", () => {
  it("binds, accepts and effects instead of quarantining", async () => {
    const c = await uncertainRecordingStart();
    await recordingStatus({ RecordingSid: RE, RecordingStatus: "in-progress" });
    const [binding] = await db.select().from(adapterBindings).where(eq(adapterBindings.providerId, RE));
    expect(binding).toMatchObject({ ourKind: "recording_segment", ourId: c.desiredEffect.segmentId, createdByCommandId: c.id });
    expect((await command(c.id)).state).toBe("accepted");
    expect((await db.select().from(operations).where(eq(operations.id, c.operationId)))[0].state).toBe("effected");
    expect((await db.select().from(recordings))[0].state).toBe("capturing");
    expect((await db.select().from(observationInbox).where(eq(observationInbox.eventType, "recording-status")))[0].state).toBe("applied");
    expect((await events("recording.correlated"))[0].payload).toMatchObject({ commandId: c.id, by: "call-sid" });
  });
  it("waits while the start is still submitted, and correlates once the lost response is noticed", async () => {
    await joined(await newPlan());
    let fail!: () => void;
    const hanging = new Promise<void>((_, reject) => { fail = () => reject(new Error("injected: response lost")); });
    const dispatch = dispatchRecordingStarts(worker.engine, worker.gate, async () => { await hanging; return { recordingSid: RE }; });
    for (let i = 0; i < 50 && (await byKind("recording.start"))[0].state !== "submitted"; i++) await new Promise(r => setTimeout(r, 10));
    const [c] = await byKind("recording.start");
    expect(c.state).toBe("submitted");
    // The provider's callback arrives first; the command has not yet learnt its response is gone.
    await recordingStatus({ RecordingSid: RE, RecordingStatus: "in-progress" });
    expect((await db.select().from(observationInbox).where(eq(observationInbox.eventType, "recording-status")))[0].state).toBe("pending");
    expect(await db.select().from(adapterBindings).where(eq(adapterBindings.providerId, RE))).toHaveLength(0);
    fail(); await dispatch;
    expect((await command(c.id)).state).toBe("uncertain");
    await applyPendingRecordingStatuses(worker.engine);
    expect((await command(c.id)).state).toBe("accepted");
    expect((await db.select().from(adapterBindings).where(eq(adapterBindings.providerId, RE)))[0].ourId).toBe(c.desiredEffect.segmentId);
  });
  it("quarantines when two uncertain starts share the CallSid, binding nothing", async () => {
    const c = await uncertainRecordingStart();
    const other = await secondRecordingStart(c);
    await sql`UPDATE commands SET state = 'uncertain' WHERE id = ${other}`;
    await recordingStatus({ RecordingSid: RE, RecordingStatus: "in-progress" });
    const inbox = async () => (await db.select().from(observationInbox).where(eq(observationInbox.eventType, "recording-status")))[0];
    expect((await inbox()).state).toBe("pending"); // the grace: a response may still bind it
    await sql`UPDATE observation_inbox SET received_at = received_at - interval '31 seconds' WHERE event_type = 'recording-status'`;
    await applyPendingRecordingStatuses(worker.engine);
    expect((await inbox()).state).toBe("quarantined");
    const [raw] = await sql`SELECT body->'disposition' AS d FROM raw_payloads WHERE id = ${(await inbox()).rawPayloadRef}`;
    expect(raw.d).toEqual({ state: "quarantined", reason: "ambiguous_recording_correlation" });
    expect(await db.select().from(adapterBindings).where(eq(adapterBindings.ourKind, "recording_segment"))).toHaveLength(0);
    expect([(await command(c.id)).state, (await command(other)).state]).toEqual(["uncertain", "uncertain"]);
  });
  it("closes an unresolved start's open record on a late callback, leaving the terminal state alone (ES-16)", async () => {
    const c = await uncertainRecordingStart();
    await dispatchedAgo(c.id, 31 * 60_000);
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect((await command(c.id)).state).toBe("unresolved");
    await recordingStatus({ RecordingSid: RE, RecordingStatus: "in-progress" });
    expect((await command(c.id)).state).toBe("unresolved");
    expect((await record(c.id)).disposition).toBe("closed-by-evidence");
    expect((await db.select().from(recordings))[0].state).toBe("capturing");
  });
});

describe("RN-8 reconciler", () => {
  it("looks up on the schedule, keeps an in-progress leg uncertain, and accepts once the call has ended", async () => {
    const c = await uncertainCleanup();
    const fetchCall = vi.fn(async () => ({ status: "in-progress" }));
    expect(await reconcileUncertain(worker.engine, worker.executor, reads({ fetchCall }))).toBe(0); // before 10 s: no lookup
    await dispatchedAgo(c.id, 11_000);
    expect(await reconcileUncertain(worker.engine, worker.executor, reads({ fetchCall }))).toBe(1);
    expect(await reconcileUncertain(worker.engine, worker.executor, reads({ fetchCall }))).toBe(0); // one lookup per step
    expect(fetchCall).toHaveBeenCalledWith(account, CALL);
    expect((await command(c.id)).state).toBe("uncertain");
    await dispatchedAgo(c.id, 61_000);
    await reconcileUncertain(worker.engine, worker.executor, reads({ fetchCall: async () => ({ status: "completed" }) }));
    expect((await command(c.id)).state).toBe("accepted");
    const log = await db.select().from(reconciliationLookups).orderBy(reconciliationLookups.lookedAt);
    expect(log.map(l => [l.step, l.result, l.knowledgeStateProduced, l.outcome])).toEqual([
      [0, "present-unchanged", "execution-unknown", "uncertain"], [1, "found", "effect-observed", "accepted"]]);
    expect((await events("command.reconciled"))[0].payload).toMatchObject({ commandId: c.id, step: 1, result: "found", outcome: "accepted" });
  });
  it("accepts a termination on a 404: absence is a convergent effect's end state (ES-7)", async () => {
    const c = await uncertainCleanup();
    await dispatchedAgo(c.id, 11_000);
    await reconcileUncertain(worker.engine, worker.executor, reads({ fetchCall: async () => null }));
    expect((await command(c.id)).state).toBe("accepted");
    expect((await db.select().from(reconciliationLookups))[0]).toMatchObject({ result: "absent", knowledgeStateProduced: "absent-now" });
  });
  it("never concludes never-executed from an empty recordings list, warns at 5 min and goes unresolved at 30 min with a page-free alert", async () => {
    const c = await uncertainRecordingStart();
    const start = vi.fn(async () => ({ recordingSid: RE2 }));
    await dispatchedAgo(c.id, 301_000);
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect((await command(c.id)).state).toBe("uncertain");
    expect(await events("reconciliation.warn")).toHaveLength(1);
    await dispatchedAgo(c.id, 1_801_000);
    await reconcileUncertain(worker.engine, worker.executor, reads());
    expect(await command(c.id)).toMatchObject({ state: "unresolved", failureReason: "reconciliation_exhausted" });
    const r = await record(c.id);
    expect(r).toMatchObject({ disposition: "open", chargeable: "no", knowledgeState: "execution-unknown" });
    expect((await events("execution.unresolved"))[0].payload).toMatchObject({ commandId: c.id, unresolvedId: r.id, alert: "warn" });
    expect((await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, c.id)))[0]).toMatchObject({ knowledgeState: "execution-unknown", proofSource: null });
    // Nothing is re-sent, and the finished schedule makes no further lookups.
    await dispatchRecordingStarts(worker.engine, worker.gate, start);
    expect(start).not.toHaveBeenCalled();
    expect(await reconcileUncertain(worker.engine, worker.executor, reads())).toBe(0);
    // Time does not close it; a later inventory hit would.
    await sql`UPDATE unresolved_executions SET submitted_at = submitted_at - interval '1 day'`;
    expect((await record(c.id)).disposition).toBe("open");
  });
  it("binds an unbound recording found by lookup, and refuses to guess between two", async () => {
    const c = await uncertainRecordingStart();
    await dispatchedAgo(c.id, 11_000);
    await reconcileUncertain(worker.engine, worker.executor, reads({ listCallRecordings: async () => [{ sid: RE, status: "in-progress" }, { sid: RE2, status: "in-progress" }] }));
    expect((await command(c.id)).state).toBe("uncertain");
    expect((await db.select().from(reconciliationLookups))[0].result).toBe("ambiguous");
    await dispatchedAgo(c.id, 61_000);
    await reconcileUncertain(worker.engine, worker.executor, reads({ listCallRecordings: async () => [{ sid: RE, status: "in-progress" }] }));
    expect((await command(c.id)).state).toBe("accepted");
    expect((await db.select().from(adapterBindings).where(eq(adapterBindings.providerId, RE)))[0]).toMatchObject({ ourId: c.desiredEffect.segmentId, createdByCommandId: c.id });
    expect((await db.select().from(recordings))[0].state).toBe("capturing");
    expect((await events("recording.correlated"))[0].payload).toMatchObject({ by: "lookup" });
  });
  it("records a failed lookup as execution-unknown evidence, changing nothing", async () => {
    const c = await uncertainCleanup();
    await dispatchedAgo(c.id, 11_000);
    await reconcileUncertain(worker.engine, worker.executor, reads({ fetchCall: async () => { throw new Error("socket hang up"); } }));
    expect((await command(c.id)).state).toBe("uncertain");
    expect((await db.select().from(reconciliationLookups))[0]).toMatchObject({ result: "error", knowledgeStateProduced: "execution-unknown", detail: { error: "socket hang up" } });
  });
  it("makes never-executed unrepresentable in the lookup log", async () => {
    const c = await uncertainCleanup();
    await expect(sql`INSERT INTO reconciliation_lookups (id, command_id, executor_epoch, trigger, step, lookup_kind, result, knowledge_state_produced, outcome)
      VALUES ('rlk_x', ${c.id}, 1, 'schedule', 0, 'x', 'absent', 'never-executed', 'uncertain')`).rejects.toThrow(/reconciliation_lookups_knowledge_check/);
  });
});

describe("DB A4: scheduled provider reads run beside the heartbeat tick, never inside it", () => {
  it("a read slower than the leases cannot delay their renewal, never overlaps, and applies under the renewed leases", async () => {
    const c = await uncertainCleanup();
    await dispatchedAgo(c.id, 11_000);
    let release!: (v: { status: string }) => void;
    const fetchCall = vi.fn(() => new Promise<{ status: string }>(resolve => { release = resolve; }));
    const errors: unknown[] = [];
    const pass = backgroundPass(stopped => reconcileUncertain(worker.engine, worker.executor, reads({ fetchCall }), { stopped }), error => errors.push(error));
    expect(pass.kick()).toBe(true);
    await vi.waitFor(() => expect(fetchCall).toHaveBeenCalledTimes(1));
    // Both leases are 9.5 s into their 10 s while the read hangs: the heartbeat renews them anyway, promptly.
    await sql`UPDATE engine_leases SET heartbeat_at = clock_timestamp() - interval '9500 milliseconds' WHERE epoch = ${worker.engine.leaderEpoch}`;
    await sql`UPDATE executor_leases SET heartbeat_at = clock_timestamp() - interval '9500 milliseconds' WHERE epoch = ${worker.executor.executorEpoch}`;
    const started = Date.now();
    await heartbeatEngine(worker.engine);
    await heartbeatExecutor(worker.executor);
    expect(Date.now() - started).toBeLessThan(1000);
    await new Promise(resolve => setTimeout(resolve, 1000)); // past the old expiry: only the renewal keeps authority
    expect(pass.kick()).toBe(false); // one pass at a time: a tick's kick while the read hangs starts nothing
    release({ status: "completed" });
    await pass.stop();
    expect(errors).toEqual([]);
    expect(fetchCall).toHaveBeenCalledTimes(1);
    expect((await command(c.id)).state).toBe("accepted");
    expect(pass.kick()).toBe(false); // stopped
  });
  it("stops between lookups: a stopping worker starts no further read", async () => {
    const c = await uncertainCleanup();
    await dispatchedAgo(c.id, 11_000);
    const fetchCall = vi.fn(async () => ({ status: "completed" }));
    expect(await reconcileUncertain(worker.engine, worker.executor, reads({ fetchCall }), { stopped: () => true })).toBe(0);
    expect(fetchCall).not.toHaveBeenCalled();
  });
  it("a lookup that outlives its authority is refused and contained in the pass, not thrown into the tick", async () => {
    const c = await uncertainCleanup();
    await dispatchedAgo(c.id, 11_000);
    let release!: (v: { status: string }) => void;
    const errors: unknown[] = [];
    const pass = backgroundPass(stopped => reconcileUncertain(worker.engine, worker.executor,
      reads({ fetchCall: () => new Promise(resolve => { release = resolve; }) }), { stopped }), error => errors.push(error));
    pass.kick();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await sql`UPDATE executor_leases SET heartbeat_at = clock_timestamp() - interval '11 seconds' WHERE epoch = ${worker.executor.executorEpoch}`;
    release({ status: "completed" });
    await pass.stop();
    expect(errors.map(String)).toEqual([expect.stringContaining("executor_lease_lost")]);
    expect((await command(c.id)).state).toBe("uncertain"); // nothing applied without authority
  });
});

describe("FX-6 inventory on takeover", () => {
  async function takeover() {
    const next = await acquireExecutorLease(testIdentity(2), worker.engine, async id => id === testIdentity());
    expect(next.recoveryRequired).toBe(true);
    return next;
  }
  it("pages the provider within its bound, reconciles the previous epoch's in-flight work, then resumes dispatch", async () => {
    const p = await newPlan();
    await sql`UPDATE interactions SET routing_generation = 2`;
    await joined(p);
    const entered = Promise.withResolvers<void>();
    // The old executor dies with the termination in flight: no response, no outcome.
    void dispatchCleanup(worker.engine, worker.gate, async () => { entered.resolve(); await new Promise(() => {}); });
    await entered.promise;
    const next = await takeover();
    const [c] = await byKind("leg.terminate-obsolete");
    expect(c.state).toBe("uncertain");
    await expect(new ExecutorGate(next).run(async () => "send")).rejects.toThrow("executor_inventory_required");
    const buffered = vi.fn(async () => {});
    const result = await recoverExecutor(worker.engine, next, reads({ listInProgress: pages("calls", 3), fetchCall: async () => ({ status: "completed" }) }),
      { maxPages: 2, applyBuffered: buffered });
    expect(result.outcome).toBe("completed");
    expect(buffered).toHaveBeenCalledOnce();
    const [inv] = await db.select().from(executorInventories);
    expect(inv).toMatchObject({ executorEpoch: 2, outcome: "completed", complete: { calls: false, conferences: true }, pages: { calls: 2, conferences: 1 },
      commandsExamined: 2, commandsAccepted: 1 });
    // The stale join's document handoff was in flight too. Full review I-1: Twilio reads a join now — no room bound, and
    // its call reads completed: absent (closed by policy later, never `never-executed`).
    expect((inv.seen as { inFlight: unknown[] }).inFlight).toEqual(expect.arrayContaining([{ commandId: c.id, kind: "leg.terminate-obsolete", result: "found" },
      expect.objectContaining({ kind: "member.join", result: "absent" })]));
    expect((inv.seen as { calls: { count: number } }).calls.count).toBe(4);
    expect((await command(c.id)).state).toBe("accepted");
    expect((await db.select().from(reconciliationLookups))[0]).toMatchObject({ trigger: "inventory", step: null, executorEpoch: 2 });
    expect(next.recoveryRequired).toBe(false);
    expect(await new ExecutorGate(next).run(async () => "send")).toBe("send");
    expect((await events("executor.dispatch_resumed"))[0].payload).toMatchObject({ executorEpoch: 2, inventoryId: inv.id });
  });
  it("records a listing complete when it ends inside the page bound", async () => {
    const next = await takeover();
    await recoverExecutor(worker.engine, next, reads({ listInProgress: pages("conferences", 3) }), { maxPages: 5 });
    expect((await db.select().from(executorInventories))[0]).toMatchObject({ complete: { calls: true, conferences: true }, pages: { calls: 1, conferences: 3 } });
  });
  it.each([
    ["the listing fails", { listInProgress: async () => { throw new Error("HTTP 503"); } }, "HTTP 503"],
    ["an in-flight lookup fails", { fetchCall: async () => { throw new Error("ETIMEDOUT"); } }, "inventory_lookup_failed:leg.terminate-obsolete:ETIMEDOUT"],
    ["it runs out of time", { listInProgress: () => new Promise<InventoryPage>(() => {}) }, "inventory_deadline_exceeded"],
  ] as const)("stays in recovery and says why when %s", async (_, over, reason) => {
    await uncertainCleanup();
    const next = await takeover();
    const result = await recoverExecutor(worker.engine, next, reads(over as Partial<ProviderReads>), { deadlineMs: 200 });
    expect(result).toMatchObject({ outcome: "failed", reason });
    expect(next.recoveryRequired).toBe(true);
    await expect(new ExecutorGate(next).run(async () => "send")).rejects.toThrow("executor_inventory_required");
    expect((await db.select().from(executorInventories))[0]).toMatchObject({ outcome: "failed", failureReason: reason, finishedAt: expect.any(Date) });
    expect((await events("executor.inventory_failed"))[0].payload).toMatchObject({ executorEpoch: 2, reason });
    expect(await events("executor.dispatch_resumed")).toHaveLength(0);
    // A later attempt that succeeds reopens dispatch.
    expect((await recoverExecutor(worker.engine, next, reads({ fetchCall: async () => ({ status: "completed" }) }))).outcome).toBe("completed");
    expect(next.recoveryRequired).toBe(false);
  });
});

describe("slice 1's voicemail kinds", () => {
  /** MW-2: nobody staffed, so the caller is answered with the voicemail document (a `voicemail.answer`). */
  async function voicemailAnswer() {
    await sql`DELETE FROM agent_sessions`;
    const r = await form("instruction-request:incoming", { AccountSid: account, CallSid: CALL, To: address, From: "+27825550123", Direction: "inbound" });
    const reply = await worker.plan(r.inboxId);
    if (reply.status !== "voicemail") throw new Error(`expected voicemail, got ${reply.status}`);
    const c = await command(reply.commandId);
    expect(c.desiredEffect.kind).toBe("voicemail.answer");
    return c;
  }
  it("settles the record a caller who hung up during the prompt leaves: unresolved, closed by policy once the call has ended", async () => {
    const c = await voicemailAnswer();
    await expire(c.operationId); await sweepDeadlines(worker.engine);
    expect(await command(c.id)).toMatchObject({ state: "uncertain" });
    expect((await record(c.id)).disposition).toBe("open");
    await dispatchedAgo(c.id, 11_000);
    // While the call is still up, nothing is decided.
    await reconcileUncertain(worker.engine, worker.executor, reads({ fetchCall: async () => ({ status: "in-progress" }) }));
    expect((await command(c.id)).state).toBe("uncertain");
    expect((await record(c.id)).disposition).toBe("open");
    await dispatchedAgo(c.id, 61_000);
    await reconcileUncertain(worker.engine, worker.executor, reads({ fetchCall: async () => ({ status: "completed" }) }));
    expect(await command(c.id)).toMatchObject({ state: "unresolved", failureReason: "leg_ended_effect_unobserved" });
    const r = await record(c.id);
    expect(r.disposition).toBe("closed-by-policy");
    expect(r.evidence.at(-1)).toMatchObject({ source: "policy:leg-ended-effect-unobservable", result: "call completed", knowledgeStateProduced: "absent-now" });
    expect((await events("execution.unresolved"))[0].payload).toMatchObject({ commandId: c.id, alert: "none" });
    expect(await listUnresolved()).toEqual([]);
    expect(await reconcileUncertain(worker.engine, worker.executor, reads())).toBe(0);
  });
  it("binds a voicemail recording whose callback was lost, accepting the answer", async () => {
    const c = await voicemailAnswer();
    await expire(c.operationId); await sweepDeadlines(worker.engine);
    await dispatchedAgo(c.id, 11_000);
    await reconcileUncertain(worker.engine, worker.executor, reads({ listCallRecordings: async () => [{ sid: RE, status: "completed" }] }));
    expect((await command(c.id)).state).toBe("accepted");
    expect((await record(c.id)).disposition).toBe("closed-by-evidence");
    expect((await db.select().from(adapterBindings).where(eq(adapterBindings.providerId, RE)))[0]).toMatchObject({ ourId: c.desiredEffect.segmentId, createdByCommandId: c.id });
  });
  it("a completed voicemail the reconciler bound still reaches the worklist: recovery applies its completion (DB A1)", async () => {
    const c = await voicemailAnswer();
    await expire(c.operationId); await sweepDeadlines(worker.engine);
    await dispatchedAgo(c.id, 11_000);
    await reconcileUncertain(worker.engine, worker.executor, reads({ listCallRecordings: async () => [{ sid: RE, status: "completed" }] }));
    await callStatus(); // the call ends; the voicemail's completion callback never arrives
    expect((await listWorklist("tnt_rec")).items).toEqual([expect.objectContaining({ kind: "missed" })]);
    const provider: OutageProvider = { accountSid: account,
      listCalls: async ({ to }) => [{ sid: CALL, to, from: null, status: "completed", startTime: new Date(Date.now() - 60_000), endTime: new Date() }],
      listRecordings: async callSid => [{ sid: RE, callSid, source: "RecordVerb", channels: 1, durationSeconds: 8, status: "completed", startTime: new Date() }] };
    expect(await importOutageVoicemails(worker.engine, twilioOutageListing(provider), { lookbackHours: 24 })).toMatchObject({ recovered: 1, outageImported: 0 });
    expect((await listWorklist("tnt_rec")).items).toEqual([expect.objectContaining({ kind: "voicemail",
      voicemail: expect.objectContaining({ segmentId: c.desiredEffect.segmentId, durationMs: 8000 }) })]);
    expect((await db.select().from(recordingSegments).where(eq(recordingSegments.id, String(c.desiredEffect.segmentId))))[0].captureStopBoundary).toBe("call-ended");
    // Once applied, the next pass leaves it alone.
    expect(await importOutageVoicemails(worker.engine, twilioOutageListing(provider), { lookbackHours: 24 })).toMatchObject({ recovered: 0, outageImported: 0 });
  });
});

describe("the unresolved worklist", () => {
  it("lists open records to a manager only, with RN-9's alert level", async () => {
    const c = await uncertainCleanup();
    await expire(c.operationId); await sweepDeadlines(worker.engine);
    await sql`UPDATE unresolved_executions SET submitted_at = clock_timestamp() - interval '6 minutes'`;
    const { GET } = await import("@/app/api/admin/unresolved/route");
    requireApiUser.mockResolvedValueOnce({ id: "usr_agent", role: "agent" });
    expect((await GET(new Request("http://x/api/admin/unresolved"))).status).toBe(403);
    requireApiUser.mockResolvedValueOnce({ id: "usr_admin", role: "admin" });
    const res = await GET(new Request("http://x/api/admin/unresolved"));
    expect(res.status).toBe(200);
    const { records } = await res.json();
    expect(records).toEqual([expect.objectContaining({ commandId: c.id, kind: "leg.terminate-obsolete", commandState: "uncertain", disposition: "open", alert: "warn" })]);
    await callStatus();
    expect(await listUnresolved()).toEqual([]);
    expect((await listUnresolved({ includeClosed: true }))[0]).toMatchObject({ disposition: "closed-by-evidence", alert: "none" });
    requireApiUser.mockResolvedValueOnce(Response.json({ code: "unauthorized" }, { status: 401 }));
    expect((await GET(new Request("http://x/api/admin/unresolved"))).status).toBe(401);
  });
});

