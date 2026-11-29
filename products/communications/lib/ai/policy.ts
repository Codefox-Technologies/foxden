import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import type { StaffUser } from "@/lib/auth/types";
import { AppError } from "@/lib/errors";
import { requireKnowledgeInbox } from "@/lib/knowledge/service";
import { aiAvailable, aiBlock, aiClient } from "./client";
import { aiSetup, evaluationWindowDays } from "./config";
import { adminUsageUrl } from "./words";
import { latestPassingEvaluation } from "./evaluations";
import { AI_BLOCKED_WORDS, autoNeedsEvaluationWords } from "./reasons";
import type { AiBlock, AiEvaluationRecord, AiMode, AiPolicy, AiRunRow, AutoStatus } from "./types";

export const DEFAULT_SOCIAL_LINE = "Hi, I'm {agent}. Ask me a question and I'll answer from the approved sources.";
export const DEFAULT_STILL_WAITING_LINE = "Someone from the team will reply here. Meanwhile I can answer questions from the approved sources.";

export type PolicyRow = { mode: AiMode; revision: number; agent_name: string; handoff_message: string; auto_daily_limit: number; auto_conversation_guard: number;
  social_reply: boolean; social_line: string; clarify_once: boolean; answer_after_handoff: boolean; still_waiting_line: string; closer_line: string; conversational: boolean };

export async function policyRow(db: Database, inboxId: string): Promise<PolicyRow> {
  const rows = await db.execute(sql`
    select coalesce(p.mode, 'off') as mode, coalesce(p.revision, 0) as revision,
      coalesce(p.agent_name, 'Assistant') as agent_name,
      coalesce(p.handoff_message, 'Thanks. I am passing this to the team; someone will reply here.') as handoff_message,
      coalesce(p.auto_daily_limit, 50) as auto_daily_limit, coalesce(p.auto_conversation_guard, 10) as auto_conversation_guard,
      coalesce(p.social_reply, false) as social_reply, coalesce(p.social_line, ${DEFAULT_SOCIAL_LINE}) as social_line,
      coalesce(p.clarify_once, false) as clarify_once, coalesce(p.answer_after_handoff, false) as answer_after_handoff,
      coalesce(p.still_waiting_line, ${DEFAULT_STILL_WAITING_LINE}) as still_waiting_line, coalesce(p.closer_line, '') as closer_line,
      coalesce(p.conversational, false) as conversational
    from inboxes i left join ai_policies p on p.inbox_id = i.id where i.id = ${inboxId}`);
  const row = rows[0];
  return { mode: row.mode as AiMode, revision: Number(row.revision), agent_name: String(row.agent_name), handoff_message: String(row.handoff_message), auto_daily_limit: Number(row.auto_daily_limit), auto_conversation_guard: Number(row.auto_conversation_guard),
    social_reply: row.social_reply === true, social_line: String(row.social_line), clarify_once: row.clarify_once === true, answer_after_handoff: row.answer_after_handoff === true,
    still_waiting_line: String(row.still_waiting_line), closer_line: String(row.closer_line), conversational: row.conversational === true };
}

// The after-handoff gate: the conversation waits on the agent's own handoff and no
// staff member has written an outgoing message or note since. The visitor trigger,
// the invalidation check and dispatch all read this one rule.
export async function afterHandoffGate(db: Database, conversationId: string, answerAfterHandoff: boolean): Promise<boolean> {
  if (!answerAfterHandoff) return false;
  const handoffs = await db.execute(sql`select created_at from audit_events where conversation_id = ${conversationId} and action = 'agent_handoff' order by created_at desc, id desc limit 1`);
  if (!handoffs[0]) return false;
  const staff = await db.execute(sql`select 1 from messages where conversation_id = ${conversationId} and kind in ('outgoing', 'note') and not agent_authored and created_at > ${handoffs[0].created_at} limit 1`);
  return staff.length === 0;
}

