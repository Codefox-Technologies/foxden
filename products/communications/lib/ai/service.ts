import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { requireKnowledgeInbox } from "@/lib/knowledge/service";
import { notFound } from "@/lib/domain/access";
import { consumeLimit } from "@/lib/http/limits";
import { operatorRequestsPerMinute } from "./config";
import { policyRow, runInvalidReason } from "./policy";
import { aiAvailable } from "./client";
import { AI_OFF_WORDS } from "./reasons";
import type { AiKind, AiRunRow, AiRunView } from "./types";
export { getAiPolicy, setAiPolicy } from "./policy";

export async function lockAiConversation(db: Database, conversationId: string): Promise<void> {
  await db.execute(sql`select i.id from inboxes i join conversations c on c.inbox_id = i.id where c.id = ${conversationId} for update of i`);
  await db.execute(sql`select id from conversations where id = ${conversationId} for update`);
}

async function view(db: Database, actor: StaffUser, run: AiRunRow): Promise<AiRunView> {
  await requireKnowledgeInbox(db, actor, run.inbox_id);
  const requester = run.actor_user_id ? await db.execute(sql`select name from users where id = ${run.actor_user_id}`) : [];
  const invalid = await runInvalidReason(db, run);
  const usable = run.state === "ready" && !invalid && (run.kind === "summary" || run.origin === "agent" || actor.id === run.actor_user_id);
  return { id: run.id, origin: run.origin, requesterId: run.actor_user_id, requesterName: requester[0] ? String(requester[0].name) : null, conversationId: run.conversation_id, kind: run.kind, state: run.state,
    // A question or conversational reply is shown as written (it carries no sourced fact); other unusable drafts are not.
    body: run.kind === "reply" && !usable && !["sent", "clarify", "converse"].includes(run.state) ? null : run.body,
    citations: run.citations, messageIds: run.message_ids, reason: run.reason ?? invalid, usable,
    createdAt: new Date(run.created_at).toISOString(), completedAt: run.completed_at ? new Date(run.completed_at).toISOString() : null };
}

export async function requestAiRun(db: Database, actor: StaffUser, conversationId: string, input: { kind: AiKind; requestId: string; expectedVersion: number }): Promise<AiRunView> {
  if (!z.object({ kind: z.enum(["reply", "summary"]), requestId: z.string().uuid(), expectedVersion: z.number().int().nonnegative() }).safeParse(input).success) throw new AppError("invalid_ai_request", 400, "Supply a kind, request ID and conversation version.");
  const id = await db.transaction(async (tx) => {
    await lockAiConversation(tx, conversationId);
    const conversations = await tx.execute(sql`select inbox_id, version, assignee_id, handled_by from conversations where id = ${conversationId}`);
    const conversation = conversations[0];
    if (!conversation) throw notFound();
    const live = await requireKnowledgeInbox(tx, actor, String(conversation.inbox_id));
    // Serialize actor-wide request IDs across inboxes before checking dedupe.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ai-request:${live.id}`}, 0))`);
    const prior = await tx.execute(sql`select * from ai_runs where actor_user_id = ${live.id} and request_id = ${input.requestId}::uuid`);
    if (prior[0]) {
      const run = prior[0] as AiRunRow;
      if (run.conversation_id !== conversationId || run.kind !== input.kind || run.conversation_version !== input.expectedVersion) throw new AppError("idempotency_conflict", 409, "This request ID was already used for another assistance request.");
      return run.id;
    }
    // The stored mode, not the policy view: the view asks Admin over the network, never inside this transaction.
    const policy = await policyRow(tx, String(conversation.inbox_id));
    if (policy.mode === "off") throw new AppError("ai_off", 409, "A manager must switch on draft assistance for this inbox.");
    if (!aiAvailable()) throw new AppError("ai_unavailable", 503, AI_OFF_WORDS);
    if (Number(conversation.version) !== input.expectedVersion) throw new AppError("conversation_changed", 409, "The conversation changed. Refresh and try again.");
    if (input.kind === "reply" && conversation.assignee_id && conversation.assignee_id !== live.id) throw new AppError("conversation_owned", 409, "Take over this conversation before requesting a reply.");
    // A staff reply draft would occupy the one active reply slot the agent's own
    // trigger needs; summaries never dispatch and stay allowed.
    if (input.kind === "reply" && conversation.handled_by === "agent") throw new AppError("conversation_agent_held", 409, "The agent is handling this conversation. Reply, assign or change status to take over first.");
    const active = await tx.execute(sql`select id from ai_runs where conversation_id = ${conversationId} and kind = ${input.kind} and state in ('queued', 'running')`);
    if (active.length) throw new AppError("ai_run_pending", 409, "Wait for or dismiss the existing assistance request.");
    // A runaway-click guard per operator. How much AI the instance may use is
    // not Culpeo's to cap: Codefox Admin's per-app limits own that.
    await consumeLimit(tx, `ai:${live.id}`, operatorRequestsPerMinute(), 60);
    const inbox = await tx.execute(sql`select knowledge_revision from inboxes where id = ${conversation.inbox_id}`);
    const runId = randomUUID();
    await tx.execute(sql`
      insert into ai_runs (id, inbox_id, conversation_id, actor_user_id, request_id, kind, conversation_version, policy_revision, knowledge_revision)
      values (${runId}, ${conversation.inbox_id}, ${conversationId}, ${live.id}, ${input.requestId}::uuid, ${input.kind}, ${input.expectedVersion}, ${policy.revision}, ${inbox[0].knowledge_revision})
    `);
    return runId;
  });
  return getAiRun(db, actor, id);
}

