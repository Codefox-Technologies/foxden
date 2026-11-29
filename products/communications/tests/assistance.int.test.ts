import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { provisionUser } from "@/lib/auth/service";
import { createDatabase, type Database } from "@/lib/db/client";
import { getConversation, sendStaffMessage, updateConversation } from "@/lib/domain/staff";
import { startVisitorSession, sendVisitorMessage, getVisitorConversation } from "@/lib/domain/visitor";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL, deactivateTestUser, interruptTestAiRun, reserveTestAiBudget, resetTestAiRateWindow } from "./helpers/database";

import { getAiPolicy, setAiPolicy, requestAiRun, getAiRun, listAiRuns, dismissAiRun } from "@/lib/ai/service";
import { ASSISTANCE_CORPUS_VERSION, recordEvaluation } from "@/lib/ai/evaluations";
import { ADMIN_USAGE_REASONS, autoNeedsEvaluationWords, reasons } from "@/lib/ai/reasons";
import { processNextAiRun } from "@/lib/ai/worker";
import { forgetAiBlock } from "@/lib/ai/client";
import { importKnowledge, publishKnowledge, withdrawKnowledge } from "@/lib/knowledge/service";
import { inboxGrants, inboxes } from "@/lib/db/schema";
import type { LlmClient, CompletionRequest } from "@codefox/shared/ai";
import { afterTransactionStatement } from "./helpers/transactions";

const inboxId = "00000000-0000-4000-8000-000000000001";
function deferred() { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; }
function client(handler?: (request: CompletionRequest) => Promise<string>): LlmClient {
  return { configured: true, provider: "admin", complete: vi.fn(async () => { throw new Error("Use detailed completion"); }),
    completeDetailed: vi.fn(async (request) => {
      const data = JSON.parse(request.user);
      const text = handler ? await handler(request) : JSON.stringify(request.tier === "best"
        ? { body: "Internal summary", messageIds: data.conversation.map((m: { id: string }) => m.id) }
        : { decision: "draft", body: "Our opening hours are weekdays.", evidence: [{ chunkId: data.evidence[0].chunkId, quote: "Opening hours" }], reason: null });
      return { text, provider: "admin", model: "fixture", latencyMs: 1, usage: { inputTokens: 20, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 } };
    }) };
}