// The one invalidation that is not a handoff: the conversation version moved
// only because newer visitor messages arrived. The conversation is still the
// agent's (or waiting on the agent's own handoff under the after-handoff gate),
// no staff member has written since the run was created, and the newest message
// is the visitor's, written after the run was created — a version bump with no
// newer visitor message (an assignment, a status change) is not a supersede,
// and the run's own triggering message ties with it on created_at. Every other
// conversation_changed — a takeover, a resolution — keeps the handoff
// behaviour. Read by the worker at claim and at dispatch.
export async function supersededByVisitor(db: Database, run: AiRunRow): Promise<boolean> {
  const rows = await db.execute(sql`
    select c.version, c.handled_by, c.status, p.answer_after_handoff
    from conversations c left join ai_policies p on p.inbox_id = c.inbox_id where c.id = ${run.conversation_id}`);
  const row = rows[0];
  if (!row || Number(row.version) === run.conversation_version || row.status === "resolved") return false;
  if (row.handled_by !== "agent" && !(row.status === "waiting" && (await afterHandoffGate(db, run.conversation_id, row.answer_after_handoff === true)))) return false;
  const staff = await db.execute(sql`select 1 from messages where conversation_id = ${run.conversation_id} and kind in ('outgoing', 'note') and not agent_authored and created_at > ${run.created_at} limit 1`);
  if (staff.length) return false;
  const latest = await db.execute(sql`select kind, created_at > ${run.created_at} as newer from messages where conversation_id = ${run.conversation_id} order by created_at desc, id desc limit 1`);
  return latest[0]?.kind === "incoming" && latest[0].newer === true;
}

// Auto is active only while the backend aiClient() serves from has a passing evaluation on record.
// The evaluation comes with it: dispatch holds each reply to the model it recorded, if any.
export async function autoActive(db: Database, inboxId: string): Promise<{ active: boolean; policy: PolicyRow; evaluation: AiEvaluationRecord | null }> {
  const policy = await policyRow(db, inboxId);
  if (policy.mode !== "auto" || !aiAvailable()) return { active: false, policy, evaluation: null };
  const evaluation = await latestPassingEvaluation(db, aiClient().provider, evaluationWindowDays());
  return { active: evaluation !== null, policy, evaluation };
}

// `availability`: the same seam as setAiPolicy's, for the evaluation harness, which answers from its own transport.
export async function getAiPolicy(db: Database, actor: StaffUser, inboxId: string, options: { availability?: () => Promise<AiBlock | null> } = {}): Promise<AiPolicy> {
  const live = await requireKnowledgeInbox(db, actor, inboxId);
  const rows = await db.execute(sql`
    select coalesce(a.reserved, 0) as auto_used_today
    from inboxes i left join ai_daily_budgets a on a.scope = 'auto:' || i.id::text and a.day = (clock_timestamp() at time zone 'UTC')::date
    where i.id = ${inboxId}`);
  const row = rows[0];
  const { active, policy } = await autoActive(db, inboxId);
  const available = aiAvailable();
  const source = aiSetup().source;
  const evaluation = live.role === "admin" && available ? await latestPassingEvaluation(db, aiClient().provider, evaluationWindowDays()) : null;
  const autoStatus: AutoStatus = policy.mode !== "auto" ? "n/a" : active ? "active" : "suspended";
  return { inboxId, mode: policy.mode, revision: policy.revision, providerConfigured: available, aiSource: source,
    // Admin's routing, limits and evaluated models are Culpeo's AI settings when Admin is connected.
    adminUsageUrl: source === "admin" ? adminUsageUrl() : null,
    aiBlocked: await (options.availability ?? aiBlock)(),
    agentName: policy.agent_name, handoffMessage: policy.handoff_message, autoDailyLimit: policy.auto_daily_limit, autoConversationGuard: policy.auto_conversation_guard, autoUsedToday: Number(row.auto_used_today), autoStatus, evaluationWindowDays: evaluationWindowDays(), evaluation,
    socialReply: policy.social_reply, socialLine: policy.social_line, clarifyOnce: policy.clarify_once, answerAfterHandoff: policy.answer_after_handoff, stillWaitingLine: policy.still_waiting_line, closerLine: policy.closer_line, conversational: policy.conversational };
}

