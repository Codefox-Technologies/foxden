import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { eq } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { callEvents, decisions, instructionTokens, interactions, resources } from "@/lib/db/schema/engine";
import { commands, commandSubmissions, engineLeases, executorLeases, operations, unresolvedExecutions } from "@/lib/db/schema/executor";
import { observationInbox, observations } from "@/lib/db/schema/observations";
import { tenants, clients, numbers } from "@/lib/db/schema/scope";
import { acquireExecutorLease, ExecutorGate, heartbeatExecutor } from "@/lib/executor/lease";
import { dispatchCleanup } from "@/lib/executor/cleanup";
import { markPossiblyDelivered } from "@/lib/executor/submissions";
import * as submissionsModule from "@/lib/executor/submissions";
import { newId } from "@/lib/ids";
import { persistDelivery, resetWebhookConnection } from "@/lib/inbox/persist";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { expectTickFailure } from "@/lib/test/tick-guard";
import { testIdentity, workerFixture } from "@/lib/test/worker";
import { verificationEvidence } from "@/lib/driver/twilio/signature";
import { listenForDecisions } from "@/lib/worker/http";
import { unavailable } from "@/lib/agent/api";
import type { deviceTokenService, superviseService } from "@/lib/worker/service";
import { DEVICE_TOKEN_RPC_TIMEOUT_MS, PREVIEW_RPC_TIMEOUT_MS } from "@/lib/voice/inbound";
import { TelnyxApiError } from "@/lib/driver/telnyx/api";
import { acquireEngineLease, heartbeatEngine, stopEngine } from "./lease";
import { decide } from "./decide";
import { planInboundCall, readCommittedPlan } from "./inbound";
import { correlateInbox } from "./observe";
import { sweepDeadlines } from "./deadlines";
import { renderInboundDocument } from "@/lib/driver/twilio/render";

let worker: Awaited<ReturnType<typeof workerFixture>>;
const e = env();
const address = "+27100000001";
async function receipt(callSid = "CA" + "1".repeat(32)) {
  return persistDelivery({ driver: "twilio", eventType: "instruction-request:incoming", stableKey: null,
    signatureVerified: true, verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"),
    receivedAt: new Date(), rawBody: Buffer.from(new URLSearchParams({ AccountSid: e.TWILIO_ACCOUNT_SID!, CallSid: callSid, To: address, Direction: "inbound" }).toString()),
    contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null });
}
async function newPlan() {
  const r = await receipt();
  const reply = await worker.plan(r.inboxId);
  if (reply.status !== "planned") throw new Error("fixture refused");
  return reply;
}
async function joined(p: Awaited<ReturnType<typeof newPlan>>, generation = 1) {
  const r = await persistDelivery({ driver: "twilio", eventType: "member.joined", stableKey: null,
    signatureVerified: true, verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"),
    receivedAt: new Date(), rawBody: Buffer.from("join"), contentType: "text/plain", url: e.BASE_URL, headers: {}, idempotencyToken: null });
  const [inbox] = await db.select().from(observationInbox).where(eq(observationInbox.id, r.inboxId));
  const id = newId("obs");
  await db.insert(observations).values({ id, tenantId: "tnt_worker", clientId: "cli_worker", ownershipState: "attributed",
    adapterConnectionId: inbox.adapterConnectionId, adapterConnectionGeneration: inbox.adapterConnectionGeneration, receiveOrdinal: inbox.receiveOrdinal,
    type: "member.joined", receivedAt: new Date(), timingQuality: "unknown", clockQuality: "unknown", inboxId: r.inboxId,
    interactionId: p.plan.interactionId, legId: p.plan.legId, mediaSessionId: p.plan.mediaSessionId, admissionId: p.plan.admissionId,
    causingOperationId: p.plan.operationId, causingCommandId: p.commandId, causingSubmissionId: p.submissionId,
    generationsEchoed: { routingGeneration: generation }, payload: { planRevision: p.plan.planRevision },
    completeness: "observed", source: "provider-event", rawPayloadRef: inbox.rawPayloadRef });
  return r.inboxId;
}
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
async function waitForLock(table: string) {
  for (let i = 0; i < 50; i++) {
    const [r] = await sql`SELECT count(*)::int n FROM pg_stat_activity WHERE datname = current_database()
      AND wait_event_type = 'Lock' AND query LIKE ${`%${table}%`}`;
    if (r.n > 0) return;
    await sql`SELECT pg_sleep(0.02)`;
  }
  throw new Error("expected concurrent database lock wait");
}