describe("guarded assistance", () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeAll(async () => {
    process.env.APP_SECRET = "a-communications-test-secret-long-enough";
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.BASE_URL = "https://communications.example.test";
    await prepareTestDatabase();
    ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });
  beforeEach(async () => {
    await resetTestDatabase();
    process.env.CODEFOX_AUTH_ORIGIN = "https://admin.fixture.test";
    process.env.CODEFOX_AUTH_FEED_SECRET = "f".repeat(40);
    forgetAiBlock();
  });
  async function fixture(options: { evidence?: boolean; expires?: number } = {}) {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "PRIVATE STAFF NAME", password: "long-password-one", role: "admin" });
    const member = await provisionUser(db, { email: "member@example.test", name: "PRIVATE MEMBER NAME", password: "long-password-two", role: "member" });
    await db.insert(inboxGrants).values({ inboxId, userId: member.id });
    const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const sent = await sendVisitorMessage(db, visitor.token, { body: "Opening hours?", requestId: randomUUID() });
    const thread = await getConversation(db, member, sent.id!);
    let source;
    if (options.evidence !== false) {
      source = await importKnowledge(db, admin, { inboxId, title: "Hours", audience: "external", filename: "hours.txt", mediaType: "text/plain", bytes: Buffer.from("Opening hours are weekdays.") });
      source = await publishKnowledge(db, admin, { versionId: source.versions[0].id, expectedRevision: source.revision, effectiveFrom: new Date(Date.now() - 1000).toISOString(), supersedesVersionId: null, effectiveUntil: options.expires ? new Date(Date.now() + options.expires).toISOString() : null });
    }
    await setAiPolicy(db, admin, { inboxId, mode: "draft", expectedRevision: 0 });
    const request = (kind: "reply" | "summary" = "reply", requestId = randomUUID()) => requestAiRun(db, member, thread.id, { kind, requestId, expectedVersion: thread.version });
    return { admin, member, visitor, thread, source, request };
  }
  afterAll(async () => close?.());
  it("rejects an unknown AI run inside the real staff send transaction", async () => {
    const actor = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const sent = await sendVisitorMessage(db, visitor.token, { body: "Opening hours?", requestId: randomUUID() });
    const conversation = await getConversation(db, actor, sent.id!);
    const input = { body: "Unchecked AI answer", kind: "outgoing" as const, expectedVersion: conversation.version, requestId: randomUUID(), aiRunId: randomUUID() };
    await expect(sendStaffMessage(db, actor, conversation.id, input)).rejects.toMatchObject({ code: "ai_run_unusable" });
    expect((await db.execute(sql`select id from messages where kind = 'outgoing'`)).length).toBe(0);
  });
  it("reads default off without writes and distinguishes off from incomplete configuration", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    expect(await getAiPolicy(db, admin, inboxId)).toMatchObject({ mode: "off", revision: 0, aiSource: "admin", adminUsageUrl: "https://admin.fixture.test/usage" });
    expect(await db.execute(sql`select * from ai_policies`)).toHaveLength(0);
    const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    const sent = await sendVisitorMessage(db, visitor.token, { body: "Hello", requestId: randomUUID() });
    const thread = await getConversation(db, admin, sent.id!);
    const request = { kind: "reply" as const, requestId: randomUUID(), expectedVersion: thread.version };
    await expect(requestAiRun(db, admin, thread.id, request)).rejects.toMatchObject({ code: "ai_off" });
    await setAiPolicy(db, admin, { inboxId, mode: "draft", expectedRevision: 0 });
    // Admin disconnected, a vendor key left behind: AI is off, and the key routes nothing around the gateway.
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    process.env.ANTHROPIC_API_KEY = "leftover-vendor-key";
    try {
      await expect(requestAiRun(db, admin, thread.id, request)).rejects.toMatchObject({ code: "ai_unavailable", message: "AI runs through Foxden Admin. Connect Culpeo to Admin to turn it on." });
    } finally { delete process.env.ANTHROPIC_API_KEY; }
    // The inbox stays in draft and reads as unavailable; Draft cannot be chosen again until AI is back, Off can.
    expect(await getAiPolicy(db, admin, inboxId)).toMatchObject({ mode: "draft", providerConfigured: false, aiSource: "off", aiBlocked: "ai_unavailable" });
    await expect(setAiPolicy(db, admin, { inboxId, mode: "draft", expectedRevision: 1 })).rejects.toMatchObject({ code: "ai_unavailable", message: "Drafts and Auto stay off until AI is available. AI runs through Foxden Admin. Connect Culpeo to Admin to turn it on." });
    expect(await db.execute(sql`select * from ai_daily_budgets`)).toHaveLength(0);
    await sendStaffMessage(db, admin, thread.id, { ...request, kind: "outgoing", body: "Manual still works" });
    expect(await setAiPolicy(db, admin, { inboxId, mode: "off", expectedRevision: 1 })).toMatchObject({ mode: "off", revision: 2, aiBlocked: "ai_unavailable" });
  });
  it("refuses Draft and Auto while Foxden Admin has no model for Culpeo, and an inbox already in draft reads as unavailable", async () => {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    await setAiPolicy(db, admin, { inboxId, mode: "draft", expectedRevision: 0 });
    await recordEvaluation(db, { provider: "admin", cases: 12, passed: 12, providerCalls: 8, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: null });
    // Connected to Admin, which answers its status: Culpeo's reply tier routes to a model it holds no key for.
    forgetAiBlock();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => String(input) === "https://admin.fixture.test/api/llm/status"
      ? new Response(JSON.stringify({ v: 1, limit: { allowed: true }, limits: {}, transcription: [], tiers: [{ tier: "fast", model: "claude-haiku-4-5", configured: false }] }))
      : new Response("", { status: 500 }));
    try {
      expect(await getAiPolicy(db, admin, inboxId)).toMatchObject({ mode: "draft", revision: 1, providerConfigured: true, aiBlocked: "admin_no_model", adminUsageUrl: "https://admin.fixture.test/usage" });
      const refusal = { code: "ai_unavailable", message: "Drafts and Auto stay off until AI is available. Foxden Admin has no model it can use for Culpeo yet. An Admin owner can choose one and add its vendor key in Admin → AI." };
      await expect(setAiPolicy(db, admin, { inboxId, mode: "draft", expectedRevision: 1 })).rejects.toMatchObject(refusal);
      await expect(setAiPolicy(db, admin, { inboxId, mode: "auto", expectedRevision: 1, acknowledged: true })).rejects.toMatchObject(refusal);
      expect((await getAiPolicy(db, admin, inboxId)).revision).toBe(1);
      expect(await setAiPolicy(db, admin, { inboxId, mode: "off", expectedRevision: 1 })).toMatchObject({ mode: "off", revision: 2 });
    } finally {
      vi.unstubAllGlobals();
      forgetAiBlock();
    }
  });
  it("durably deduplicates identical requests before stale checks and rejects conflicting retries", async () => {
    const f = await fixture();
    const requestId = randomUUID();
    const [one, two] = await Promise.all([f.request("reply", requestId), f.request("reply", requestId)]);
    expect(one.id).toBe(two.id);
    await expect(f.request("summary", requestId)).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(requestAiRun(db, f.member, f.thread.id, { kind: "reply", requestId, expectedVersion: f.thread.version + 1 })).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(f.request()).rejects.toMatchObject({ code: "ai_run_pending" });
    await setAiPolicy(db, f.admin, { inboxId, mode: "off", expectedRevision: 1 });
    const fresh = createDatabase(TEST_DATABASE_URL);
    try { expect((await requestAiRun(fresh.db, f.member, f.thread.id, { kind: "reply", requestId, expectedVersion: f.thread.version })).id).toBe(one.id); } finally { await fresh.close(); }
    expect(await db.execute(sql`select 1 from ai_daily_budgets`)).toHaveLength(0);
  });
  it("claims once across concurrent workers and filters notes and internal sources", async () => {
    const f = await fixture();
    await importKnowledge(db, f.admin, { inboxId, title: "Internal", audience: "internal", filename: "secret.txt", mediaType: "text/plain", bytes: Buffer.from("Opening hours TOP SECRET") });
    const noted = await sendStaffMessage(db, f.member, f.thread.id, { kind: "note", body: "PRIVATE NOTE", expectedVersion: f.thread.version, requestId: randomUUID() });
    const run = await requestAiRun(db, f.member, f.thread.id, { kind: "reply", requestId: randomUUID(), expectedVersion: noted.version });
    const entered = deferred(); const release = deferred();
    const llm = client(async (request) => { entered.resolve(); await release.promise; expect(request.user + request.system).not.toMatch(/PRIVATE|TOP SECRET|member@example/); const e = JSON.parse(request.user).evidence[0]; return JSON.stringify({ decision: "draft", body: "Weekdays.", evidence: [{ chunkId: e.chunkId, quote: "Opening hours" }], reason: null }); });
    const processing = processNextAiRun(db, llm);
    const competing = processNextAiRun(db, llm);
    await entered.promise;
    expect(await Promise.race([processing, competing])).toBe(false);
    expect((await getAiRun(db, f.member, run.id)).state).toBe("running");
    release.resolve(); await Promise.all([processing, competing]);
    expect(llm.completeDetailed).toHaveBeenCalledTimes(1);
    // Metered in Admin on the staff member who asked, by their Culpeo id alone.
    expect(vi.mocked(llm.completeDetailed).mock.calls[0][0].externalUserId).toBe(f.member.id);
    expect((await getAiRun(db, f.member, run.id))).toMatchObject({ state: "ready", usable: true, requesterId: f.member.id, requesterName: f.member.name });
    expect((await getAiRun(db, f.admin, run.id))).toMatchObject({ usable: false, body: null });
    expect(await db.execute(sql`select input_tokens, output_tokens from ai_usage where run_id = ${run.id}`)).toMatchObject([{ input_tokens: 20, output_tokens: 10 }]);
    expect((await getVisitorConversation(db, f.visitor.token)).messages).toHaveLength(1);
  });
  it.each(["inbound", "takeover", "withdrawal", "off", "deactivated", "revoked"])("discards a blocked result after %s", async (change) => {
    const f = await fixture(); const run = await f.request();
    const entered = deferred(); const release = deferred();
    const llm = client(async (request) => { entered.resolve(); await release.promise; return JSON.stringify({ decision: "draft", body: "Weekdays.", evidence: [{ chunkId: JSON.parse(request.user).evidence[0].chunkId, quote: "Opening hours" }], reason: null }); });
    const processing = processNextAiRun(db, llm); await entered.promise;
    if (change === "inbound") await sendVisitorMessage(db, f.visitor.token, { body: "My question changed", requestId: randomUUID() });
    if (change === "takeover") await updateConversation(db, f.admin, f.thread.id, { expectedVersion: f.thread.version, assigneeId: f.admin.id });
    if (change === "withdrawal") await withdrawKnowledge(db, f.admin, { versionId: f.source!.versions[0].id, expectedRevision: f.source!.revision });
    if (change === "off") await setAiPolicy(db, f.admin, { inboxId, mode: "off", expectedRevision: 1 });
    if (change === "deactivated") await deactivateTestUser(db, f.member.id);
    if (change === "revoked") await db.delete(inboxGrants).where(sql`${inboxGrants.userId} = ${f.member.id}`);
    release.resolve(); await processing;
    expect(await getAiRun(db, f.admin, run.id)).toMatchObject({ state: "stale", usable: false, body: null });
    expect((await getVisitorConversation(db, f.visitor.token)).messages.some((m) => m.kind === "outgoing")).toBe(false);
    if (["deactivated", "revoked"].includes(change)) await expect(getAiRun(db, f.member, run.id)).rejects.toMatchObject({ status: 404 });
  });
  it("does not call the model without evidence; malformed output is visibly unusable", async () => {
    const f = await fixture({ evidence: false }); const run = await f.request(); const llm = client();
    await processNextAiRun(db, llm);
    expect(llm.completeDetailed).not.toHaveBeenCalled();
    expect(await getAiRun(db, f.member, run.id)).toMatchObject({ state: "needs_review", reason: "missing_evidence", body: null });
    const summary = await f.request("summary");
    await processNextAiRun(db, client(async () => '{"body":"bad","messageIds":[],"extra":true}'));
    expect(await getAiRun(db, f.member, summary.id)).toMatchObject({ state: "needs_review", reason: "invalid_output", body: null });
  });
  it("summarizes notes internally and never accepts a summary or reply-as-note for sending", async () => {
    const f = await fixture();
    const thread = await sendStaffMessage(db, f.member, f.thread.id, { kind: "note", body: "Private context", expectedVersion: f.thread.version, requestId: randomUUID() });
    const run = await requestAiRun(db, f.member, thread.id, { kind: "summary", expectedVersion: thread.version, requestId: randomUUID() });
    const llm = client(); await processNextAiRun(db, llm);
    const view = await getAiRun(db, f.member, run.id);
    expect(view).toMatchObject({ state: "ready", usable: true, body: "Internal summary", citations: [] });
    expect(view.messageIds).toHaveLength(2);
    expect(vi.mocked(llm.completeDetailed).mock.calls[0][0].user).toContain("Private context");
    await expect(sendStaffMessage(db, f.member, thread.id, { body: view.body!, kind: "outgoing", expectedVersion: thread.version, requestId: randomUUID(), aiRunId: run.id })).rejects.toMatchObject({ code: "ai_run_unusable" });
    const reply = await requestAiRun(db, f.member, thread.id, { kind: "reply", expectedVersion: thread.version, requestId: randomUUID() });
    await processNextAiRun(db, client());
    await expect(sendStaffMessage(db, f.member, thread.id, { body: "Note", kind: "note", expectedVersion: thread.version, requestId: randomUUID(), aiRunId: reply.id })).rejects.toMatchObject({ code: "ai_run_unusable" });
  });
  it("records failed attempts without leaking provider text and leaves manual messaging operational", async () => {
    const f = await fixture(); const run = await f.request();
    await processNextAiRun(db, client(async () => { throw new Error("SECRET PROMPT/API KEY"); }));
    expect(await getAiRun(db, f.member, run.id)).toMatchObject({ state: "failed", reason: "provider_failed", body: null });
    expect(JSON.stringify(await db.execute(sql`select * from ai_usage`))).not.toContain("SECRET");
    expect(await db.execute(sql`select input_tokens, output_tokens from ai_usage`)).toMatchObject([{ input_tokens: null, output_tokens: null }]);
    await sendStaffMessage(db, f.member, f.thread.id, { body: "Manual response", kind: "outgoing", requestId: randomUUID(), expectedVersion: f.thread.version });
    expect(await db.execute(sql`select 1 from ai_daily_budgets`)).toHaveLength(0);
  });
  it("ends a draft Foxden Admin refused with Admin's reason, said in words and linked to Admin → AI", async () => {
    vi.stubEnv("CODEFOX_AUTH_ORIGIN", "https://admin.fixture.test");
    vi.stubEnv("CODEFOX_AUTH_FEED_SECRET", "f".repeat(40));
    try {
      const f = await fixture(); const run = await f.request();
      const refused = client(async () => { throw new Error("admin_429:daily_call_limit_exceeded"); });
      await processNextAiRun(db, { ...refused, provider: "admin" });
      expect(await getAiRun(db, f.member, run.id)).toMatchObject({ state: "failed", reason: "admin_limit_reached", body: null });
      expect(refused.completeDetailed).toHaveBeenCalledTimes(1);
      expect(reasons.admin_limit_reached).toMatch(/^Culpeo has reached its AI limit in Foxden Admin/);
      expect(ADMIN_USAGE_REASONS.has("admin_limit_reached")).toBe(true);
      expect(await getAiPolicy(db, f.member, inboxId)).toMatchObject({ aiSource: "admin", adminUsageUrl: "https://admin.fixture.test/usage" });
      expect(await db.execute(sql`select provider from ai_usage`)).toEqual([{ provider: "admin" }]);
    } finally { vi.unstubAllEnvs(); }
  });
  it("survives queued restart and never reissues an interrupted running job", async () => {
    const f = await fixture(); const run = await f.request();
    const fresh = createDatabase(TEST_DATABASE_URL); const llm = client();
    try { await processNextAiRun(fresh.db, llm); } finally { await fresh.close(); }
    expect((await getAiRun(db, f.member, run.id)).state).toBe("ready");
    const interrupted = await f.request(); await interruptTestAiRun(db, interrupted.id);
    expect(await processNextAiRun(db, llm)).toBe(true);
    expect(await processNextAiRun(db, llm)).toBe(false);
    expect(llm.completeDetailed).toHaveBeenCalledTimes(1);
    expect(await getAiRun(db, f.member, interrupted.id)).toMatchObject({ state: "failed", reason: "interrupted" });
    expect((await f.request()).id).not.toBe(interrupted.id);
    expect(await db.execute(sql`select 1 from ai_daily_budgets`)).toHaveLength(0);
  });
  it("does not overwrite a dismissed or interrupted job with a late result", async () => {
    const f = await fixture(); const run = await f.request();
    const entered = deferred(); const release = deferred();
    const llm = client(async () => { entered.resolve(); await release.promise; return "{}"; });
    const processing = processNextAiRun(db, llm); await entered.promise;
    await dismissAiRun(db, f.member, run.id); release.resolve(); await processing;
    expect(await getAiRun(db, f.member, run.id)).toMatchObject({ state: "dismissed", usable: false });
    expect(await db.execute(sql`select input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, latency_ms, outcome from ai_usage where run_id = ${run.id}`)).toMatchObject([
      { input_tokens: 20, output_tokens: 10, cache_read_tokens: null, cache_write_tokens: null, latency_ms: expect.any(Number), outcome: "dismissed" },
    ]);
    expect(llm.completeDetailed).toHaveBeenCalledTimes(1);
    const next = await f.request(); const entered2 = deferred(); const release2 = deferred();
    const llm2 = client(async () => { entered2.resolve(); await release2.promise; return "{}"; });
    const recovery = client();
    const processing2 = processNextAiRun(db, llm2); await entered2.promise;
    await interruptTestAiRun(db, next.id); await processNextAiRun(db, recovery); release2.resolve(); await processing2;
    expect(await getAiRun(db, f.member, next.id)).toMatchObject({ state: "failed", reason: "interrupted" });
    expect(await db.execute(sql`select input_tokens, output_tokens, latency_ms, outcome from ai_usage where run_id = ${next.id}`)).toMatchObject([
      { input_tokens: 20, output_tokens: 10, latency_ms: expect.any(Number), outcome: "interrupted" },
    ]);
    expect(await processNextAiRun(db, llm)).toBe(false);
    expect(llm.completeDetailed).toHaveBeenCalledTimes(1);
    expect(llm2.completeDetailed).toHaveBeenCalledTimes(1);
    expect(recovery.completeDetailed).not.toHaveBeenCalled();
    expect(await db.execute(sql`select 1 from ai_daily_budgets`)).toHaveLength(0);
  });
  it("sends a reviewed body atomically, preserves provenance and retries after policy and source changes", async () => {
    const f = await fixture(); const run = await f.request(); await processNextAiRun(db, client());
    const input = { body: "Human edited answer", kind: "outgoing" as const, expectedVersion: f.thread.version, requestId: randomUUID(), aiRunId: run.id };
    const failing = afterTransactionStatement(db, async (statement) => { if (statement.includes("update ai_runs set state = 'sent'")) throw new Error("abort actual transaction"); });
    await expect(sendStaffMessage(failing, f.member, f.thread.id, input)).rejects.toThrow("abort actual transaction");
    expect((await getAiRun(db, f.member, run.id)).state).toBe("ready");
    expect((await getVisitorConversation(db, f.visitor.token)).messages).toHaveLength(1);
    await sendStaffMessage(db, f.member, f.thread.id, input);
    await withdrawKnowledge(db, f.admin, { versionId: f.source!.versions[0].id, expectedRevision: f.source!.revision });
    await setAiPolicy(db, f.admin, { inboxId, mode: "off", expectedRevision: 1 });
    await sendStaffMessage(db, f.member, f.thread.id, input);
    expect(await getAiRun(db, f.member, run.id)).toMatchObject({ state: "sent", usable: false });
    const visitor = await getVisitorConversation(db, f.visitor.token);
    expect(visitor.messages.map((m) => m.body)).toEqual(["Opening hours?", "Human edited answer"]);
    expect(JSON.stringify(visitor)).not.toContain(run.id);
    const audit = await db.execute(sql`select details from audit_events where action = 'message_sent'`);
    expect(audit[0].details).toMatchObject({ aiRunId: run.id, references: [{ versionId: f.source!.versions[0].id }] });
    for (const aiRunId of [undefined, randomUUID()]) await expect(sendStaffMessage(db, f.member, f.thread.id, { ...input, aiRunId })).rejects.toMatchObject({ code: "idempotency_conflict" });
  });
  it("rejects changed manual-to-AI provenance on a duplicate request", async () => {
    const f = await fixture();
    const input = { body: "Manual", kind: "outgoing" as const, expectedVersion: f.thread.version, requestId: randomUUID() };
    await sendStaffMessage(db, f.member, f.thread.id, input);
    await expect(sendStaffMessage(db, f.member, f.thread.id, { ...input, aiRunId: randomUUID() })).rejects.toMatchObject({ code: "idempotency_conflict" });
  });
  it("recomputes expiry without writes and rejects a send whose source expires while waiting for its inbox lock", async () => {
    const f = await fixture({ expires: 900 }); const run = await f.request(); await processNextAiRun(db, client());
    expect((await getAiRun(db, f.member, run.id)).usable).toBe(true);
    const locked = deferred(); const release = deferred();
    const holder = db.transaction(async (tx) => { await tx.execute(sql`select id from inboxes where id = ${inboxId} for update`); locked.resolve(); await release.promise; });
    await locked.promise;
    const sending = sendStaffMessage(db, f.member, f.thread.id, { body: "Expired", kind: "outgoing", expectedVersion: f.thread.version, requestId: randomUUID(), aiRunId: run.id });
    const rejection = expect(sending).rejects.toMatchObject({ code: "ai_run_unusable" });
    await new Promise((r) => setTimeout(r, 1100)); release.resolve(); await holder; await rejection;
    expect(await getAiRun(db, f.member, run.id)).toMatchObject({ state: "ready", usable: false, body: null, reason: "knowledge_expired" });
    expect((await listAiRuns(db, f.member, f.thread.id)).items[0].usable).toBe(false);
    expect(await db.execute(sql`select state, body from ai_runs where id = ${run.id}`)).toMatchObject([{ state: "ready", body: "Our opening hours are weekdays." }]);
  });
  it("keeps no AI budget of its own: staff requests reserve nothing, whatever an old instance row says", async () => {
    // How much AI the instance may use is Codefox Admin's per-app limit.
    const f = await fixture();
    await reserveTestAiBudget(db, "instance", 10_000);
    const secondInbox = randomUUID(); await db.insert(inboxes).values({ id: secondInbox, name: "Other", slug: "other" });
    await setAiPolicy(db, f.admin, { inboxId: secondInbox, mode: "draft", expectedRevision: 0 });
    const visitor = await startVisitorSession(db, { inboxSlug: "other", name: "Other" });
    const sent = await sendVisitorMessage(db, visitor.token, { body: "Hello", requestId: randomUUID() });
    const thread = await getConversation(db, f.admin, sent.id!);
    const results = await Promise.allSettled([f.request("reply"), f.request("summary"), requestAiRun(db, f.admin, thread.id, { kind: "summary", requestId: randomUUID(), expectedVersion: thread.version })]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    expect(await db.execute(sql`select scope, reserved from ai_daily_budgets`)).toEqual([{ scope: "instance", reserved: 10_000 }]);
  });
  it("limits five new requests per actor per minute and keeps only twenty runs in lists", async () => {
    const f = await fixture(); const first = await f.request(); await dismissAiRun(db, f.member, first.id);
    for (let n = 1; n < 5; n++) { const run = await f.request(); await dismissAiRun(db, f.member, run.id); }
    await expect(f.request()).rejects.toMatchObject({ code: "rate_limited" });
    for (let n = 5; n < 22; n++) { await resetTestAiRateWindow(db); const run = await f.request(); await dismissAiRun(db, f.member, run.id); }
    expect((await listAiRuns(db, f.member, f.thread.id)).items).toHaveLength(20);
    expect((await getAiRun(db, f.member, first.id)).state).toBe("dismissed");
  });
  it.each([0, 20])("records unreported usage counters as unknown with input count %s", async (inputTokens) => {
    const f = await fixture(); const run = await f.request(); const llm = client();
    const complete = llm.completeDetailed;
    llm.completeDetailed = async (request) => ({ ...await complete(request), usage: { inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } });
    await processNextAiRun(db, llm);
    expect((await getAiRun(db, f.member, run.id)).state).toBe("ready");
    expect(await db.execute(sql`select input_tokens, output_tokens, cache_read_tokens, cache_write_tokens from ai_usage`)).toMatchObject([{ input_tokens: inputTokens || null, output_tokens: null, cache_read_tokens: null, cache_write_tokens: null }]);
  });
  it("rechecks queued access and ownership before exposing context to the model", async () => {
    const f = await fixture(); const run = await f.request();
    await deactivateTestUser(db, f.member.id);
    const llm = client(); await processNextAiRun(db, llm);
    expect(llm.completeDetailed).not.toHaveBeenCalled();
    expect(await getAiRun(db, f.admin, run.id)).toMatchObject({ state: "stale", reason: "access_changed", requesterId: f.member.id });
  });
  it("rechecks expiration after the finalization transaction waits for the publication lock", async () => {
    const f = await fixture({ expires: 1000 }); const run = await f.request();
    const entered = deferred(); const modelRelease = deferred();
    const llm = client(async (request) => { entered.resolve(); await modelRelease.promise; return JSON.stringify({ decision: "draft", body: "Weekdays.", evidence: [{ chunkId: JSON.parse(request.user).evidence[0].chunkId, quote: "Opening hours" }], reason: null }); });
    const processing = processNextAiRun(db, llm); await entered.promise;
    const locked = deferred(); const lockRelease = deferred();
    const holder = db.transaction(async (tx) => { await tx.execute(sql`select id from inboxes where id = ${inboxId} for update`); locked.resolve(); await lockRelease.promise; });
    await locked.promise; modelRelease.resolve();
    await new Promise((resolve) => setTimeout(resolve, 1200)); lockRelease.resolve(); await holder; await processing;
    expect(await getAiRun(db, f.member, run.id)).toMatchObject({ state: "stale", usable: false, reason: "knowledge_expired" });
  });
  it("refuses auto without a passing live evaluation for the configured provider, then accepts with acknowledgement", async () => {
    const f = await fixture();
    const base = { inboxId, expectedRevision: 1 };
    await expect(setAiPolicy(db, f.admin, { ...base, mode: "auto", acknowledged: true })).rejects.toMatchObject({ code: "ai_evaluation_required",
      message: autoNeedsEvaluationWords(30) });
    // A row recorded for a retired standalone provider gates nothing: only Admin's gateway serves replies now.
    await db.execute(sql`insert into ai_evaluations (id, mode, provider, cases, passed, provider_calls, corpus_version) values (${randomUUID()}, 'live', 'anthropic', 12, 12, 8, ${ASSISTANCE_CORPUS_VERSION})`);
    await expect(setAiPolicy(db, f.admin, { ...base, mode: "auto", acknowledged: true })).rejects.toMatchObject({ code: "ai_evaluation_required" });
    const evaluation = await recordEvaluation(db, { provider: "admin", cases: 12, passed: 12, providerCalls: 8, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: null });
    await expect(setAiPolicy(db, f.admin, { ...base, mode: "auto" })).rejects.toMatchObject({ code: "ai_acknowledgement_required" });
    const policy = await setAiPolicy(db, f.admin, { ...base, mode: "auto", acknowledged: true, agentName: "Desk", handoffMessage: "One moment, a person will reply.", autoDailyLimit: 5, autoConversationGuard: 3 });
    expect(policy).toMatchObject({ mode: "auto", agentName: "Desk", handoffMessage: "One moment, a person will reply.", autoDailyLimit: 5, autoConversationGuard: 3, autoStatus: "active", evaluationWindowDays: 30, evaluation: { id: evaluation.id, passed: 12 } });
    process.env.COMMUNICATIONS_AI_EVALUATION_WINDOW_DAYS = "1";
    await db.execute(sql`update ai_evaluations set ran_at = now() - interval '2 days'`);
    expect((await getAiPolicy(db, f.admin, inboxId)).autoStatus).toBe("suspended");
    delete process.env.COMMUNICATIONS_AI_EVALUATION_WINDOW_DAYS;
    await db.execute(sql`update ai_evaluations set ran_at = now()`);
    const audit = await db.execute(sql`select details from audit_events where action = 'ai_policy_auto_enabled'`);
    expect(audit).toHaveLength(1);
    expect((audit[0].details as { evaluationId: string }).evaluationId).toBe(evaluation.id);
    await db.execute(sql`update ai_evaluations set ran_at = now() - interval '31 days'`);
    expect((await getAiPolicy(db, f.admin, inboxId)).autoStatus).toBe("suspended");
    expect((await getAiPolicy(db, f.member, inboxId)).evaluation).toBeNull();
  });
  it("applies the operator rate from the environment, and the retired instance cap no longer", async () => {
    const f = await fixture();
    process.env.COMMUNICATIONS_AI_INSTANCE_DAILY_LIMIT = "1";
    try {
      expect(await f.request("reply")).toMatchObject({ state: "queued" });
      process.env.COMMUNICATIONS_AI_OPERATOR_REQUESTS_PER_MINUTE = "1";
      await expect(f.request("summary")).rejects.toMatchObject({ code: "rate_limited" }); // the second request this minute
    } finally {
      delete process.env.COMMUNICATIONS_AI_INSTANCE_DAILY_LIMIT;
      delete process.env.COMMUNICATIONS_AI_OPERATOR_REQUESTS_PER_MINUTE;
    }
  });

  it("lets staff draft and send on a people-held conversation in an auto inbox", async () => {
    const f = await fixture(); // the conversation predates auto, so people hold it
    await recordEvaluation(db, { provider: "admin", cases: 12, passed: 12, providerCalls: 8, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: null });
    await setAiPolicy(db, f.admin, { inboxId, mode: "auto", expectedRevision: 1, acknowledged: true });
    expect((await getConversation(db, f.member, f.thread.id)).handledBy).toBe("people");
    const run = await f.request();
    expect(run).toMatchObject({ origin: "staff", state: "queued" });
    expect(await processNextAiRun(db, client())).toBe(true);
    expect(await getAiRun(db, f.member, run.id)).toMatchObject({ state: "ready", usable: true, reason: null });
    const sent = await sendStaffMessage(db, f.member, f.thread.id, { body: "Our opening hours are weekdays.", kind: "outgoing", expectedVersion: f.thread.version, requestId: randomUUID(), aiRunId: run.id });
    expect(sent.handledBy).toBe("people");
    expect((await getAiRun(db, f.member, run.id)).state).toBe("sent");
    expect(await db.execute(sql`select author_user_id, agent_authored from messages where ai_run_id = ${run.id}`)).toEqual([{ author_user_id: f.member.id, agent_authored: false }]);
    expect(await db.execute(sql`select 1 from ai_runs where origin = 'agent'`)).toHaveLength(0);
  });
});