export async function setAiPolicy(db: Database, actor: StaffUser, input: { inboxId: string; mode: AiMode; expectedRevision: number; agentName?: string; handoffMessage?: string; autoDailyLimit?: number; autoConversationGuard?: number; acknowledged?: boolean;
  socialReply?: boolean; socialLine?: string; clarifyOnce?: boolean; answerAfterHandoff?: boolean; stillWaitingLine?: string; closerLine?: string; conversational?: boolean },
  // The evaluation harness answers from the transport it injects, so whether Admin has a model is not its question.
  options: { availability?: () => Promise<AiBlock | null> } = {}): Promise<AiPolicy> {
  const agentName = input.agentName?.trim();
  const handoffMessage = input.handoffMessage?.trim();
  const socialLine = input.socialLine?.trim();
  const stillWaitingLine = input.stillWaitingLine?.trim();
  const closerLine = input.closerLine?.trim();
  if (!["off", "draft", "auto"].includes(input.mode) || !Number.isInteger(input.expectedRevision) || input.expectedRevision < 0
    || (agentName !== undefined && (agentName.length < 1 || agentName.length > 60)) || (handoffMessage !== undefined && (handoffMessage.length < 1 || handoffMessage.length > 500))
    || (input.autoDailyLimit !== undefined && (!Number.isInteger(input.autoDailyLimit) || input.autoDailyLimit < 1 || input.autoDailyLimit > 200))
    || (input.autoConversationGuard !== undefined && (!Number.isInteger(input.autoConversationGuard) || input.autoConversationGuard < 1 || input.autoConversationGuard > 50))
    || (input.socialReply !== undefined && typeof input.socialReply !== "boolean") || (input.clarifyOnce !== undefined && typeof input.clarifyOnce !== "boolean")
    || (input.answerAfterHandoff !== undefined && typeof input.answerAfterHandoff !== "boolean")
    || (input.conversational !== undefined && typeof input.conversational !== "boolean")
    || (socialLine !== undefined && (socialLine.length < 1 || socialLine.length > 300))
    || (stillWaitingLine !== undefined && (stillWaitingLine.length < 1 || stillWaitingLine.length > 300))
    || (closerLine !== undefined && closerLine.length > 120)) {
    throw new AppError("invalid_ai_policy", 400, "Choose off, draft or auto, an auto daily limit from 1 to 200, a conversation guard from 1 to 50, an agent name of up to 60 characters, a handoff message of up to 500, social and still-waiting lines of up to 300 and a closer line of up to 120.");
  }
  if (input.mode === "auto" && input.acknowledged !== true) throw new AppError("ai_acknowledgement_required", 400, "Confirm that the agent will reply to visitors in this inbox without review.");
  // Draft and Auto both need a model to answer. Admin may be asked, so the question starts before the inbox lock;
  // its answer is read after the access check, so only an admin learns it. aiBlock never rejects.
  const blocked = input.mode === "off" ? Promise.resolve(null) : (options.availability ?? aiBlock)();
  await db.transaction(async (tx) => {
    await tx.execute(sql`select id from inboxes where id = ${input.inboxId} for update`);
    const live = await requireKnowledgeInbox(tx, actor, input.inboxId, true);
    const block = await blocked;
    if (block) throw new AppError("ai_unavailable", 409, `Drafts and Auto stay off until AI is available. ${AI_BLOCKED_WORDS[block]}`);
    const current = await policyRow(tx, input.inboxId);
    if (current.revision !== input.expectedRevision) throw new AppError("ai_policy_changed", 409, "Assistance settings changed. Refresh and try again.");
    let evaluationId: string | null = null;
    if (input.mode === "auto") {
      const evaluation = aiAvailable() ? await latestPassingEvaluation(tx, aiClient().provider, evaluationWindowDays()) : null;
      if (!evaluation) throw new AppError("ai_evaluation_required", 409, autoNeedsEvaluationWords(evaluationWindowDays()));
      evaluationId = evaluation.id;
    }
    await tx.execute(sql`
      insert into ai_policies (inbox_id, mode, revision, agent_name, handoff_message, auto_daily_limit, auto_conversation_guard,
        social_reply, social_line, clarify_once, answer_after_handoff, still_waiting_line, closer_line, conversational)
      values (${input.inboxId}, ${input.mode}, 1, ${agentName ?? current.agent_name}, ${handoffMessage ?? current.handoff_message}, ${input.autoDailyLimit ?? current.auto_daily_limit}, ${input.autoConversationGuard ?? current.auto_conversation_guard},
        ${input.socialReply ?? current.social_reply}, ${socialLine ?? current.social_line}, ${input.clarifyOnce ?? current.clarify_once}, ${input.answerAfterHandoff ?? current.answer_after_handoff}, ${stillWaitingLine ?? current.still_waiting_line}, ${closerLine ?? current.closer_line}, ${input.conversational ?? current.conversational})
      on conflict (inbox_id) do update set mode = excluded.mode, agent_name = excluded.agent_name,
        handoff_message = excluded.handoff_message, auto_daily_limit = excluded.auto_daily_limit, auto_conversation_guard = excluded.auto_conversation_guard,
        social_reply = excluded.social_reply, social_line = excluded.social_line, clarify_once = excluded.clarify_once,
        answer_after_handoff = excluded.answer_after_handoff, still_waiting_line = excluded.still_waiting_line, closer_line = excluded.closer_line,
        conversational = excluded.conversational, revision = ai_policies.revision + 1`);
    // Every change of mode, in any direction, for Admin's Activity log (app/api/admin/activity).
    if (input.mode !== current.mode) {
      await tx.execute(sql`insert into audit_events (id, inbox_id, actor_user_id, action, details)
        values (${randomUUID()}, ${input.inboxId}, ${live.id}, 'assistance_mode_changed', ${JSON.stringify({ from: current.mode, to: input.mode })}::jsonb)`);
    }
    if (input.mode === "auto" && current.mode !== "auto") {
      await tx.execute(sql`insert into audit_events (id, inbox_id, actor_user_id, action, details)
        values (${randomUUID()}, ${input.inboxId}, ${live.id}, 'ai_policy_auto_enabled', ${JSON.stringify({ evaluationId, autoDailyLimit: input.autoDailyLimit ?? current.auto_daily_limit })}::jsonb)`);
    }
  });
  return getAiPolicy(db, actor, input.inboxId, options);
}