describe("9N leased worker decisions", () => {
  beforeEach(async () => {
    await resetDb(); resetWebhookConnection(); worker = await workerFixture();
    await db.insert(tenants).values({ id: "tnt_worker", name: "Worker" });
    await db.insert(clients).values({ id: "cli_worker", tenantId: "tnt_worker", name: "Worker" });
    await db.insert(numbers).values({ id: "num_worker", e164: address, tenantId: "tnt_worker", clientId: "cli_worker", label: "Worker" });
    await staffTenant("tnt_worker");
  });
  afterEach(() => { vi.restoreAllMocks(); });


  async function pendingCleanup() {
    const p = await newPlan();
    await sql`UPDATE interactions SET routing_generation = 2`;
    await joined(p); await correlateInbox(worker.engine);
    return (await db.select().from(commands)).find(c => c.desiredEffect.kind === "leg.terminate-obsolete")!;
  }
  it("9R A1 drains the real transport even when its delivery-marker write fails", async () => {
    await pendingCleanup();
    const entered = deferred(), release = deferred();
    vi.spyOn(submissionsModule, "markPossiblyDelivered").mockRejectedValueOnce(new Error("injected marker write failure"));
    const dispatch = dispatchCleanup(worker.engine, worker.gate, async () => { entered.resolve(); await release.promise; });
    const dispatchSettled = dispatch.then(() => {}, () => {});
    await entered.promise;
    const stopped = worker.gate.stop(worker.engine);
    try {
      const outcome = await Promise.race([stopped.then(() => "stopped"), new Promise<string>(resolve => setTimeout(() => resolve("waiting"), 250))]);
      expect(outcome).toBe("waiting");
      expect((await db.select().from(executorLeases))[0].stopProof).toBeNull();
    } finally { release.resolve(); await dispatchSettled; await stopped; }
    expect((await db.select().from(executorLeases))[0]).toMatchObject({ stopProof: "self-fenced", inFlightAtProof: 0 });
  });
  it.each(["accepted", "cancelled", "unresolved"])("9R A2 preserves terminal %s commands when the operation expires", async state => {
    const cleanup = await pendingCleanup();
    if (state !== "cancelled") await dispatchCleanup(worker.engine, worker.gate, async () => {});
    await db.update(commands).set({ state, settledAt: new Date(1000), failureReason: state === "accepted" ? null : "existing_terminal_result" }).where(eq(commands.id, cleanup.id));
    const [before] = await db.select().from(commands).where(eq(commands.id, cleanup.id));
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE id = ${cleanup.operationId}`;
    await sweepDeadlines(worker.engine);
    expect((await db.select().from(operations).where(eq(operations.id, cleanup.operationId)))[0].state).toBe("failed");
    expect((await db.select().from(commands).where(eq(commands.id, cleanup.id)))[0]).toEqual(before);
    if (state !== "cancelled") expect((await db.select().from(unresolvedExecutions).where(eq(unresolvedExecutions.commandId, cleanup.id)))[0].disposition).toBe("open");
  });
  it.each([true, false])("9R A2 preserves terminal reconciliation racing cleanup completion (transport accepted: %s)", async accepted => {
    const cleanup = await pendingCleanup();
    const entered = deferred(), release = deferred();
    const dispatch = dispatchCleanup(worker.engine, worker.gate, async () => {
      entered.resolve(); await release.promise;
      if (!accepted) throw new Error("injected transport failure");
    });
    try {
      await entered.promise;
      await db.update(commands).set({ state: "unresolved", settledAt: new Date(1000), failureReason: "reconciliation_expired" }).where(eq(commands.id, cleanup.id));
    } finally { release.resolve(); await dispatch; }
    expect((await db.select().from(commands).where(eq(commands.id, cleanup.id)))[0])
      .toMatchObject({ state: "unresolved", settledAt: new Date(1000), failureReason: "reconciliation_expired" });
  });
  it("9R A2 preserves completion that wins a real operation-lock race with the sweep", async () => {
    const cleanup = await pendingCleanup();
    const sending = deferred(), releaseSend = deferred(), locked = deferred(), releaseLock = deferred();
    const dispatch = dispatchCleanup(worker.engine, worker.gate, async () => { sending.resolve(); await releaseSend.promise; });
    await sending.promise;
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE id = ${cleanup.operationId}`;
    const blocker = db.transaction(async tx => {
      await tx.select().from(operations).where(eq(operations.id, cleanup.operationId)).for("update");
      locked.resolve(); await releaseLock.promise;
    });
    await locked.promise;
    const sweep = sweepDeadlines(worker.engine);
    try {
      await waitForLock("operations");
      releaseSend.resolve(); await dispatch;
    } finally { releaseSend.resolve(); releaseLock.resolve(); await Promise.all([dispatch, blocker, sweep]); }
    expect((await db.select().from(commands).where(eq(commands.id, cleanup.id)))[0].state).toBe("accepted");
    expect((await db.select().from(operations).where(eq(operations.id, cleanup.operationId)))[0].state).toBe("failed");
  });
  it.each(["unattributed", "attributed"] as const)("9R A3 quarantines %s unmatched input and continues valid correlation and deadlines", async ownershipState => {
    const p = await newPlan();
    const poison = await joined(p);
    await db.update(observations).set({ ownershipState, tenantId: ownershipState === "unattributed" ? null : "tnt_worker",
      clientId: ownershipState === "unattributed" ? null : "cli_worker", interactionId: null, legId: null,
      mediaSessionId: null, admissionId: null, causingCommandId: null, causingOperationId: null, causingSubmissionId: null })
      .where(eq(observations.inboxId, poison));
    const valid = await joined(p);
    const overdue = await worker.plan((await receipt("CA" + "2".repeat(32))).inboxId);
    if (overdue.status !== "planned") throw new Error("fixture refused");
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE id = ${overdue.plan.operationId}`;
    await correlateInbox(worker.engine); await sweepDeadlines(worker.engine);
    expect((await db.select().from(observationInbox).where(eq(observationInbox.id, poison)))[0]).toMatchObject({ state: "quarantined", appliedAt: null });
    expect((await db.select().from(observations).where(eq(observations.inboxId, poison)))[0].appliedAt).toBeNull();
    expect((await db.select().from(observationInbox).where(eq(observationInbox.id, valid)))[0].state).toBe("applied");
    expect((await db.select().from(operations).where(eq(operations.id, p.plan.operationId)))[0].state).toBe("effected");
    expect((await db.select().from(operations).where(eq(operations.id, overdue.plan.operationId)))[0].state).toBe("failed");
    const count = (await db.select().from(decisions)).length;
    await correlateInbox(worker.engine);
    expect(await db.select().from(decisions)).toHaveLength(count);
  });
  it.each(["lease expired", "command reassigned"])("9R A4 retains response evidence but refuses stale completion after a blocked DB marker: %s", async fault => {
    const cleanup = await pendingCleanup();
    const locked = deferred(), blocked = deferred(), release = deferred();
    const actualMark = submissionsModule.markPossiblyDelivered;
    vi.spyOn(submissionsModule, "markPossiblyDelivered").mockImplementationOnce(async id => {
      const blocker = db.transaction(async tx => {
        await tx.select().from(commandSubmissions).where(eq(commandSubmissions.id, id)).for("update");
        locked.resolve(); await release.promise;
      });
      await locked.promise;
      const write = actualMark(id);
      try { await waitForLock("command_submissions"); blocked.resolve(); }
      catch (error) { release.resolve(); throw error; }
      finally { await blocker; await write; }
    });
    const dispatch = dispatchCleanup(worker.engine, worker.gate, async () => {});
    try {
      await blocked.promise;
      if (fault === "lease expired") await sql`UPDATE executor_leases SET heartbeat_at = clock_timestamp() - interval '1 minute'`;
      else await sql`UPDATE commands SET executor_epoch = executor_epoch + 1 WHERE id = ${cleanup.id}`;
    } finally { release.resolve(); await dispatch; }
    const [submission] = await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, cleanup.id));
    expect(submission).toMatchObject({ responseClass: "accepted", respondedAt: expect.any(Date), knowledgeState: "execution-unknown" });
    expect((await db.select().from(commands).where(eq(commands.id, cleanup.id)))[0].state).toBe("submitted");
  });

  describe("E7 C4 the tick's lease budget", () => {
    async function pendingCleanups(n: number) {
      const plans = [];
      for (let i = 1; i <= n; i++) {
        const reply = await worker.plan((await receipt("CA" + String(i).repeat(32))).inboxId);
        if (reply.status !== "planned") throw new Error("fixture refused");
        plans.push(reply);
      }
      await sql`UPDATE interactions SET routing_generation = 2`;
      for (const p of plans) await joined(p);
      await correlateInbox(worker.engine);
      return (await db.select().from(commands)).filter(c => c.desiredEffect.kind === "leg.terminate-obsolete");
    }
    // A slow provider, without the wait: each send "takes" `ms` of both leases at the database and on the gate's clock.
    let clock = 0;
    const elapse = async (ms: number) => {
      clock += ms;
      await sql`WITH e AS (UPDATE engine_leases SET heartbeat_at = heartbeat_at - ${ms} * interval '1 millisecond')
        UPDATE executor_leases SET heartbeat_at = heartbeat_at - ${ms} * interval '1 millisecond'`;
    };
    const leftMs = async () => (await sql`SELECT LEAST(
      (SELECT extract(epoch FROM heartbeat_at + interval '10 seconds' - clock_timestamp()) * 1000 FROM engine_leases),
      (SELECT extract(epoch FROM heartbeat_at + interval '10 seconds' - clock_timestamp()) * 1000 FROM executor_leases))::float8 AS ms`)[0].ms as number;
    // Each terminate's declared worst case is the 4 s it takes (as Telnyx's 5 s, scaled).
    const budgets = { terminate: 4000, hold: 7000, originateIntoSession: 5000, startRecording: 3000, redirect: 7000, setRecordingPaused: 7500, setMember: 7000 };
    const renewing = () => new ExecutorGate(worker.executor, { sendBudgets: budgets, now: () => clock,
      renew: async () => { await heartbeatEngine(worker.engine); await heartbeatExecutor(worker.executor); } });
    const terminates = async () => (await db.select().from(commands).orderBy(commands.decisionSeq, commands.decisionOrdinal))
      .filter(c => c.desiredEffect.kind === "leg.terminate-obsolete").map(c => c.state);

    it("reproduction: one heartbeat a tick, three 4 s sends, and the lease is lost", async () => {
      await pendingCleanups(3);
      await dispatchCleanup(worker.engine, worker.gate, async () => { await elapse(4000); });
      expect(await terminates()).toEqual(["accepted", "accepted", "submitted"]); // completion refused: lease gone
      await expect(heartbeatExecutor(worker.executor)).rejects.toThrow("executor_lease_lost");
    });
    it("renewed between sends: all three sent in the tick, each with its budget of lease left, and the lease is never lost", async () => {
      expect(await pendingCleanups(3)).toHaveLength(3);
      const gate = renewing(), leftAtSend: number[] = [];
      await gate.renew(); // the tick's start
      await dispatchCleanup(worker.engine, gate, async () => { leftAtSend.push(await leftMs()); await elapse(4000); });
      expect(leftAtSend).toHaveLength(3);
      for (const left of leftAtSend) expect(left).toBeGreaterThan(budgets.terminate);
      expect(leftAtSend[2]).toBeGreaterThan(9000); // renewed before the third, not before the second
      expect(leftAtSend[1]).toBeLessThan(6100);
      expect(await terminates()).toEqual(["accepted", "accepted", "accepted"]);
      await gate.renew(); // the next tick
    });
    it("the fence refuses a send its leases cannot outlast: nothing sent, still pending, sent next tick", async () => {
      const [cleanup] = await pendingCleanups(1);
      const gate = renewing();
      await gate.renew();
      // A stall the gate's clock did not see (a lock wait): 7 s gone, 3 s left, 4 s needed.
      await sql`WITH e AS (UPDATE engine_leases SET heartbeat_at = heartbeat_at - interval '7 seconds')
        UPDATE executor_leases SET heartbeat_at = heartbeat_at - interval '7 seconds'`;
      const sent: string[] = [];
      await dispatchCleanup(worker.engine, gate, async ({ callSid }) => { sent.push(callSid); });
      expect(sent).toEqual([]);
      expect(await terminates()).toEqual(["pending"]);
      expect(await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, cleanup.id))).toHaveLength(0);
      await gate.renew();
      await dispatchCleanup(worker.engine, gate, async ({ callSid }) => { sent.push(callSid); });
      expect(sent).toHaveLength(1);
      expect(await terminates()).toEqual(["accepted"]);
    });
  });

  it("9V B1 refuses completion after taking a fresh lease lock then waiting on the command across expiry", async () => {
    const cleanup = await pendingCleanup();
    const marked = deferred(), releaseMarker = deferred(), locked = deferred(), releaseCommand = deferred();
    const actualMark = submissionsModule.markPossiblyDelivered;
    vi.spyOn(submissionsModule, "markPossiblyDelivered").mockImplementationOnce(async id => {
      await actualMark(id); marked.resolve(); await releaseMarker.promise;
    });
    const dispatch = dispatchCleanup(worker.engine, worker.gate, async () => {});
    await marked.promise;
    const blocker = db.transaction(async tx => {
      await tx.select().from(commands).where(eq(commands.id, cleanup.id)).for("update");
      locked.resolve(); await releaseCommand.promise;
    });
    try {
      await locked.promise;
      await sql`UPDATE executor_leases SET heartbeat_at = clock_timestamp() - interval '8 seconds'`;
      releaseMarker.resolve();
      // Completion now owns its first executor lease lock while still fresh.
      await waitForLock("commands");
      await sql`SELECT pg_sleep(2.2)`;
    } finally { releaseMarker.resolve(); releaseCommand.resolve(); await Promise.all([blocker, dispatch]); }
    expect((await db.select().from(commands).where(eq(commands.id, cleanup.id)))[0].state).toBe("submitted");
    expect((await db.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, cleanup.id)))[0].responseClass).toBe("accepted");
  });
  it.each([null, 5])("9Z A3 refuses caller-stamped local timing without measured provenance (bound %s)", async errorBoundMs => {
    const before = (await db.select().from(decisions)).length;
    await expect(decide(worker.engine, d => d.event("test.forged_local", {}, {
      occurredAt: new Date("2017-06-01T20:48:32Z"), timingQuality: "local", errorBoundMs,
    }))).rejects.toThrow("event_timing_evidence_invalid");
    expect(await db.select().from(decisions)).toHaveLength(before);
  });
  it.each(["quality", "timestamp"])("9Z A3 refuses a provider source's %s being strengthened or rewritten", async change => {
    const plan = await newPlan(), inboxId = await joined(plan);
    const stamp = new Date("2017-06-01T20:48:32Z");
    await db.update(observations).set({ timingQuality: "provider-asserted", providerTime: stamp }).where(eq(observations.inboxId, inboxId));
    const [source] = await db.select().from(observations).where(eq(observations.inboxId, inboxId));
    await expect(decide(worker.engine, d => d.event("test.forged_provider", {}, {
      causedByObservationId: source.id, timingQuality: change === "quality" ? "local" : "provider-asserted",
      occurredAt: change === "timestamp" ? new Date(stamp.getTime() + 1) : stamp,
      errorBoundMs: change === "quality" ? 1 : null,
    }))).rejects.toThrow("event_timing_evidence_invalid");
  });
  it("9Z A3 preserves a measured local observation's bound and durable provenance", async () => {
    const plan = await newPlan(), inboxId = await joined(plan);
    const stamp = new Date(), nodeGeneration = newId("ndg");
    await db.update(observations).set({ source: "node-journal", nodeGeneration,
      timingQuality: "local", providerTime: stamp, errorBoundMs: 17, clockQuality: "synced", clockErrorBoundMs: 3 })
      .where(eq(observations.inboxId, inboxId));
    const [source] = await db.select().from(observations).where(eq(observations.inboxId, inboxId));
    await correlateInbox(worker.engine);
    const event = (await db.select().from(callEvents)).find(row => row.type === "member.joined");
    expect(event).toMatchObject({ occurredAt: stamp, timingQuality: "local", errorBoundMs: 17, causedByObservationId: source.id });
    expect((await db.select().from(observations).where(eq(observations.id, event!.causedByObservationId!)))[0])
      .toMatchObject({ source: "node-journal", nodeGeneration, clockQuality: "synced", clockErrorBoundMs: 3 });
  });
  it("9Z A3 refuses a local observation without a measured bound before application commits", async () => {
    const plan = await newPlan(), inboxId = await joined(plan);
    await db.update(observations).set({ source: "node-journal", nodeGeneration: newId("ndg"),
      timingQuality: "local", providerTime: new Date(), errorBoundMs: null }).where(eq(observations.inboxId, inboxId));
    // The incident: one observation that cannot be applied no longer stops the worker's tick
    // (`tickItem`); it stays pending, is retried, and is surfaced once.
    expectTickFailure("observation");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try { await correlateInbox(worker.engine); } finally { errors.mockRestore(); }
    // What a lead reads for it is lib/lead/alerts.test.ts.
    expect((await db.select().from(callEvents).where(eq(callEvents.type, "alert.raised"))).map(e => e.payload))
      .toEqual([expect.objectContaining({ kind: "tick_item_failed", sweep: "observation", reason: "event_timing_evidence_invalid" })]);
    expect((await db.select().from(observations).where(eq(observations.inboxId, inboxId)))[0].appliedAt).toBeNull();
    expect((await db.select().from(operations).where(eq(operations.id, plan.plan.operationId)))[0].state).toBe("in_flight");
  });
  it("serializes concurrent decisions so allocation sequence is commit order", async () => {
    const entered = deferred(), release = deferred();
    const first = decide(worker.engine, async d => { await d.event("test.first", {}); entered.resolve(); await release.promise; return d.seq; });
    await entered.promise;
    const second = decide(worker.engine, async d => { await d.event("test.second", {}); return d.seq; });
    try {
      await waitForLock("engine_leases");
      expect(await db.select().from(decisions)).toHaveLength(0);
    } finally { release.resolve(); }
    const [a, b] = await Promise.all([first, second]);
    expect(b > a).toBe(true);
    expect((await db.select().from(callEvents).orderBy(callEvents.logPosition)).map(r => r.type)).toEqual(["test.first", "test.second"]);
  });
  it("refuses a decision after its engine lease has been lost", async () => {
    await sql`UPDATE engine_leases SET heartbeat_at = clock_timestamp() - interval '1 minute'`;
    await acquireEngineLease(testIdentity(2));
    await expect(decide(worker.engine, d => d.event("should.not.commit", {}))).rejects.toThrow("engine_lease_lost");
    expect(await db.select().from(decisions)).toHaveLength(0);
  });
  it("refuses executor takeover without a stop proof and durably records the refusal", async () => {
    const proof = vi.fn(async () => false);
    await expect(acquireExecutorLease(testIdentity(2), worker.engine, proof)).rejects.toThrow("executor_takeover_blocked");
    expect(proof).toHaveBeenCalledWith(testIdentity(), expect.any(Date)); // review F2/RV2: with its last heartbeat
    expect(await db.select().from(executorLeases)).toHaveLength(1);
    expect(await db.select().from(commandSubmissions)).toHaveLength(0);
    expect((await db.select().from(callEvents))[0].type).toBe("executor.takeover_blocked");
  });
  it("accepts proof of the specific terminated instance with nonzero in-flight, preserving uncertainty", async () => {
    await newPlan();
    const next = await acquireExecutorLease(testIdentity(2), worker.engine, async id => id === testIdentity());
    const [old] = await db.select().from(executorLeases).where(eq(executorLeases.epoch, worker.executor.executorEpoch));
    expect(old.stopProof).toBe("process-instance-terminated");
    expect(old.inFlightAtProof).toBe(1);
    expect(next.executorEpoch).toBe(2);
    expect((await db.select().from(commands))[0].state).toBe("uncertain");
    expect(next.recoveryRequired).toBe(true); // FX-7 inventory has not happened.
    await expect(new ExecutorGate(next).run(async () => "send")).rejects.toThrow("executor_inventory_required");
  });
  it("accepts delivery evidence during recovery while refusing new document handoffs", async () => {
    const p = await newPlan();
    const next = await acquireExecutorLease(testIdentity(2), worker.engine, async () => true);
    const server = await listenForDecisions({ port: 0, secret: "test-secret", gate: new ExecutorGate(next), plan: worker.plan });
    try {
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const headers = { authorization: "Bearer test-secret" };
      expect((await fetch(`${url}/plan`, { method: "POST", headers, body: "{}" })).status).toBe(503);
      expect((await fetch(`${url}/delivered`, { method: "POST", headers, body: JSON.stringify({ submissionId: p.submissionId }) })).status).toBe(200);
      expect((await db.select().from(commandSubmissions))[0]).toMatchObject({ dispatchedAt: expect.any(Date), knowledgeState: "execution-unknown" });
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("full review m5: during recovery a call's action is refused as reconnecting, and a wrap-up (no provider request) is answered", async () => {
    const next = await acquireExecutorLease(testIdentity(2), worker.engine, async () => true);
    const asked: string[] = [];
    const server = await listenForDecisions({ port: 0, secret: "test-secret", gate: new ExecutorGate(next), plan: worker.plan,
      hangUp: (async () => { asked.push("hangup"); return { status: "ended" }; }) as never,
      wrapUp: (async () => { asked.push("wrapup"); return { status: "saved" }; }) as never });
    try {
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const headers = { authorization: "Bearer test-secret" };
      const call = { userId: "usr_" + "a".repeat(16), agentSessionId: "ses_" + "a".repeat(16), generation: 1, interactionId: "int_" + "a".repeat(16) };
      const hang = await fetch(`${url}/hangup`, { method: "POST", headers, body: JSON.stringify(call) });
      expect([hang.status, await hang.json()]).toEqual([503, { error: "phone_system_reconnecting" }]);
      const wrap = await fetch(`${url}/wrapup`, { method: "POST", headers, body: JSON.stringify({ ...call, outcome: "resolved", note: null }) });
      expect([wrap.status, await wrap.json()]).toEqual([200, { status: "saved" }]);
      expect(asked).toEqual(["wrapup"]);
      // The console's route says so in turn (`unavailable`), and the console's words follow from the code.
      expect(await unavailable(new Error("phone_system_reconnecting")).json()).toEqual({ code: "phone_system_reconnecting" });
      expect(await unavailable(new Error("engine_unavailable")).json()).toEqual({ code: "agent_leg_unavailable" });
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("review F5: an engine idle for want of a phone provider refuses as provider_unconfigured, never as reconnecting", async () => {
    const next = await acquireExecutorLease(testIdentity(2), worker.engine, async () => true);
    const server = await listenForDecisions({ port: 0, secret: "test-secret", gate: new ExecutorGate(next), plan: worker.plan, providerUnconfigured: true });
    try {
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const call = { userId: "usr_" + "a".repeat(16), agentSessionId: "ses_" + "a".repeat(16), generation: 1, interactionId: "int_" + "a".repeat(16) };
      const hang = await fetch(`${url}/hangup`, { method: "POST", headers: { authorization: "Bearer test-secret" }, body: JSON.stringify(call) });
      expect([hang.status, await hang.json()]).toEqual([503, { error: "provider_unconfigured" }]);
      expect(await unavailable(new Error("provider_unconfigured")).json()).toEqual({ code: "provider_unconfigured" });
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("driver parity: a line with no join app refuses every console action as softphone_unconfigured — not a 404 read as \"Cape is down\"", async () => {
    // As `startEngine` builds it on Twilio with TWILIO_TWIML_APP_SID unset: inbound served, none of the agent services given.
    const server = await listenForDecisions({ port: 0, secret: "test-secret", gate: worker.gate, plan: worker.plan, softphoneUnconfigured: true });
    try {
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const headers = { authorization: "Bearer test-secret" };
      const ref = { userId: "usr_" + "a".repeat(16), agentSessionId: "ses_" + "a".repeat(16), generation: 1 };
      for (const [path, body] of [["/device-token", { ...ref, purpose: "call" }], ["/session", { userId: ref.userId }], ["/hangup", { ...ref, interactionId: "int_" + "a".repeat(16) }]] as const) {
        const res = await fetch(`${url}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
        expect([path, res.status, await res.json()]).toEqual([path, 503, { error: "softphone_unconfigured" }]);
      }
      // A provider's own agent-join webhook is still a plain 404 here: no TwiML App names it.
      expect((await fetch(`${url}/agent-join`, { method: "POST", headers, body: "{}" })).status).toBe(404);
      expect(await unavailable(new Error("softphone_unconfigured")).json()).toEqual({ code: "softphone_unconfigured" });
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("driver parity: a Telnyx connection not safe for this server refuses a token as agent_connection_unsafe, not as Cape being down", async () => {
    const server = await listenForDecisions({ port: 0, secret: "test-secret", gate: worker.gate, plan: worker.plan,
      deviceToken: (async () => { throw new Error("telnyx_connection_unsafe:webhook_url_not_this_instance"); }) as never });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const res = await fetch(`${url}/device-token`, { method: "POST", headers: { authorization: "Bearer test-secret" },
        body: JSON.stringify({ userId: "usr_" + "a".repeat(16), agentSessionId: "ses_" + "a".repeat(16), generation: 1, purpose: "call" }) });
      expect([res.status, await res.json()]).toEqual([503, { error: "agent_connection_unsafe" }]);
      expect(await unavailable(new Error("agent_connection_unsafe")).json()).toEqual({ code: "agent_connection_unsafe" });
    } finally { errors.mockRestore(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("advances leaderEpoch and executorEpoch independently", async () => {
    await stopEngine(worker.engine);
    const leader2 = await acquireEngineLease(testIdentity(2));
    await stopEngine(leader2);
    const leader3 = await acquireEngineLease(testIdentity(3));
    expect(leader3.leaderEpoch).toBe(3);
    expect((await db.select().from(executorLeases))[0].epoch).toBe(1);
    await worker.gate.stop(leader3);
    const executor2 = await acquireExecutorLease(testIdentity(3), leader3);
    expect(executor2.executorEpoch).toBe(2);
    expect(executor2.recoveryRequired).toBe(true); // FX-7 applies even after a clean stop.
    expect((await db.select().from(engineLeases).where(eq(engineLeases.state, "active")))[0].epoch).toBe(3);
  });
  it("self-fences only after its actual in-flight handoff drains", async () => {
    const release = deferred(), entered = deferred();
    const handoff = worker.gate.run(async () => { entered.resolve(); await release.promise; });
    await entered.promise;
    const stopped = worker.gate.stop(worker.engine);
    await expect(worker.gate.run(async () => "new send")).rejects.toThrow("executor_self_fenced");
    expect((await db.select().from(executorLeases))[0].state).toBe("active");
    release.resolve(); await handoff; await stopped;
    expect((await db.select().from(executorLeases))[0]).toMatchObject({ state: "stopped", stopProof: "self-fenced", inFlightAtProof: 0 });
  });
  it("finds the committed decision after response loss, and refuses remint/replay", async () => {
    const r = await receipt();
    const ctx = { inboxId: r.inboxId, accountSid: e.TWILIO_ACCOUNT_SID!, callSid: "CA" + "1".repeat(32), baseUrl: e.BASE_URL,
      attribution: { state: "attributed" as const, numberId: "num_worker", tenantId: "tnt_worker", clientId: "cli_worker", label: "Worker", greeting: null } };
    const result = await planInboundCall(worker.engine, ctx, e.APP_SECRET);
    if (result.status !== "planned") throw new Error("fixture refused");
    expect(await db.select().from(commandSubmissions)).toHaveLength(0);
    const retry = await worker.plan((await receipt()).inboxId);
    expect(retry).toMatchObject({ status: "refused", existingCommandId: result.commandId });
    expect(await db.select().from(instructionTokens)).toHaveLength(1);
    expect(await db.select().from(interactions)).toHaveLength(1);
    expect(renderInboundDocument(await readCommittedPlan(result.tokenId, e.APP_SECRET))).toBe(renderInboundDocument(result.plan));
  });
  it("keeps pre-send, possible delivery and observed join distinct without claiming audio", async () => {
    const p = await newPlan();
    const [event] = await db.select().from(callEvents).where(eq(callEvents.type, "inbound.plan_committed"));
    const [command] = await db.select().from(commands).where(eq(commands.id, p.commandId));
    const [operation] = await db.select().from(operations).where(eq(operations.id, p.plan.operationId));
    expect(event.payload.deadlineAnchorKind).toBe("pre-commit-db-sample");
    expect(command.deadline.getTime()).toBe(Date.parse(String(event.payload.deadlineAnchor)) + 2000);
    expect(operation.effectDeadline.getTime()).toBe(command.deadline.getTime() + p.plan.prejoinBoundSeconds * 1000 + 60000);
    let [submission] = await db.select().from(commandSubmissions);
    expect(submission.preSentAt).toBeInstanceOf(Date);
    expect(submission.dispatchedAt).toBeNull();
    expect(submission.knowledgeState).toBe("execution-unknown");
    await markPossiblyDelivered(p.submissionId);
    [submission] = await db.select().from(commandSubmissions);
    expect(submission.dispatchedAt).toBeInstanceOf(Date);
    expect(submission.knowledgeState).toBe("execution-unknown");
    await joined(p); await correlateInbox(worker.engine);
    expect((await db.select().from(operations))[0].state).toBe("effected");
    expect((await db.select().from(callEvents)).some(e => e.type === "media.established")).toBe(false);
  });
  it("treats a repeated confirmed join as idempotent instead of evicting its current leg", async () => {
    const p = await newPlan();
    await joined(p); await correlateInbox(worker.engine);
    await joined(p); await correlateInbox(worker.engine);
    expect((await db.select().from(operations))[0].state).toBe("effected");
    expect(await db.select().from(commands)).toHaveLength(1);
  });
  it("REV-1 refuses a stale observed revision and rolls its decision back", async () => {
    const p = await newPlan();
    const count = (await db.select().from(decisions)).length;
    await expect(decide(worker.engine, async d => {
      await d.revise([{ resourceId: p.plan.legId, kind: "leg", observedRevision: 0, barrierSeq: 0 }]);
    })).rejects.toThrow("decision_revision_conflict");
    expect(await db.select().from(decisions)).toHaveLength(count);
    expect((await db.select().from(resources)).every(r => r.currentRevision === 1)).toBe(true);
  });
  it("refuses dispatch after the bounded commit/handoff window without a submission", async () => {
    const r = await receipt();
    const p = await planInboundCall(worker.engine, { inboxId: r.inboxId, accountSid: e.TWILIO_ACCOUNT_SID!, callSid: "CA" + "1".repeat(32), baseUrl: e.BASE_URL,
      attribution: { state: "attributed", numberId: "num_worker", tenantId: "tnt_worker", clientId: "cli_worker", label: "Worker", greeting: null } }, e.APP_SECRET);
    if (p.status !== "planned") throw new Error("fixture refused");
    await sql`UPDATE commands SET deadline = clock_timestamp() - interval '1 second'`;
    const { prepareSubmission } = await import("@/lib/executor/submissions");
    await expect(prepareSubmission(worker.engine, worker.executor, p.commandId, "expired")).rejects.toThrow("dispatch_deadline_expired");
    expect(await db.select().from(commandSubmissions)).toHaveLength(0);
  });
  it("does not let a stale-generation join complete a live operation or evict a current leg", async () => {
    const p = await newPlan();
    const inboxId = await joined(p, 0);
    await correlateInbox(worker.engine);
    expect((await db.select().from(operations))[0].state).toBe("in_flight");
    expect(await db.select().from(commands)).toHaveLength(1);
    expect((await db.select().from(observationInbox).where(eq(observationInbox.id, inboxId)))[0].state).toBe("quarantined");
  });
  it("fails an overdue operation without HTTP or retries and never auto-closes its uncertainty", async () => {
    await newPlan();
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second'`;
    await sweepDeadlines(worker.engine); await sweepDeadlines(worker.engine);
    expect((await db.select().from(operations))[0]).toMatchObject({ state: "failed", failureReason: "effect_deadline_exceeded" });
    expect(await db.select().from(commandSubmissions)).toHaveLength(1);
    expect((await db.select().from(commandSubmissions))[0].proofSource).toBeNull();
    expect((await db.select().from(unresolvedExecutions))[0].disposition).toBe("open");
  });
  it("queues and dispatches preemptive termination for a proven obsolete late join", async () => {
    const p = await newPlan();
    await sql`UPDATE interactions SET routing_generation = 2`;
    await joined(p); await correlateInbox(worker.engine);
    const cleanup = (await db.select().from(commands)).find(c => c.desiredEffect.kind === "leg.terminate-obsolete")!;
    expect(cleanup).toMatchObject({ fenceClass: "epoch-only", priority: "preemptive", effectClass: "convergent" });
    // Review EB A1: the barrier is the obsolete leg's alone — never the room it shares with members who are current.
    expect((await db.select().from(resources)).map(r => [r.id, r.barrierSeq]).sort()).toEqual(
      (await db.select().from(resources)).map(r => [r.id, r.id === p.plan.legId ? 1 : 0]).sort());
    expect(cleanup.affectedResources).toEqual([p.plan.legId]);
    const terminate = vi.fn(async () => {});
    await dispatchCleanup(worker.engine, worker.gate, terminate);
    expect(terminate).toHaveBeenCalledOnce();
    expect((await db.select().from(operations).where(eq(operations.id, cleanup.operationId)))[0].state).toBe("in_flight");
    await dispatchCleanup(worker.engine, worker.gate, terminate);
    expect(terminate).toHaveBeenCalledOnce();
  });
  it.each([false, true])("records a cleanup termination without promoting an overdue operation (already failed: %s)", async failed => {
    const p = await newPlan();
    await sql`UPDATE interactions SET routing_generation = 2`;
    await joined(p); await correlateInbox(worker.engine);
    const cleanup = (await db.select().from(commands)).find(c => c.desiredEffect.kind === "leg.terminate-obsolete")!;
    await dispatchCleanup(worker.engine, worker.gate, async () => {});
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second' WHERE id = ${cleanup.operationId}`;
    if (failed) await sweepDeadlines(worker.engine);
    const inboxId = await joined(p);
    await db.update(observations).set({ type: "leg.ended", causingOperationId: cleanup.operationId, causingCommandId: cleanup.id })
      .where(eq(observations.inboxId, inboxId));
    await correlateInbox(worker.engine); await sweepDeadlines(worker.engine);
    expect((await db.select().from(operations).where(eq(operations.id, cleanup.operationId)))[0].state).toBe("failed");
    expect((await db.select().from(callEvents)).some(e => e.type === "cleanup.effected")).toBe(false);
    expect((await db.select().from(callEvents)).some(e => e.type === "cleanup.termination_observed")).toBe(true);
  });
  it("requires RPC authentication even over loopback and rejects a missing secret", async () => {
    await expect(listenForDecisions({ port: 0, secret: undefined, gate: worker.gate, plan: worker.plan })).rejects.toThrow("engine_rpc_secret_missing");
    const server = await listenForDecisions({ port: 0, secret: "test-secret", gate: worker.gate, plan: worker.plan });
    try {
      const port = (server.address() as { port: number }).port;
      expect((server.address() as { address: string }).address).toBe("127.0.0.1");
      const r = await receipt();
      const url = `http://127.0.0.1:${port}/plan`;
      expect((await fetch(url, { method: "POST", body: JSON.stringify({ inboxId: String(r.inboxId) }) })).status).toBe(403);
      expect(await db.select().from(decisions)).toHaveLength(0);
      const response = await fetch(url, { method: "POST", headers: { authorization: "Bearer test-secret" }, body: JSON.stringify({ inboxId: String(r.inboxId) }) });
      expect(response.status).toBe(200);
      expect((await response.json()).status).toBe("planned");
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it("stage 5e: /supervise-availability answers the line's modes as the engine sees them (its test seam included), for the web's board and strip", async () => {
    const modes = { listen: "yes", whisper: "unproven", barge: "yes" } as const;
    const server = await listenForDecisions({ port: 0, secret: "test-secret", gate: worker.gate, plan: worker.plan,
      supervise: { availability: () => modes } as unknown as ReturnType<typeof superviseService> });
    try {
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/supervise-availability`;
      const asked = await fetch(url, { method: "POST", headers: { authorization: "Bearer test-secret" }, body: "{}" });
      expect(asked.status).toBe(200);
      expect(await asked.json()).toEqual(modes);
      expect((await fetch(url, { method: "POST", body: "{}" })).status).toBe(403);
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  describe("the device-token relay's time budget (flake 8 Oct: 503 agent_leg_unavailable)", () => {
    const issued = { status: "issued", driver: "telnyx", token: "a.b.c", identity: "gencred", ttlSeconds: 3600, edge: null, expiresAt: "2026-10-08T15:00:00.000Z" };
    const slowly = <T>(value: T) => async () => { await new Promise(r => setTimeout(r, 2600)); return value; };
    async function post(server: Awaited<ReturnType<typeof listenForDecisions>>, path: string, body: unknown) {
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}${path}`;
      return fetch(url, { method: "POST", headers: { authorization: "Bearer test-secret" }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(DEVICE_TOKEN_RPC_TIMEOUT_MS) });
    }
    // One slow engine for every budget, its slow requests at once, so the 2.6 s is paid once (it was four times).
    it("a Telnyx mint slower than the decision RPCs' 2 s (first open after a gap sweeps expired credentials) still reaches the console; REVIEW-2 m7: the Preview card's read gets its own 5 s; a decision is still cut at 2 s (G7a), and that reply nobody is waiting for any more still drains, so SIGTERM can self-fence", async () => {
      const card = { lists: [], lead: null, empty: "no_lists" };
      const server = await listenForDecisions({ port: 0, secret: "test-secret", gate: worker.gate,
        plan: slowly({ status: "planned" }) as unknown as typeof worker.plan,
        deviceToken: slowly(issued) as unknown as ReturnType<typeof deviceTokenService>,
        preview: slowly(card) as unknown as NonNullable<Parameters<typeof listenForDecisions>[0]["preview"]> });
      try {
        const minted = post(server, "/device-token", { userId: "usr_" + "a".repeat(16), agentSessionId: "ses_" + "b".repeat(16), generation: 1 });
        const previewed = post(server, "/preview", { userId: "usr_" + "a".repeat(16), tenantId: "tnt_calls", claim: false, meta: { ip: null, userAgent: null } });
        minted.catch(() => {}); previewed.catch(() => {}); // awaited below, after the decision's cut
        await expect(post(server, "/plan", { inboxId: "1" })).rejects.toThrow("fetch failed");
        const token = await minted;
        expect(token.status).toBe(200);
        expect(await token.json()).toMatchObject({ status: "issued", token: "a.b.c" });
        const read = await previewed;
        expect(read.status).toBe(200);
        expect(await read.json()).toEqual(card);
        expect(PREVIEW_RPC_TIMEOUT_MS).toBe(5000);
        // The slow decision finishes after its socket is gone (with the two above).
        const stopped = await Promise.race([worker.gate.stop(worker.engine).then(() => "self-fenced"),
          new Promise<string>(resolve => setTimeout(() => resolve("still draining"), 3000))]);
        expect(stopped).toBe("self-fenced");
      } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
    }, 15_000);
    it("a failed mint is a 503 whose cause is in the engine log, with no credential id in it", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const server = await listenForDecisions({ port: 0, secret: "test-secret", gate: worker.gate, plan: worker.plan,
        deviceToken: (async () => { throw new TelnyxApiError(429, "/v2/telephony_credentials/0f0e2c8a-1b2c-4d5e-8f90-a1b2c3d4e5f6/token"); }) as unknown as ReturnType<typeof deviceTokenService> });
      try {
        const response = await post(server, "/device-token", { userId: "usr_" + "a".repeat(16), agentSessionId: "ses_" + "b".repeat(16), generation: 1, purpose: "preflight" });
        expect(response.status).toBe(503);
        expect(logged).toHaveBeenCalledWith(expect.stringMatching(/^\[cape\] device token not issued after \d+ ms: Error: telnyx_api_429 on \/v2\/telephony_credentials\/:id\/token$/));
      } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
    });
  });
  it("runs the real worker deadline clock without requests and self-fences on SIGTERM", async () => {
    const p = await newPlan();
    // Simulate the callback receiver dying after persistence, before normalize.
    const callback = await persistDelivery({ driver: "twilio", eventType: "conference-status", stableKey: null,
      signatureVerified: true, verification: verificationEvidence({ valid: true, keyUsed: "current" }, e.BASE_URL, "form"),
      receivedAt: new Date(), rawBody: Buffer.from(new URLSearchParams({ AccountSid: e.TWILIO_ACCOUNT_SID!,
        ConferenceSid: "CF" + "2".repeat(32), CallSid: "CA" + "1".repeat(32), FriendlyName: p.plan.mediaSessionId,
        ParticipantLabel: p.plan.legId, StatusCallbackEvent: "participant-hold", SequenceNumber: "2" }).toString()),
      contentType: "application/x-www-form-urlencoded", url: e.BASE_URL, headers: {}, idempotencyToken: null });
    await sql`UPDATE operations SET effect_deadline = clock_timestamp() - interval '1 second'`;
    await worker.gate.stop(worker.engine); await stopEngine(worker.engine);
    const abandoned = await receipt("CA" + "3".repeat(32));
    const abandonedAction = await receipt("CA" + "4".repeat(32));
    const fresh = await receipt("CA" + "5".repeat(32));
    await sql`UPDATE observation_inbox SET received_at = clock_timestamp() - interval '1 minute' WHERE id IN (${String(abandoned.inboxId)}, ${String(abandonedAction.inboxId)})`;
    await sql`UPDATE observation_inbox SET event_type = 'instruction-request:dial-action' WHERE id = ${String(abandonedAction.inboxId)}`;
    const socket = createServer();
    await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
    const port = (socket.address() as { port: number }).port;
    await new Promise<void>(resolve => socket.close(() => resolve()));
    // Own child only; fake provider credentials and recovery mode forbid egress.
    const child = spawn(process.execPath, ["--import", "tsx", "lib/engine/main.ts"], { cwd: process.cwd(),
      env: { ...process.env, CAPE_ENGINE_SECRET: "test-worker-process-secret-00000000", CAPE_ENGINE_PORT: String(port) }, stdio: "pipe" });
    let errors = "";
    child.stderr.on("data", chunk => { errors += chunk.toString(); });
    const exited = once(child, "exit");
    const running = () => { if (child.exitCode !== null) throw new Error(`worker exited ${child.exitCode}: ${errors}`); };
    try {
      // Two waits, not one guess (one 8 s wait failed twice on CI, the first tick under way): first the
      // engine is up, its leases taken (a cold start compiles its imports under tsx), then its first tick, a second later,
      // has done all of this with no request arriving. Together under INSTRUCTION_RECEIPT_GRACE_MS (30 s), or `fresh` is refused too.
      await vi.waitFor(async () => {
        running();
        const [lease] = await db.select().from(executorLeases).where(eq(executorLeases.state, "active"));
        expect(lease && JSON.parse(lease.instanceIdentity).pid).toBe(child.pid);
      }, { timeout: 11_000, interval: 100 });
      await vi.waitFor(async () => {
        running();
        expect((await db.select().from(operations))[0].state).toBe("failed");
        expect((await db.select().from(observations).where(eq(observations.inboxId, callback.inboxId)))[0])
          .toMatchObject({ type: "member.held", appliedAt: expect.any(Date), providerTime: null, timingQuality: "unknown" });
        for (const id of [abandoned.inboxId, abandonedAction.inboxId])
          expect((await db.select().from(observationInbox).where(eq(observationInbox.id, id)))[0].state).toBe("refused");
      }, { timeout: 6000, interval: 100 });
      expect(await db.select().from(commandSubmissions)).toHaveLength(1);
      expect(await db.select().from(interactions)).toHaveLength(1); // No instruction replay/remint.
      expect((await db.select().from(observationInbox).where(eq(observationInbox.id, fresh.inboxId)))[0].state).toBe("pending");
      const [leader] = await db.select().from(engineLeases).where(eq(engineLeases.state, "active"));
      const [executor] = await db.select().from(executorLeases).where(eq(executorLeases.state, "active"));
      expect(JSON.parse(leader.instanceIdentity).pid).toBe(child.pid);
      expect(executor.instanceIdentity).toBe(leader.instanceIdentity);
      expect(executor.heartbeatAt.getTime()).toBeGreaterThan(executor.startedAt.getTime());
      child.kill("SIGTERM");
      expect(await exited).toEqual([0, null]);
      expect((await db.select().from(executorLeases).where(eq(executorLeases.epoch, executor.epoch)))[0])
        .toMatchObject({ state: "stopped", stopProof: "self-fenced", inFlightAtProof: 0 });
      expect(await db.select().from(engineLeases).where(eq(engineLeases.state, "active"))).toHaveLength(0);
    } finally { if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; } }
  });
});