export async function getAiRun(db: Database, actor: StaffUser, id: string): Promise<AiRunView> {
  const rows = await db.execute(sql`select * from ai_runs where id = ${id}`);
  if (!rows[0]) throw notFound();
  return view(db, actor, rows[0] as AiRunRow);
}
export async function listAiRuns(db: Database, actor: StaffUser, conversationId: string): Promise<{ items: AiRunView[] }> {
  const conversations = await db.execute(sql`select inbox_id from conversations where id = ${conversationId}`);
  if (!conversations[0]) throw notFound();
  await requireKnowledgeInbox(db, actor, String(conversations[0].inbox_id));
  const rows = await db.execute(sql`select * from ai_runs where conversation_id = ${conversationId} order by created_at desc, id desc limit 20`);
  return { items: await Promise.all(rows.map((r) => view(db, actor, r as AiRunRow))) };
}
export async function dismissAiRun(db: Database, actor: StaffUser, id: string): Promise<AiRunView> {
  const identity = await db.execute(sql`select conversation_id from ai_runs where id = ${id}`);
  if (!identity[0]) throw notFound();
  await db.transaction(async (tx) => {
    await lockAiConversation(tx, String(identity[0].conversation_id));
    const rows = await tx.execute(sql`select * from ai_runs where id = ${id} for update`);
    const run = rows[0] as AiRunRow;
    const live = await requireKnowledgeInbox(tx, actor, run.inbox_id);
    if (live.id !== run.actor_user_id) throw new AppError("ai_run_unusable", 409, "Only the requester may dismiss this assistance request.");
    if (run.state !== "sent" && run.state !== "dismissed") await tx.execute(sql`update ai_runs set state = 'dismissed', completed_at = clock_timestamp() where id = ${id}`);
  });
  return getAiRun(db, actor, id);
}

// Caller holds inbox and conversation locks and has authorized/deduplicated first.
export async function requireSendableAiRun(db: Database, actor: StaffUser, conversationId: string, id: string): Promise<AiRunRow> {
  const rows = await db.execute(sql`select * from ai_runs where id = ${id} for update`);
  const run = rows[0] as AiRunRow | undefined;
  if (!run || run.conversation_id !== conversationId || run.actor_user_id !== actor.id || run.kind !== "reply" || run.state !== "ready" || await runInvalidReason(db, run)) throw new AppError("ai_run_unusable", 409, "This reply draft is no longer usable. Request a new draft or reply manually.");
  return run;
}