// Used by worker finalization, read views and the real staff send transaction.
// Mutations call this only after inbox → conversation → run locks.
export async function runInvalidReason(db: Database, run: AiRunRow): Promise<string | null> {
  if (run.origin === "system") {
    // A summary Culpeo asked for on its own behalf, for a Slack card (lib/slack/summary.ts). There is no actor to
    // check and no knowledge to cite, and — unlike every other origin — the conversation's version is deliberately
    // not a reason to abandon it: a summary of a conversation that has since had another message is still a
    // summary, and the card says how many messages came after it. What it needs is the conversation and a provider.
    const rows = await db.execute(sql`select 1 from conversations where id = ${run.conversation_id}`);
    if (!rows.length) return "conversation_changed";
    if (!aiAvailable()) return "ai_unavailable";
    return null;
  }
  if (run.origin === "agent") {
    const rows = await db.execute(sql`
      select c.version, c.handled_by, c.status, i.knowledge_revision, p.mode, p.revision, p.answer_after_handoff
      from conversations c join inboxes i on i.id = c.inbox_id left join ai_policies p on p.inbox_id = i.id where c.id = ${run.conversation_id}`);
    const row = rows[0];
    if (!row) return "conversation_changed";
    if (Number(row.version) !== run.conversation_version || row.status === "resolved") return "conversation_changed";
    // A people-held conversation is normally a takeover; the one exception is a
    // run the after-handoff policy queued on the agent's own waiting handoff.
    if (row.handled_by !== "agent" && !(row.status === "waiting" && (await afterHandoffGate(db, run.conversation_id, row.answer_after_handoff === true)))) return "conversation_changed";
    if (row.mode !== "auto" || Number(row.revision) !== run.policy_revision) return "ai_policy_changed";
    if (Number(row.knowledge_revision) !== run.knowledge_revision) return "knowledge_changed";
    if (!aiAvailable()) return "ai_unavailable";
    // The gate is re-read at claim and at dispatch: a run queued before the
    // evaluation lapsed (or the provider changed) must not send afterwards.
    if (!(await autoActive(db, run.inbox_id)).active) return "auto_suspended";
    return citationsInvalidReason(db, run);
  }
  const rows = await db.execute(sql`
    select c.version, c.assignee_id, i.knowledge_revision, p.mode, p.revision,
      u.status, u.role,
      exists(select 1 from inbox_grants g where g.inbox_id = i.id and g.user_id = u.id) as granted
    from conversations c join inboxes i on i.id = c.inbox_id
    join users u on u.id = ${run.actor_user_id}
    left join ai_policies p on p.inbox_id = i.id where c.id = ${run.conversation_id}
  `);
  const row = rows[0];
  if (!row || row.status !== "active" || (row.role !== "admin" && !row.granted)) return "access_changed";
  if (Number(row.version) !== run.conversation_version || (run.kind === "reply" && row.assignee_id && row.assignee_id !== run.actor_user_id)) return "conversation_changed";
  // A people-held conversation in an auto inbox behaves as draft for people.
  if ((row.mode !== "draft" && row.mode !== "auto") || Number(row.revision) !== run.policy_revision) return "ai_policy_changed";
  if (Number(row.knowledge_revision) !== run.knowledge_revision) return "knowledge_changed";
  if (!aiAvailable()) return "ai_unavailable";
  return citationsInvalidReason(db, run);
}

async function citationsInvalidReason(db: Database, run: AiRunRow): Promise<string | null> {
  for (const citation of run.citations) {
    const eligible = await db.execute(sql`
      select 1 from knowledge_versions v join knowledge_sources s on s.id = v.source_id
      join knowledge_chunks c on c.version_id = v.id
      where c.id = ${citation.chunkId} and v.id = ${citation.versionId} and s.inbox_id = ${run.inbox_id}
        and v.state = 'published' and v.audience = 'external'
        and v.effective_from <= clock_timestamp() and (v.effective_until is null or v.effective_until > clock_timestamp())
    `);
    if (!eligible.length) return "knowledge_expired";
  }
  return null;
}
