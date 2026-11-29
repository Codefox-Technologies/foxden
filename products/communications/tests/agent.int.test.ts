import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompletionRequest, LlmClient } from "@codefox/shared/ai";
import { ASSISTANCE_CORPUS_VERSION, recordEvaluation } from "@/lib/ai/evaluations";
import { getAiPolicy, requestAiRun, setAiPolicy } from "@/lib/ai/service";
import { processNextAiRun } from "@/lib/ai/worker";
import { provisionUser } from "@/lib/auth/service";
import { createDatabase, type Database } from "@/lib/db/client";
import { returnToAgent } from "@/lib/ai/agent";
import { DEFAULT_STILL_WAITING_LINE } from "@/lib/ai/policy";
import { getConversation, sendStaffMessage, updateConversation } from "@/lib/domain/staff";
import { getVisitorConversation, sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { importKnowledge, publishKnowledge } from "@/lib/knowledge/service";
import { interruptTestAiRun, prepareTestDatabase, resetTestDatabase, reserveTestAiBudget, TEST_DATABASE_URL, TEST_OWNER_DATABASE_URL } from "./helpers/database";
import { afterTransactionStatement } from "./helpers/transactions";

const inboxId = "00000000-0000-4000-8000-000000000001";
const HANDOFF = "Thanks. I am passing this to the team; someone will reply here.";
function deferred() { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; }
function client(handler?: (request: CompletionRequest) => Promise<string>): LlmClient {
  return { configured: true, provider: "admin", complete: vi.fn(async () => { throw new Error("Use detailed completion"); }),
    completeDetailed: vi.fn(async (request) => {
      const data = JSON.parse(request.user);
      const text = handler ? await handler(request) : JSON.stringify({ decision: "draft", body: "Our opening hours are weekdays.", evidence: [{ chunkId: data.evidence[0].chunkId, quote: "Opening hours" }], reason: null });
      return { text, provider: "admin", model: "fixture", latencyMs: 1, usage: { inputTokens: 20, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }, evaluated: true };
    }) };
}
const drafting = client();
const reviewing = client(async () => JSON.stringify({ decision: "needs_review", body: "Nothing supports this.", evidence: [], reason: "missing_evidence" }));
const failing: LlmClient = { ...drafting, completeDetailed: async () => { throw new Error("anthropic_529"); } };

describe("agent trigger", () => {
  let db: Database; let close: () => Promise<void>;
  beforeAll(async () => {
    process.env.APP_SECRET = "a-communications-test-secret-long-enough"; process.env.DATABASE_URL = TEST_DATABASE_URL; process.env.BASE_URL = "https://communications.example.test";
    await prepareTestDatabase(); ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });
  beforeEach(async () => {
    await resetTestDatabase();
    Object.assign(process.env, { CODEFOX_AUTH_ORIGIN: "https://admin.fixture.test", CODEFOX_AUTH_FEED_SECRET: "f".repeat(40) });
  });
  afterEach(() => { vi.unstubAllEnvs(); });
  afterAll(async () => close?.());
  async function autoInbox(autoDailyLimit = 50, extras: { socialReply?: boolean; socialLine?: string; clarifyOnce?: boolean; answerAfterHandoff?: boolean; stillWaitingLine?: string; closerLine?: string; conversational?: boolean } = {},
    evaluation: { model?: string } = {}) {
    const admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    const source = await importKnowledge(db, admin, { inboxId, title: "Hours", audience: "external", filename: "hours.txt", mediaType: "text/plain", bytes: Buffer.from("Opening hours are weekdays.") });
    await publishKnowledge(db, admin, { versionId: source.versions[0].id, expectedRevision: source.revision, effectiveFrom: new Date(Date.now() - 1000).toISOString(), supersedesVersionId: null, effectiveUntil: null });
    await recordEvaluation(db, { provider: "admin", model: evaluation.model, cases: 12, passed: 12, providerCalls: 8, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: null });
    await setAiPolicy(db, admin, { inboxId, mode: "auto", expectedRevision: 0, acknowledged: true, autoDailyLimit, ...extras });
    return admin;
  }
  async function visitorSays(body: string) {
    const visitor = await startVisitorSession(db, { inboxSlug: "general", name: "Visitor" });
    await sendVisitorMessage(db, visitor.token, { body, requestId: randomUUID() });
    return visitor;
  }

  it("enqueues one agent run for a new conversation in an auto inbox and none in draft", async () => {
    const admin = await autoInbox();
    const visitor = await visitorSays("When does the desk open?");
    const runs = await db.execute(sql`select origin, actor_user_id, state, kind from ai_runs`);
    expect(runs).toEqual([{ origin: "agent", actor_user_id: null, state: "queued", kind: "reply" }]);
    const conversation = (await db.execute(sql`select id, handled_by from conversations`))[0];
    expect(conversation.handled_by).toBe("agent");
    await sendVisitorMessage(db, visitor.token, { body: "And on Saturdays?", requestId: randomUUID() });
    expect(await db.execute(sql`select 1 from ai_runs`)).toHaveLength(1); // one active run per conversation
    await setAiPolicy(db, admin, { inboxId, mode: "draft", expectedRevision: 1 });
    await visitorSays("Hello from a draft inbox");
    expect(await db.execute(sql`select 1 from ai_runs`)).toHaveLength(1);
  });

  it("does not enqueue when auto is suspended, and new conversations start people-held", async () => {
    await autoInbox();
    await db.execute(sql`update ai_evaluations set ran_at = now() - interval '40 days'`);
    await visitorSays("Anyone there?");
    expect(await db.execute(sql`select 1 from ai_runs`)).toHaveLength(0);
    expect((await db.execute(sql`select handled_by from conversations`))[0].handled_by).toBe("people");
  });

  it("hands an agent-held conversation to people when a visitor writes after the evaluation lapsed", async () => {
    await autoInbox();
    const visitor = await visitorSays("What are the opening hours?");
    expect(await processNextAiRun(db, drafting)).toBe(true); // agent-held, answered
    await db.execute(sql`update ai_evaluations set ran_at = now() - interval '40 days'`);
    await sendVisitorMessage(db, visitor.token, { body: "And on Saturdays?", requestId: randomUUID() });
    expect(await db.execute(sql`select 1 from ai_runs where state = 'queued'`)).toHaveLength(0);
    expect((await db.execute(sql`select handled_by, status from conversations`))[0]).toMatchObject({ handled_by: "people", status: "waiting" });
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant", body: HANDOFF });
    expect((await db.execute(sql`select details from audit_events where action = 'agent_handoff'`))[0].details).toMatchObject({ reason: "auto_suspended" });
  });

  it("hands off with the policy message when the auto budget is exhausted", async () => {
    const admin = await autoInbox(1);
    await reserveTestAiBudget(db, `auto:${inboxId}`, 1);
    const visitor = await visitorSays("Budget test");
    expect(await db.execute(sql`select 1 from ai_runs`)).toHaveLength(0);
    const conversation = (await db.execute(sql`select id, handled_by, status from conversations`))[0];
    expect(conversation).toMatchObject({ handled_by: "people", status: "waiting" });
    const seen = await getVisitorConversation(db, visitor.token);
    expect(seen.messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant", body: HANDOFF });
    const audit = await db.execute(sql`select details from audit_events where action = 'agent_handoff'`);
    expect(audit[0].details).toMatchObject({ reason: "budget" });
    // A budget handoff has no run: staff read the reason from the detail's handoffs, newest first; the visitor never sees it.
    const staffView = await getConversation(db, admin, String(conversation.id));
    expect(staffView.handoffs).toEqual([{ reason: "budget", createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) }]);
    expect(seen).not.toHaveProperty("handoffs");
    expect(JSON.stringify(seen)).not.toContain("budget");
  });

  it("reserves agent replies against the inbox's auto daily limit only, not an instance AI cap", async () => {
    // Spend is Codefox Admin's per-app limit; what stays here is the inbox's own rule on unreviewed replies.
    await autoInbox();
    await reserveTestAiBudget(db, "instance", 10_000);
    process.env.COMMUNICATIONS_AI_INSTANCE_DAILY_LIMIT = "1";
    try {
      await visitorSays("Over the old instance cap");
      expect(await db.execute(sql`select 1 from ai_runs where state = 'queued'`)).toHaveLength(1);
      expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(0);
      expect(await db.execute(sql`select scope, reserved from ai_daily_budgets order by scope`)).toEqual([{ scope: `auto:${inboxId}`, reserved: 1 }, { scope: "instance", reserved: 10_000 }]);
    } finally {
      delete process.env.COMMUNICATIONS_AI_INSTANCE_DAILY_LIMIT;
    }
  });

  it("hands every visitor over an exhausted auto daily limit to people, without a run", async () => {
    await autoInbox(1);
    await reserveTestAiBudget(db, `auto:${inboxId}`, 1);
    await visitorSays("First over budget");
    await visitorSays("Second over budget");
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(2);
    expect(await db.execute(sql`select 1 from ai_runs`)).toHaveLength(0);
    expect(await db.execute(sql`select scope, reserved from ai_daily_budgets`)).toEqual([{ scope: `auto:${inboxId}`, reserved: 1 }]);
  });

  it("sends a valid agent reply as an agent-authored outgoing message and records it", async () => {
    const admin = await autoInbox();
    const visitor = await visitorSays("What are the opening hours?");
    expect(await processNextAiRun(db, drafting)).toBe(true);
    // Nobody asked and nobody holds the conversation: the reply is nobody's AI usage in Admin.
    expect(vi.mocked(drafting.completeDetailed).mock.lastCall?.[0]).not.toHaveProperty("externalUserId");
    const seen = await getVisitorConversation(db, visitor.token);
    expect(seen.messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant", body: "Our opening hours are weekdays." });
    const run = (await db.execute(sql`select id, state, origin from ai_runs`))[0];
    expect(run).toMatchObject({ state: "sent", origin: "agent" });
    const conversation = (await db.execute(sql`select handled_by, status, waiting_since from conversations`))[0];
    expect(conversation).toMatchObject({ handled_by: "agent", status: "open", waiting_since: null });
    const audit = await db.execute(sql`select details from audit_events where action = 'agent_replied'`);
    expect(audit).toHaveLength(1);
    expect((audit[0].details as { references: unknown[] }).references).toHaveLength(1);
    const message = (await db.execute(sql`select ai_run_id, agent_authored, author_user_id from messages where kind = 'outgoing'`))[0];
    expect(message).toEqual({ ai_run_id: run.id, agent_authored: true, author_user_id: null });
    const staffView = await getConversation(db, admin, String((await db.execute(sql`select id from conversations`))[0].id));
    expect(staffView.messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant" });
  });

  it("hands off once with the reason when the model withholds, fails, or the conversation moved", async () => {
    await autoInbox();
    const visitor = await visitorSays("Something with no evidence");
    await processNextAiRun(db, reviewing); // needs_review / missing_evidence
    const seen = await getVisitorConversation(db, visitor.token);
    expect(seen.messages.at(-1)!.body).toBe(HANDOFF);
    expect((await db.execute(sql`select details from audit_events where action = 'agent_handoff'`))[0].details).toMatchObject({ reason: "missing_evidence" });
    expect((await db.execute(sql`select handled_by from conversations`))[0].handled_by).toBe("people");
    // A second visitor message while people hold it does not enqueue and does not hand off again.
    await sendVisitorMessage(db, visitor.token, { body: "Still there?", requestId: randomUUID() });
    expect(await db.execute(sql`select 1 from ai_runs`)).toHaveLength(1);
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(1);
  });

  it("hands off with auto_suspended when the evaluation lapses after the run was queued", async () => {
    await autoInbox();
    const visitor = await visitorSays("What are the opening hours?");
    await db.execute(sql`update ai_evaluations set ran_at = now() - interval '40 days'`);
    const worker = client();
    expect(await processNextAiRun(db, worker)).toBe(true);
    expect(worker.completeDetailed).not.toHaveBeenCalled();
    expect((await db.execute(sql`select state, reason from ai_runs`))[0]).toMatchObject({ state: "stale", reason: "auto_suspended" });
    expect((await db.execute(sql`select handled_by from conversations`))[0].handled_by).toBe("people");
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe(HANDOFF);
    expect((await db.execute(sql`select details from audit_events where action = 'agent_handoff'`))[0].details).toMatchObject({ reason: "auto_suspended" });
  });

  it("hands off with provider_failed when the model call throws and with interrupted on recovery", async () => {
    await autoInbox();
    const first = await visitorSays("What are the opening hours?");
    expect(await processNextAiRun(db, failing)).toBe(true);
    expect((await db.execute(sql`select state, reason from ai_runs`))[0]).toMatchObject({ state: "failed", reason: "provider_failed" });
    expect((await getVisitorConversation(db, first.token)).messages.at(-1)!.body).toBe(HANDOFF);
    const second = await visitorSays("What are the opening hours?");
    await interruptTestAiRun(db, String((await db.execute(sql`select id from ai_runs where state = 'queued'`))[0].id));
    const recovery = client();
    expect(await processNextAiRun(db, recovery)).toBe(true);
    expect(recovery.completeDetailed).not.toHaveBeenCalled();
    expect((await getVisitorConversation(db, second.token)).messages.at(-1)!.body).toBe(HANDOFF);
    const reasons = await db.execute(sql`select details ->> 'reason' as reason from audit_events where action = 'agent_handoff' order by created_at, id`);
    expect(reasons.map((r) => r.reason)).toEqual(["provider_failed", "interrupted"]);
    expect((await db.execute(sql`select count(*)::int as n from conversations where handled_by = 'people'`))[0].n).toBe(2);
  });

  it("refuses a staff reply draft while the agent holds the conversation and still allows a summary", async () => {
    const admin = await autoInbox();
    await visitorSays("What are the opening hours?");
    expect(await processNextAiRun(db, drafting)).toBe(true); // the agent answered and still holds it
    const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
    const thread = await getConversation(db, admin, conversationId);
    expect(thread.handledBy).toBe("agent");
    await expect(requestAiRun(db, admin, conversationId, { kind: "reply", requestId: randomUUID(), expectedVersion: thread.version })).rejects.toMatchObject({ code: "conversation_agent_held", status: 409 });
    expect(await db.execute(sql`select 1 from ai_runs where origin = 'staff'`)).toHaveLength(0);
    const summary = await requestAiRun(db, admin, conversationId, { kind: "summary", requestId: randomUUID(), expectedVersion: thread.version });
    expect(summary).toMatchObject({ kind: "summary", origin: "staff", state: "queued" });
    expect((await getConversation(db, admin, conversationId)).handledBy).toBe("agent"); // a summary is not a takeover
  });

  it("does not send when a person took over while the model was answering", async () => {
    const admin = await autoInbox();
    const visitor = await visitorSays("What are the opening hours?");
    const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
    const slow = client(async (request) => {
      const current = await getConversation(db, admin, conversationId);
      await sendStaffMessage(db, admin, conversationId, { body: "I will answer this one.", kind: "outgoing", expectedVersion: current.version, requestId: randomUUID() });
      const data = JSON.parse(request.user);
      return JSON.stringify({ decision: "draft", body: "Our opening hours are weekdays.", evidence: [{ chunkId: data.evidence[0].chunkId, quote: "Opening hours" }], reason: null });
    });
    await processNextAiRun(db, slow);
    const seen = await getVisitorConversation(db, visitor.token);
    expect(seen.messages.at(-1)!.body).toBe("I will answer this one.");
    expect((await db.execute(sql`select state, reason from ai_runs`))[0]).toMatchObject({ state: "stale", reason: "taken_over" }); // retired by the takeover itself
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(0); // people already hold it: no handoff message
  });

  it("locks the inbox before the conversation so a visitor send and a staff request cannot deadlock", async () => {
    const admin = await autoInbox();
    const visitor = await visitorSays("What are the opening hours?");
    expect(await processNextAiRun(db, drafting)).toBe(true); // answered; the agent still holds the conversation
    const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
    const thread = await getConversation(db, admin, conversationId);
    const staff = createDatabase(TEST_DATABASE_URL);
    const reached = deferred();
    const gate = deferred();
    // Hold the visitor transaction right after it locks the conversation so the staff request is provably queued behind it.
    const paused = afterTransactionStatement(db, async (statement) => {
      if (/from conversations where id = \$\d+ for update/.test(statement)) { reached.resolve(); await gate.promise; }
    });
    try {
      const visitorSend = sendVisitorMessage(paused, visitor.token, { body: "And on Saturdays?", requestId: randomUUID() });
      visitorSend.catch(() => {});
      await reached.promise;
      // The visitor's message commits first and bumps the version once; the staff request then reads the bumped version.
      const staffRequest = requestAiRun(staff.db, admin, conversationId, { kind: "summary", requestId: randomUUID(), expectedVersion: thread.version + 1 });
      staffRequest.catch(() => {});
      for (let waited = 0; ; waited += 1) {
        const blocked = await db.execute(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
        if (Number(blocked[0].n) > 0) break;
        if (waited > 200) throw new Error("staff request never waited on the visitor's locks");
        await new Promise((r) => setTimeout(r, 25));
      }
      gate.resolve();
      const [, run] = await Promise.all([visitorSend, staffRequest]); // a deadlock aborts one side with 40P01
      expect(run).toMatchObject({ kind: "summary", state: "queued", origin: "staff" });
    } finally {
      await staff.close();
    }
    expect(await db.execute(sql`select 1 from ai_runs where origin = 'agent' and state = 'queued'`)).toHaveLength(1);
  });

  it("retires the agent's in-flight run on takeover so it cannot undo a later return to the agent", async () => {
    const admin = await autoInbox();
    const visitor = await visitorSays("What are the opening hours?");
    const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
    const slow = client(async (request) => {
      // While the model answers: a person replies (people-held), then hands the conversation back (agent-held again).
      let current = await getConversation(db, admin, conversationId);
      current = await sendStaffMessage(db, admin, conversationId, { body: "I will answer this one.", kind: "outgoing", expectedVersion: current.version, requestId: randomUUID() });
      current = await returnToAgent(db, admin, conversationId, current.version);
      expect(current.handledBy).toBe("agent");
      const data = JSON.parse(request.user);
      return JSON.stringify({ decision: "draft", body: "Our opening hours are weekdays.", evidence: [{ chunkId: data.evidence[0].chunkId, quote: "Opening hours" }], reason: null });
    });
    expect(await processNextAiRun(db, slow)).toBe(true);
    expect((await db.execute(sql`select state, reason from ai_runs`))[0]).toMatchObject({ state: "stale", reason: "taken_over" });
    expect((await db.execute(sql`select outcome from ai_usage`))[0].outcome).toBe("taken_over");
    expect((await db.execute(sql`select handled_by from conversations`))[0].handled_by).toBe("agent"); // the return stands
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(0);
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe("I will answer this one.");
  });

  it("retires a pending staff reply draft on return to the agent so it cannot swallow the next visitor trigger", async () => {
    const admin = await autoInbox();
    const visitor = await visitorSays("What are the opening hours?");
    expect(await processNextAiRun(db, drafting)).toBe(true);
    const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
    // People take it, then queue a reply draft of their own before handing back.
    let current = await getConversation(db, admin, conversationId);
    current = await sendStaffMessage(db, admin, conversationId, { body: "Let me check.", kind: "outgoing", expectedVersion: current.version, requestId: randomUUID() });
    const draft = await requestAiRun(db, admin, conversationId, { kind: "reply", requestId: randomUUID(), expectedVersion: current.version });
    expect(draft).toMatchObject({ origin: "staff", kind: "reply", state: "queued" });
    current = await returnToAgent(db, admin, conversationId, current.version);
    expect(current.handledBy).toBe("agent");
    await sendVisitorMessage(db, visitor.token, { body: "So what are the opening hours?", requestId: randomUUID() });
    expect(await db.execute(sql`select 1 from ai_runs where origin = 'agent' and state = 'queued'`)).toHaveLength(1);
    expect((await db.execute(sql`select state, reason from ai_runs where id = ${draft.id}`))[0]).toEqual({ state: "stale", reason: "returned_to_agent" });
    const worker = client();
    expect(await processNextAiRun(db, worker)).toBe(true);
    expect(worker.completeDetailed).toHaveBeenCalledTimes(1);
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant", body: "Our opening hours are weekdays." });
    expect((await db.execute(sql`select state, reason from ai_runs where id = ${draft.id}`))[0]).toEqual({ state: "stale", reason: "returned_to_agent" }); // never dispatched
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(0);
    expect((await db.execute(sql`select handled_by from conversations`))[0].handled_by).toBe("agent");
  });

  // The suspension handoff happens without the worker: a run the agent had
  // queued (or was answering) must be retired with it, or it later finalises
  // against a conversation people handed back and hands it off again.
  for (const state of ["queued", "running"] as const) {
    it(`retires a ${state} agent run on the suspension handoff so it cannot undo a later return to the agent`, async () => {
      const admin = await autoInbox();
      const visitor = await visitorSays("What are the opening hours?");
      const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
      const runId = String((await db.execute(sql`select id from ai_runs`))[0].id);
      if (state === "running") {
        await db.execute(sql`update ai_runs set state = 'running', started_at = clock_timestamp() where id = ${runId}`);
        await db.execute(sql`insert into ai_usage (run_id, provider, outcome) values (${runId}, 'admin', 'running')`);
      }
      await db.execute(sql`update ai_evaluations set ran_at = now() - interval '40 days'`);
      await sendVisitorMessage(db, visitor.token, { body: "Anyone there?", requestId: randomUUID() });
      expect((await db.execute(sql`select handled_by from conversations`))[0].handled_by).toBe("people");
      expect((await db.execute(sql`select state, reason from ai_runs where id = ${runId}`))[0]).toEqual({ state: "stale", reason: "handed_off" });
      if (state === "running") expect((await db.execute(sql`select outcome from ai_usage where run_id = ${runId}`))[0].outcome).toBe("handed_off");
      await recordEvaluation(db, { provider: "admin", cases: 12, passed: 12, providerCalls: 8, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: null });
      const current = await getConversation(db, admin, conversationId);
      expect((await returnToAgent(db, admin, conversationId, current.version)).handledBy).toBe("agent");
      await sendVisitorMessage(db, visitor.token, { body: "So what are the opening hours?", requestId: randomUUID() });
      expect(await db.execute(sql`select 1 from ai_runs where origin = 'agent' and state = 'queued' and id <> ${runId}`)).toHaveLength(1);
      // Past the interruption window: were the old run still running, recovery would pick it up and hand off.
      if (state === "running") await db.execute(sql`update ai_runs set started_at = clock_timestamp() - interval '91 seconds' where id = ${runId}`);
      const worker = client();
      expect(await processNextAiRun(db, worker)).toBe(true);
      expect(await processNextAiRun(db, worker)).toBe(false);
      expect(worker.completeDetailed).toHaveBeenCalledTimes(1);
      expect(await db.execute(sql`select 1 from messages where agent_authored and ai_run_id is not null`)).toHaveLength(1);
      expect(await db.execute(sql`select 1 from messages where body = ${HANDOFF}`)).toHaveLength(1);
      expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(1);
      expect((await db.execute(sql`select state, reason from ai_runs where id = ${runId}`))[0]).toEqual({ state: "stale", reason: "handed_off" });
      expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant", body: "Our opening hours are weekdays." });
      expect((await db.execute(sql`select handled_by from conversations`))[0].handled_by).toBe("agent");
    });
  }

  it("hands off after the inbox's per-conversation daily guard, counting the UTC day whatever the session time zone", async () => {
    const admin = await autoInbox();
    await setAiPolicy(db, admin, { inboxId, mode: "auto", expectedRevision: 1, acknowledged: true, autoConversationGuard: 2 });
    const visitor = await visitorSays("Opening hours?");
    await db.execute(sql`update conversations set handled_by = 'agent'`);
    const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
    // Two earlier agent replies just after UTC midnight today, each carrying its own sent run; handoff notices carry none and do not count.
    for (let i = 0; i < 2; i += 1) {
      const runId = randomUUID();
      await db.execute(sql`insert into ai_runs (id, inbox_id, conversation_id, actor_user_id, origin, request_id, kind, state, conversation_version, policy_revision, knowledge_revision) values (${runId}, ${inboxId}, ${conversationId}, null, 'agent', ${randomUUID()}::uuid, 'reply', 'sent', 1, 2, 1)`);
      await db.execute(sql`insert into messages (id, conversation_id, kind, body, author_name, author_user_id, request_id, ai_run_id, agent_authored, created_at)
        values (${randomUUID()}, ${conversationId}, 'outgoing', 'earlier agent reply', 'Assistant', null, ${randomUUID()}::uuid, ${runId}, true, (date_trunc('day', clock_timestamp() at time zone 'UTC') at time zone 'UTC') + interval '1 minute')`);
    }
    // One connection, so the worker's guard query runs under the session time zone set here.
    const worker = createDatabase(TEST_DATABASE_URL, 1);
    try {
      await worker.db.execute(sql`set time zone 'America/New_York'`);
      await processNextAiRun(worker.db, drafting);
      await worker.db.execute(sql`set time zone 'UTC'`);
    } finally {
      await worker.close();
    }
    expect((await db.execute(sql`select details from audit_events where action = 'agent_handoff'`))[0].details).toMatchObject({ reason: "guard" });
    expect((await db.execute(sql`select state, reason from ai_runs where state <> 'sent'`))[0]).toMatchObject({ state: "needs_review", reason: "guard" }); // the rejection is on the run
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe(HANDOFF);
  });

  it("answers a greeting with the policy's social line when social_reply is on, verbatim with {agent} replaced", async () => {
    await autoInbox(50, { socialReply: true });
    const socializing = client(async () => JSON.stringify({ decision: "social", body: "", evidence: [], reason: null }));
    const visitor = await visitorSays("Hi there!");
    expect(await processNextAiRun(db, socializing)).toBe(true);
    const seen = await getVisitorConversation(db, visitor.token);
    expect(seen.messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant", body: "Hi, I'm Assistant. Ask me a question and I'll answer from the approved sources." });
    expect((await db.execute(sql`select state, reason from ai_runs`))[0]).toMatchObject({ state: "sent", reason: null });
    expect((await db.execute(sql`select outcome from ai_usage`))[0].outcome).toBe("social");
    expect((await db.execute(sql`select handled_by, status from conversations`))[0]).toMatchObject({ handled_by: "agent", status: "open" });
    expect((await db.execute(sql`select details from audit_events where action = 'agent_replied'`))[0].details).toMatchObject({ outcome: "social" });
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(0);
  });

  it("hands off a social decision when social_reply is off, exactly as any unanswerable message", async () => {
    await autoInbox();
    const socializing = client(async () => JSON.stringify({ decision: "social", body: "", evidence: [], reason: null }));
    const visitor = await visitorSays("What are the opening hours?"); // evidence exists, so the model is called
    expect(await processNextAiRun(db, socializing)).toBe(true);
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe(HANDOFF);
    expect((await db.execute(sql`select state, reason from ai_runs`))[0]).toMatchObject({ state: "needs_review", reason: "missing_evidence" });
    expect((await db.execute(sql`select details from audit_events where action = 'agent_handoff'`))[0].details).toMatchObject({ reason: "missing_evidence" });
  });

  it("asks one clarifying question when clarify_once is on, then hands off the next time", async () => {
    await autoInbox(50, { clarifyOnce: true });
    const requests: string[] = [];
    const clarifying = client(async (request) => { requests.push(request.user); return JSON.stringify({ decision: "clarify", body: "Which desk do you mean?", evidence: [], reason: null }); });
    const visitor = await visitorSays("When does it open?");
    expect(await processNextAiRun(db, clarifying)).toBe(true);
    const seen = await getVisitorConversation(db, visitor.token);
    expect(seen.messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant", body: "Which desk do you mean?" });
    expect(JSON.parse(requests[0]!).clarifyAllowed).toBe(true);
    expect((await db.execute(sql`select state from ai_runs`))[0].state).toBe("sent");
    expect((await db.execute(sql`select outcome from ai_usage`))[0].outcome).toBe("clarify");
    const conversation = (await db.execute(sql`select handled_by, status, agent_clarify_used_at from conversations`))[0];
    expect(conversation).toMatchObject({ handled_by: "agent", status: "open" });
    expect(conversation.agent_clarify_used_at).not.toBeNull();
    // The conversation's one clarification is used: the model is told, and a
    // second clarify degrades to the same handoff as before the policy existed.
    await sendVisitorMessage(db, visitor.token, { body: "When does it open?", requestId: randomUUID() });
    expect(await processNextAiRun(db, clarifying)).toBe(true);
    expect(JSON.parse(requests[1]!).clarifyAllowed).toBe(false);
    expect((await db.execute(sql`select state, reason from ai_runs order by created_at desc, id desc limit 1`))[0]).toMatchObject({ state: "needs_review", reason: "missing_evidence" });
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe(HANDOFF);
    expect((await db.execute(sql`select handled_by from conversations`))[0].handled_by).toBe("people");
    expect(await db.execute(sql`select 1 from messages where body = 'Which desk do you mean?'`)).toHaveLength(1);
  });

  it("talks in its own words when conversational is on, and a cited answer resets the run of conversational replies", async () => {
    await autoInbox(50, { conversational: true });
    const requests: string[] = [];
    const words = "Happy to help with undergraduate study! Are you asking how to register, or which programmes are on offer?";
    const talking = client(async (request) => {
      requests.push(request.user);
      const data = JSON.parse(request.user);
      if (!data.evidence.length) return JSON.stringify({ decision: "converse", body: words, evidence: [], reason: null });
      return JSON.stringify({ decision: "draft", body: "Our opening hours are weekdays.", evidence: [{ chunkId: data.evidence[0].chunkId, quote: "Opening hours" }], reason: null });
    });
    const visitor = await visitorSays("undergraduate program yes");
    expect(await processNextAiRun(db, talking)).toBe(true);
    // Nothing was retrieved, and the model was asked anyway.
    expect(JSON.parse(requests[0]!)).toMatchObject({ evidence: [], converseAllowed: true });
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant", body: words });
    expect((await db.execute(sql`select state from ai_runs`))[0].state).toBe("sent");
    expect((await db.execute(sql`select outcome from ai_usage`))[0].outcome).toBe("converse");
    expect((await db.execute(sql`select details from audit_events where action = 'agent_replied'`))[0].details).toMatchObject({ outcome: "converse" });
    expect((await db.execute(sql`select handled_by, status, agent_converse_streak from conversations`))[0]).toMatchObject({ handled_by: "agent", status: "open", agent_converse_streak: 1 });
    await sendVisitorMessage(db, visitor.token, { body: "What are the opening hours?", requestId: randomUUID() });
    expect(await processNextAiRun(db, talking)).toBe(true);
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe("Our opening hours are weekdays.");
    expect((await db.execute(sql`select agent_converse_streak from conversations`))[0].agent_converse_streak).toBe(0);
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(0);
  });

  it("hands off after three conversational replies in a row, and a return to the agent starts the count again", async () => {
    const admin = await autoInbox(50, { conversational: true });
    const requests: string[] = [];
    const talking = client(async (request) => { requests.push(request.user); return JSON.stringify({ decision: "converse", body: "Could you tell me a little more?", evidence: [], reason: null }); });
    const visitor = await visitorSays("hmm");
    expect(await processNextAiRun(db, talking)).toBe(true);
    for (const body of ["well", "so"]) {
      await sendVisitorMessage(db, visitor.token, { body, requestId: randomUUID() });
      expect(await processNextAiRun(db, talking)).toBe(true);
    }
    expect(requests.map((request) => JSON.parse(request).converseAllowed)).toEqual([true, true, true]);
    expect((await db.execute(sql`select agent_converse_streak from conversations`))[0].agent_converse_streak).toBe(3);
    // A fourth unclear message with nothing retrieved: no more talking, and no model call.
    await sendVisitorMessage(db, visitor.token, { body: "ok", requestId: randomUUID() });
    expect(await processNextAiRun(db, talking)).toBe(true);
    expect(requests).toHaveLength(3);
    expect((await db.execute(sql`select state, reason from ai_runs order by created_at desc, id desc limit 1`))[0]).toMatchObject({ state: "needs_review", reason: "missing_evidence" });
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe(HANDOFF);
    const conversation = (await db.execute(sql`select id, version, handled_by from conversations`))[0];
    expect(conversation.handled_by).toBe("people");
    await returnToAgent(db, admin, String(conversation.id), Number(conversation.version));
    expect((await db.execute(sql`select handled_by, agent_converse_streak from conversations`))[0]).toMatchObject({ handled_by: "agent", agent_converse_streak: 0 });
  });

  it("hands off with person_requested when the visitor asks for a person, even with conversational on", async () => {
    await autoInbox(50, { conversational: true });
    const asking = client(async () => JSON.stringify({ decision: "needs_review", body: null, evidence: [], reason: "person_requested" }));
    const visitor = await visitorSays("Can I talk to a real person please?");
    expect(await processNextAiRun(db, asking)).toBe(true);
    expect((await db.execute(sql`select state, reason from ai_runs`))[0]).toMatchObject({ state: "needs_review", reason: "person_requested" });
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe(HANDOFF);
    expect((await db.execute(sql`select details from audit_events where action = 'agent_handoff'`))[0].details).toMatchObject({ reason: "person_requested" });
  });

  it("does not chat after its own handoff: an unclear message gets the still-waiting line without a model call", async () => {
    await autoInbox(50, { conversational: true, answerAfterHandoff: true });
    const requests: string[] = [];
    const asking = client(async (request) => {
      requests.push(request.user);
      return JSON.stringify({ decision: "needs_review", body: null, evidence: [], reason: "person_requested" });
    });
    const visitor = await visitorSays("Can I talk to a real person please?");
    expect(await processNextAiRun(db, asking)).toBe(true);
    expect((await db.execute(sql`select handled_by, status from conversations`))[0]).toMatchObject({ handled_by: "people", status: "waiting" });
    await sendVisitorMessage(db, visitor.token, { body: "hmm", requestId: randomUUID() });
    expect(await processNextAiRun(db, asking)).toBe(true);
    expect(requests).toHaveLength(1);
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe("Someone from the team will reply here. Meanwhile I can answer questions from the approved sources.");
    expect((await db.execute(sql`select agent_converse_streak from conversations`))[0].agent_converse_streak).toBe(0);
  });

  it("keeps answering after its own handoff while no staff member has replied, and says still-waiting once", async () => {
    const STILL_WAITING = "Someone from the team will reply here. Meanwhile I can answer questions from the approved sources.";
    await autoInbox(50, { answerAfterHandoff: true });
    const visitor = await visitorSays("Something with no evidence");
    await processNextAiRun(db, reviewing); // needs_review → handoff, conversation waits
    expect((await db.execute(sql`select handled_by, status from conversations`))[0]).toMatchObject({ handled_by: "people", status: "waiting" });
    // An answerable question while waiting: the agent answers from evidence and the conversation stays waiting.
    await sendVisitorMessage(db, visitor.token, { body: "What are the opening hours?", requestId: randomUUID() });
    expect(await db.execute(sql`select 1 from ai_runs where state = 'queued'`)).toHaveLength(1);
    expect(await processNextAiRun(db, drafting)).toBe(true);
    const answered = await getVisitorConversation(db, visitor.token);
    expect(answered.messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant", body: "Our opening hours are weekdays." });
    const waiting = (await db.execute(sql`select handled_by, status, waiting_since from conversations`))[0];
    expect(waiting).toMatchObject({ handled_by: "people", status: "waiting" });
    expect(waiting.waiting_since).not.toBeNull();
    expect((await db.execute(sql`select details from audit_events where action = 'agent_replied'`))[0].details).toMatchObject({ afterHandoff: true });
    // An unanswerable message while waiting: one still-waiting line, never a second handoff.
    await sendVisitorMessage(db, visitor.token, { body: "Something else with no evidence", requestId: randomUUID() });
    await processNextAiRun(db, reviewing);
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe(STILL_WAITING);
    expect((await db.execute(sql`select still_waiting_sent_at from conversations`))[0].still_waiting_sent_at).not.toBeNull();
    await sendVisitorMessage(db, visitor.token, { body: "Yet another unanswerable", requestId: randomUUID() });
    await processNextAiRun(db, reviewing);
    expect(await db.execute(sql`select 1 from messages where body = ${STILL_WAITING}`)).toHaveLength(1);
    expect(await db.execute(sql`select 1 from messages where body = ${HANDOFF}`)).toHaveLength(1);
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(1);
    expect((await db.execute(sql`select handled_by, status from conversations`))[0]).toMatchObject({ handled_by: "people", status: "waiting" });
  });

  it("stays silent after the handoff once a staff member has replied", async () => {
    const admin = await autoInbox(50, { answerAfterHandoff: true });
    const visitor = await visitorSays("Something with no evidence");
    await processNextAiRun(db, reviewing); // handoff
    const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
    const current = await getConversation(db, admin, conversationId);
    await sendStaffMessage(db, admin, conversationId, { body: "I am on it.", kind: "outgoing", expectedVersion: current.version, requestId: randomUUID() });
    await sendVisitorMessage(db, visitor.token, { body: "What are the opening hours?", requestId: randomUUID() });
    expect(await db.execute(sql`select 1 from ai_runs where state in ('queued', 'running')`)).toHaveLength(0);
    expect(await processNextAiRun(db, drafting)).toBe(false);
    expect((await getVisitorConversation(db, visitor.token)).messages.filter((m) => m.kind === "outgoing").at(-1)!.body).toBe("I am on it.");
  });

  it("does not queue after-handoff runs when the flag is off", async () => {
    await autoInbox();
    const visitor = await visitorSays("Something with no evidence");
    await processNextAiRun(db, reviewing); // handoff
    await sendVisitorMessage(db, visitor.token, { body: "What are the opening hours?", requestId: randomUUID() });
    expect(await db.execute(sql`select 1 from ai_runs where state in ('queued', 'running')`)).toHaveLength(0);
    expect((await db.execute(sql`select status from conversations`))[0].status).toBe("waiting");
  });

  it("retires a queued after-handoff run on return to the agent, so it cannot fire a second handoff", async () => {
    const admin = await autoInbox(50, { answerAfterHandoff: true });
    const visitor = await visitorSays("Something with no evidence");
    await processNextAiRun(db, reviewing); // handoff, conversation waits
    await sendVisitorMessage(db, visitor.token, { body: "What are the opening hours?", requestId: randomUUID() });
    expect(await db.execute(sql`select 1 from ai_runs where state = 'queued'`)).toHaveLength(1);
    const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
    const current = await getConversation(db, admin, conversationId);
    await returnToAgent(db, admin, conversationId, current.version);
    expect((await db.execute(sql`select state, reason from ai_runs order by created_at desc, id desc limit 1`))[0]).toMatchObject({ state: "stale", reason: "returned_to_agent" });
    expect(await processNextAiRun(db, drafting)).toBe(false); // nothing left to claim
    expect((await db.execute(sql`select handled_by from conversations`))[0].handled_by).toBe("agent");
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(1);
    expect(await db.execute(sql`select 1 from messages where body = ${HANDOFF}`)).toHaveLength(1);
  });

  it("audits an after-handoff message skipped for budget exhaustion, without a run or a handoff", async () => {
    await autoInbox(1, { answerAfterHandoff: true });
    const visitor = await visitorSays("Something with no evidence");
    await processNextAiRun(db, reviewing); // handoff
    await reserveTestAiBudget(db, `auto:${inboxId}`, 1);
    await sendVisitorMessage(db, visitor.token, { body: "What are the opening hours?", requestId: randomUUID() });
    expect(await db.execute(sql`select 1 from ai_runs where state in ('queued', 'running')`)).toHaveLength(0);
    expect((await db.execute(sql`select details from audit_events where action = 'agent_after_handoff_skipped'`))[0].details).toMatchObject({ reason: "budget" });
    expect((await db.execute(sql`select handled_by, status from conversations`))[0]).toMatchObject({ handled_by: "people", status: "waiting" });
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(1);
  });

  it("drops the closer line rather than overflow the message body limit", async () => {
    await autoInbox(50, { closerLine: "Stay curious." });
    const long = client(async (request) => {
      const data = JSON.parse(request.user);
      return JSON.stringify({ decision: "draft", body: "a".repeat(9990), evidence: [{ chunkId: data.evidence[0].chunkId, quote: "Opening hours" }], reason: null });
    });
    const visitor = await visitorSays("What are the opening hours?");
    expect(await processNextAiRun(db, long)).toBe(true);
    const body = (await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body;
    expect(body).toBe("a".repeat(9990)); // 9990 + 1 + 13 would exceed 10000
    expect(body).not.toContain("Stay curious.");
  });

  it("resets the still-waiting marker on return to the agent, so a later handoff can send the line once more", async () => {
    const STILL_WAITING = "Someone from the team will reply here. Meanwhile I can answer questions from the approved sources.";
    const admin = await autoInbox(50, { answerAfterHandoff: true });
    const visitor = await visitorSays("Something with no evidence");
    await processNextAiRun(db, reviewing); // handoff
    await sendVisitorMessage(db, visitor.token, { body: "Something else with no evidence", requestId: randomUUID() });
    await processNextAiRun(db, reviewing); // still-waiting sent
    expect((await db.execute(sql`select still_waiting_sent_at from conversations`))[0].still_waiting_sent_at).not.toBeNull();
    const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
    const current = await getConversation(db, admin, conversationId);
    await returnToAgent(db, admin, conversationId, current.version);
    expect((await db.execute(sql`select still_waiting_sent_at from conversations`))[0].still_waiting_sent_at).toBeNull();
    await sendVisitorMessage(db, visitor.token, { body: "Another unanswerable", requestId: randomUUID() });
    await processNextAiRun(db, reviewing); // agent-held: a legitimate second handoff
    await sendVisitorMessage(db, visitor.token, { body: "One more unanswerable", requestId: randomUUID() });
    await processNextAiRun(db, reviewing); // waiting again: the line may be sent once more
    expect(await db.execute(sql`select 1 from messages where body = ${HANDOFF}`)).toHaveLength(2);
    expect(await db.execute(sql`select 1 from messages where body = ${STILL_WAITING}`)).toHaveLength(2);
    expect((await db.execute(sql`select handled_by, status from conversations`))[0]).toMatchObject({ handled_by: "people", status: "waiting" });
  });

  it("hands off a social send past the per-conversation guard like any other send", async () => {
    const admin = await autoInbox(50, { socialReply: true });
    await setAiPolicy(db, admin, { inboxId, mode: "auto", expectedRevision: 1, acknowledged: true, autoConversationGuard: 2 });
    const visitor = await visitorSays("Hi there!");
    await db.execute(sql`update conversations set handled_by = 'agent'`);
    const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
    // Two earlier agent replies just after UTC midnight today, each carrying its own sent run.
    for (let i = 0; i < 2; i += 1) {
      const runId = randomUUID();
      await db.execute(sql`insert into ai_runs (id, inbox_id, conversation_id, actor_user_id, origin, request_id, kind, state, conversation_version, policy_revision, knowledge_revision) values (${runId}, ${inboxId}, ${conversationId}, null, 'agent', ${randomUUID()}::uuid, 'reply', 'sent', 1, 2, 1)`);
      await db.execute(sql`insert into messages (id, conversation_id, kind, body, author_name, author_user_id, request_id, ai_run_id, agent_authored, created_at)
        values (${randomUUID()}, ${conversationId}, 'outgoing', 'earlier agent reply', 'Assistant', null, ${randomUUID()}::uuid, ${runId}, true, (date_trunc('day', clock_timestamp() at time zone 'UTC') at time zone 'UTC') + interval '1 minute')`);
    }
    const socializing = client(async () => JSON.stringify({ decision: "social", body: "", evidence: [], reason: null }));
    expect(await processNextAiRun(db, socializing)).toBe(true);
    expect((await db.execute(sql`select state, reason from ai_runs where state <> 'sent'`))[0]).toMatchObject({ state: "needs_review", reason: "guard" });
    expect((await db.execute(sql`select details from audit_events where action = 'agent_handoff'`))[0].details).toMatchObject({ reason: "guard" });
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe(HANDOFF);
  });

  it("supersedes a queued run when a second visitor message lands before the worker claims, and answers the latest", async () => {
    await autoInbox();
    const requests: string[] = [];
    const capturing = client(async (request) => {
      requests.push(request.user);
      const data = JSON.parse(request.user);
      return JSON.stringify({ decision: "draft", body: "Our opening hours are weekdays.", evidence: [{ chunkId: data.evidence[0].chunkId, quote: "Opening hours" }], reason: null });
    });
    const visitor = await visitorSays("Hey how are you?");
    await sendVisitorMessage(db, visitor.token, { body: "What are the opening hours?", requestId: randomUUID() });
    expect(await db.execute(sql`select 1 from ai_runs`)).toHaveLength(1); // one active run per conversation
    expect(await processNextAiRun(db, capturing)).toBe(true);
    expect(capturing.completeDetailed).not.toHaveBeenCalled(); // superseded before any model call
    const runs = await db.execute(sql`select state, reason from ai_runs order by created_at, id`);
    expect(runs).toEqual([{ state: "stale", reason: "superseded" }, { state: "queued", reason: null }]);
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_superseded'`)).toHaveLength(1);
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(0);
    expect((await getVisitorConversation(db, visitor.token)).messages.filter((m) => m.kind === "outgoing")).toHaveLength(0);
    expect((await db.execute(sql`select handled_by, status from conversations`))[0]).toMatchObject({ handled_by: "agent", status: "open" });
    // The requeued run reads the latest state: the model's context ends on the second message.
    expect(await processNextAiRun(db, capturing)).toBe(true);
    const prompt = JSON.parse(requests[0]!) as { conversation: Array<{ kind: string; body: string }> };
    expect(prompt.conversation.filter((m) => m.kind === "incoming").at(-1)!.body).toBe("What are the opening hours?");
    const seen = await getVisitorConversation(db, visitor.token);
    expect(seen.messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant", body: "Our opening hours are weekdays." });
    expect(await db.execute(sql`select 1 from messages where body = ${HANDOFF}`)).toHaveLength(0);
    expect((await db.execute(sql`select state from ai_runs order by created_at desc, id desc limit 1`))[0].state).toBe("sent");
    expect((await db.execute(sql`select handled_by from conversations`))[0].handled_by).toBe("agent");
  });

  it("supersedes a running run when a visitor message lands mid-answer, and requeues instead of handing off", async () => {
    await autoInbox();
    const visitor = await visitorSays("What are the opening hours?");
    const slow = client(async (request) => {
      await sendVisitorMessage(db, visitor.token, { body: "Tell me the opening hours again?", requestId: randomUUID() });
      const data = JSON.parse(request.user);
      return JSON.stringify({ decision: "draft", body: "Our opening hours are weekdays.", evidence: [{ chunkId: data.evidence[0].chunkId, quote: "Opening hours" }], reason: null });
    });
    expect(await processNextAiRun(db, slow)).toBe(true);
    const runs = await db.execute(sql`select state, reason from ai_runs order by created_at, id`);
    expect(runs).toEqual([{ state: "stale", reason: "superseded" }, { state: "queued", reason: null }]);
    expect((await db.execute(sql`select outcome from ai_usage`))[0].outcome).toBe("superseded");
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_superseded'`)).toHaveLength(1);
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(0);
    expect((await getVisitorConversation(db, visitor.token)).messages.filter((m) => m.kind === "outgoing")).toHaveLength(0);
    const requests: string[] = [];
    const capturing = client(async (request) => {
      requests.push(request.user);
      const data = JSON.parse(request.user);
      return JSON.stringify({ decision: "draft", body: "Our opening hours are weekdays.", evidence: [{ chunkId: data.evidence[0].chunkId, quote: "Opening hours" }], reason: null });
    });
    expect(await processNextAiRun(db, capturing)).toBe(true);
    const prompt = JSON.parse(requests[0]!) as { conversation: Array<{ kind: string; body: string }> };
    expect(prompt.conversation.filter((m) => m.kind === "incoming").at(-1)!.body).toBe("Tell me the opening hours again?");
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe("Our opening hours are weekdays.");
  });

  it("keeps today's takeover behaviour when a staff note moves the version during the run", async () => {
    const admin = await autoInbox();
    const visitor = await visitorSays("What are the opening hours?");
    const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
    const slow = client(async (request) => {
      const current = await getConversation(db, admin, conversationId);
      await sendStaffMessage(db, admin, conversationId, { body: "Checking with the desk.", kind: "note", expectedVersion: current.version, requestId: randomUUID() });
      const data = JSON.parse(request.user);
      return JSON.stringify({ decision: "draft", body: "Our opening hours are weekdays.", evidence: [{ chunkId: data.evidence[0].chunkId, quote: "Opening hours" }], reason: null });
    });
    await processNextAiRun(db, slow);
    expect((await db.execute(sql`select state, reason from ai_runs`))[0]).toMatchObject({ state: "stale", reason: "taken_over" }); // retired by the takeover itself
    expect(await db.execute(sql`select 1 from ai_runs where state in ('queued', 'running')`)).toHaveLength(0); // no requeue
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_superseded'`)).toHaveLength(0);
    expect((await db.execute(sql`select handled_by from conversations`))[0].handled_by).toBe("people");
    expect((await getVisitorConversation(db, visitor.token)).messages.filter((m) => m.kind === "outgoing")).toHaveLength(0); // a note reaches no one
  });

  it("supersedes and requeues an after-handoff run on a second visitor message, and the conversation stays waiting", async () => {
    await autoInbox(50, { answerAfterHandoff: true });
    const visitor = await visitorSays("Something with no evidence");
    await processNextAiRun(db, reviewing); // handoff, conversation waits
    expect((await db.execute(sql`select handled_by, status from conversations`))[0]).toMatchObject({ handled_by: "people", status: "waiting" });
    await sendVisitorMessage(db, visitor.token, { body: "Hey, anyone?", requestId: randomUUID() });
    await sendVisitorMessage(db, visitor.token, { body: "What are the opening hours?", requestId: randomUUID() });
    expect(await db.execute(sql`select 1 from ai_runs where state = 'queued'`)).toHaveLength(1);
    expect(await processNextAiRun(db, drafting)).toBe(true); // supersedes and requeues
    expect((await db.execute(sql`select state, reason from ai_runs order by created_at, id`)).slice(-2)).toEqual([{ state: "stale", reason: "superseded" }, { state: "queued", reason: null }]);
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_superseded'`)).toHaveLength(1);
    expect(await processNextAiRun(db, drafting)).toBe(true); // the requeued run answers
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant", body: "Our opening hours are weekdays." });
    expect((await db.execute(sql`select handled_by, status from conversations`))[0]).toMatchObject({ handled_by: "people", status: "waiting" });
    expect(await db.execute(sql`select 1 from messages where body = ${HANDOFF}`)).toHaveLength(1);
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(1);
  });

  it("keeps a supersede budget-neutral: the released reservation is what the requeue reserves", async () => {
    await autoInbox(1); // one unit is the whole daily budget: a double charge would hand off
    const visitor = await visitorSays("Hey how are you?");
    const budget = () => db.execute(sql`select scope, reserved::int as reserved from ai_daily_budgets order by scope`);
    expect(await budget()).toEqual([{ scope: `auto:${inboxId}`, reserved: 1 }]);
    await sendVisitorMessage(db, visitor.token, { body: "What are the opening hours?", requestId: randomUUID() });
    expect(await processNextAiRun(db, drafting)).toBe(true); // superseded and requeued
    expect(await budget()).toEqual([{ scope: `auto:${inboxId}`, reserved: 1 }]); // unchanged: one unit net for the burst
    const runs = await db.execute(sql`select state, reason from ai_runs order by created_at, id`);
    expect(runs).toEqual([{ state: "stale", reason: "superseded" }, { state: "queued", reason: null }]);
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(0);
    expect(await processNextAiRun(db, drafting)).toBe(true); // the requeued run answers
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe("Our opening hours are weekdays.");
  });

  it("does not supersede when an operator update — not a newer visitor message — moves the version on a waiting conversation", async () => {
    const STILL_WAITING = "Someone from the team will reply here. Meanwhile I can answer questions from the approved sources.";
    const admin = await autoInbox(50, { answerAfterHandoff: true });
    const visitor = await visitorSays("Something with no evidence");
    await processNextAiRun(db, reviewing); // handoff, conversation waits
    await sendVisitorMessage(db, visitor.token, { body: "What are the opening hours?", requestId: randomUUID() });
    expect(await db.execute(sql`select 1 from ai_runs where state = 'queued'`)).toHaveLength(1);
    const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
    const current = await getConversation(db, admin, conversationId);
    await updateConversation(db, admin, conversationId, { expectedVersion: current.version, assigneeId: admin.id }); // version bump, no message
    expect(await processNextAiRun(db, drafting)).toBe(true);
    const run = (await db.execute(sql`select state, reason from ai_runs order by created_at desc, id desc limit 1`))[0];
    expect(run).toEqual({ state: "stale", reason: "conversation_changed" }); // today's behaviour, not superseded
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_superseded'`)).toHaveLength(0);
    expect(await db.execute(sql`select 1 from ai_runs where state in ('queued', 'running')`)).toHaveLength(0); // no requeue
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe(STILL_WAITING); // the stale path's one line
    expect(await db.execute(sql`select 1 from messages where body = ${HANDOFF}`)).toHaveLength(1);
  });

  it("sends the still-waiting line once when the supersede requeue finds the after-handoff budget exhausted", async () => {
    const STILL_WAITING = "Someone from the team will reply here. Meanwhile I can answer questions from the approved sources.";
    await autoInbox(50, { answerAfterHandoff: true });
    const visitor = await visitorSays("Something with no evidence");
    await processNextAiRun(db, reviewing); // handoff, conversation waits
    await sendVisitorMessage(db, visitor.token, { body: "Hey, anyone?", requestId: randomUUID() });
    await sendVisitorMessage(db, visitor.token, { body: "What are the opening hours?", requestId: randomUUID() });
    expect(await db.execute(sql`select 1 from ai_runs where state = 'queued'`)).toHaveLength(1);
    // Other conversations' reservations leave no headroom even after the superseded run's unit goes back.
    await db.execute(sql`update ai_daily_budgets set reserved = 200 where scope = ${`auto:${inboxId}`}`);
    expect(await processNextAiRun(db, drafting)).toBe(true); // superseded; the requeue skips on budget
    expect((await db.execute(sql`select state, reason from ai_runs order by created_at desc, id desc limit 1`))[0]).toMatchObject({ state: "stale", reason: "superseded" });
    expect(await db.execute(sql`select 1 from ai_runs where state in ('queued', 'running')`)).toHaveLength(0);
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_superseded'`)).toHaveLength(1);
    expect((await db.execute(sql`select details from audit_events where action = 'agent_after_handoff_skipped'`))[0].details).toMatchObject({ reason: "budget" });
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe(STILL_WAITING); // as the old stale path did
    expect((await db.execute(sql`select still_waiting_sent_at from conversations`))[0].still_waiting_sent_at).not.toBeNull();
    expect(await db.execute(sql`select 1 from messages where body = ${HANDOFF}`)).toHaveLength(1);
    expect((await db.execute(sql`select handled_by, status from conversations`))[0]).toMatchObject({ handled_by: "people", status: "waiting" });
  });

  it("still ends the run terminal and audits the failure when the supersede requeue throws", async () => {
    await autoInbox();
    const visitor = await visitorSays("Hey how are you?");
    await sendVisitorMessage(db, visitor.token, { body: "What are the opening hours?", requestId: randomUUID() });
    // An execution-time failure of the requeue's run insert: the savepoint in
    // supersedeAgentRun must contain it, the way the budget savepoint contains
    // an exhausted reservation. The trigger is the owner's to add: the runtime login cannot.
    const owner = postgres(TEST_OWNER_DATABASE_URL, { max: 1, onnotice: () => {} });
    try {
      await owner`create or replace function reject_ai_run_insert() returns trigger language plpgsql as $$ begin raise exception 'forced_requeue_failure'; end $$`;
      await owner`create trigger forced_requeue_failure before insert on ai_runs for each row execute function reject_ai_run_insert()`;
      try {
        expect(await processNextAiRun(db, drafting)).toBe(true); // the worker does not reject
      } finally {
        await owner`drop trigger forced_requeue_failure on ai_runs`;
        await owner`drop function reject_ai_run_insert()`;
      }
    } finally {
      await owner.end();
    }
    expect((await db.execute(sql`select state, reason from ai_runs`))[0]).toMatchObject({ state: "stale", reason: "superseded" }); // terminal, not re-claimable
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_superseded'`)).toHaveLength(1);
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_supersede_requeue_failed'`)).toHaveLength(1);
    expect(await db.execute(sql`select 1 from ai_runs where state in ('queued', 'running')`)).toHaveLength(0);
    expect((await getVisitorConversation(db, visitor.token)).messages.filter((m) => m.kind === "outgoing")).toHaveLength(0);
    // The queue is not poisoned: the next conversation's run is processed normally.
    const second = await visitorSays("What are the opening hours?");
    expect(await processNextAiRun(db, drafting)).toBe(true);
    expect((await getVisitorConversation(db, second.token)).messages.at(-1)!.body).toBe("Our opening hours are weekdays.");
  });

  // Paired with Codefox Admin, the gateway serves every call, names the model it routed each one to, and says
  // whether an Admin owner marked that model evaluated for Culpeo's reply tier (Admin → AI).
  function viaGateway() {
    vi.stubEnv("CODEFOX_AUTH_ORIGIN", "https://admin.fixture.test");
    vi.stubEnv("CODEFOX_AUTH_FEED_SECRET", "f".repeat(40));
  }
  function routedTo(model: string, evaluated: boolean | undefined, handler?: (request: CompletionRequest) => Promise<string>): LlmClient {
    const base = client(handler);
    return { ...base, provider: "admin", completeDetailed: vi.fn(async (request: CompletionRequest) => {
      const { evaluated: _fixture, ...completion } = await base.completeDetailed(request);
      return { ...completion, provider: "admin", model, ...(evaluated === undefined ? {} : { evaluated }) };
    }) };
  }

  it("turns auto on through the manager gateway and sends a reply from a model Admin says is evaluated, whichever it is", async () => {
    viaGateway();
    const admin = await autoInbox(50, {}, { model: "claude-opus-5" });
    const policy = await getAiPolicy(db, admin, inboxId);
    expect(policy).toMatchObject({ mode: "auto", autoStatus: "active", aiSource: "admin", adminUsageUrl: "https://admin.fixture.test/usage", evaluation: { provider: "admin", model: "claude-opus-5", passed: 12 } });
    const visitor = await visitorSays("What are the opening hours?");
    // Admin re-routed to another model and marked it evaluated: Culpeo holds no model list of its own.
    expect(await processNextAiRun(db, routedTo("claude-sonnet-5", true))).toBe(true);
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant", body: "Our opening hours are weekdays." });
    expect((await db.execute(sql`select state from ai_runs`))[0].state).toBe("sent");
    expect(await db.execute(sql`select provider from ai_usage`)).toEqual([{ provider: "admin" }]);
    expect(await db.execute(sql`select 1 from audit_events where action = 'agent_handoff'`)).toHaveLength(0);
  });

  for (const [label, evaluated] of [["Admin says the model is not evaluated", false], ["an Admin too old to say", undefined]] as const) {
    it(`withholds the visitor reply and hands off with model_not_evaluated when ${label}`, async () => {
      viaGateway();
      const admin = await autoInbox(50, {}, { model: "claude-opus-5" });
      const visitor = await visitorSays("What are the opening hours?");
      // Even the model the evaluation on record passed with: Admin's answer decides, not Culpeo's record.
      const worker = routedTo("claude-opus-5", evaluated);
      expect(await processNextAiRun(db, worker)).toBe(true);
      expect(worker.completeDetailed).toHaveBeenCalledTimes(1);
      expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)).toMatchObject({ kind: "outgoing", authorName: "Assistant", body: HANDOFF });
      expect(await db.execute(sql`select 1 from messages where agent_authored and ai_run_id is not null`)).toHaveLength(0);
      expect((await db.execute(sql`select state, reason from ai_runs`))[0]).toEqual({ state: "needs_review", reason: "model_not_evaluated" });
      expect((await db.execute(sql`select handled_by, status from conversations`))[0]).toMatchObject({ handled_by: "people", status: "waiting" });
      expect((await db.execute(sql`select details from audit_events where action = 'agent_handoff'`))[0].details).toMatchObject({ reason: "model_not_evaluated" });
      expect(await db.execute(sql`select 1 from audit_events where action = 'agent_replied'`)).toHaveLength(0);
      const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
      expect((await getConversation(db, admin, conversationId)).handoffs).toEqual([{ reason: "model_not_evaluated", createdAt: expect.any(String) }]);
    });
  }

  it("withholds a social send from an unevaluated model too", async () => {
    viaGateway();
    await autoInbox(50, { socialReply: true }, { model: "claude-opus-5" });
    const visitor = await visitorSays("Hi there!");
    expect(await processNextAiRun(db, routedTo("claude-haiku-5", false, async () => JSON.stringify({ decision: "social", body: "", evidence: [], reason: null })))).toBe(true);
    expect((await getVisitorConversation(db, visitor.token)).messages.at(-1)!.body).toBe(HANDOFF);
    expect((await db.execute(sql`select details from audit_events where action = 'agent_handoff'`))[0].details).toMatchObject({ reason: "model_not_evaluated" });
  });

  it("withholds an after-handoff answer from an unevaluated model, and sends the still-waiting line once instead", async () => {
    viaGateway();
    await autoInbox(50, { answerAfterHandoff: true });
    const visitor = await visitorSays("Something with no evidence");
    await processNextAiRun(db, reviewing); // hands off: missing_evidence
    await sendVisitorMessage(db, visitor.token, { body: "What are the opening hours?", requestId: randomUUID() });
    expect(await processNextAiRun(db, routedTo("claude-haiku-5", false))).toBe(true);
    const messages = (await getVisitorConversation(db, visitor.token)).messages;
    expect(messages.at(-1)!.body).toBe(DEFAULT_STILL_WAITING_LINE);
    expect(messages.map((message) => message.body)).not.toContain("Our opening hours are weekdays.");
  });

  it("says Admin's refusal in its own words, and hands off without retrying into another provider", async () => {
    viaGateway();
    const admin = await autoInbox(50, {});
    await visitorSays("What are the opening hours?");
    const refusing: LlmClient = { ...drafting, provider: "admin", completeDetailed: vi.fn(async () => { throw new Error("admin_403:app_disabled"); }) };
    expect(await processNextAiRun(db, refusing)).toBe(true);
    expect(refusing.completeDetailed).toHaveBeenCalledTimes(1);
    expect((await db.execute(sql`select state, reason from ai_runs`))[0]).toEqual({ state: "failed", reason: "admin_ai_off" });
    expect((await db.execute(sql`select details from audit_events where action = 'agent_handoff'`))[0].details).toMatchObject({ reason: "admin_ai_off" });
    const conversationId = String((await db.execute(sql`select id from conversations`))[0].id);
    expect((await getConversation(db, admin, conversationId)).handoffs).toEqual([{ reason: "admin_ai_off", createdAt: expect.any(String) }]);
  });
});
