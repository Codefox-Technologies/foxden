import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { notFound } from "@/lib/domain/access";
import { notify } from "@/lib/domain/notifications";
import { getConversation } from "@/lib/domain/staff";
import { requireKnowledgeInbox } from "@/lib/knowledge/service";
import { recordSlack } from "@/lib/slack/record";
import { recordWhatsApp } from "@/lib/whatsapp/record";
import { afterHandoffGate, autoActive, policyRow, runInvalidReason, type PolicyRow } from "./policy";
import { lockAiConversation } from "./service";
import type { AiCitation, AiRunRow } from "./types";

// Every ownership transition away from the agent retires the agent's pending
// runs for the conversation here, not in the worker: a run that finalised
// after a later return-to-agent would otherwise see an agent-held conversation
// and hand it off, undoing the return. The run the worker is finalising in the
// same transaction owns its own terminal state and is left alone. Caller holds
// the conversation lock. The reason is written to the runs and their usage.
export async function retireAgentRuns(tx: Database, conversationId: string, reason: string, exceptRunId?: string): Promise<void> {
  const retired = await tx.execute(sql`update ai_runs set state = 'stale', reason = ${reason}, completed_at = clock_timestamp()
    where conversation_id = ${conversationId} and origin = 'agent' and state in ('queued', 'running')
    ${exceptRunId ? sql`and id <> ${exceptRunId}` : sql.empty()} returning id`);
  if (retired.length) await tx.execute(sql`update ai_usage set outcome = ${reason} where run_id in (${sql.join(retired.map((run) => sql`${run.id}`), sql`, `)})`);
}

// Handoff is one transactional operation: people take the conversation, the
// visitor is told once with the policy's message, and the reason is audited.
// Caller holds the conversation lock. Returns false when already people-held.
// The worker passes the run it is finalising; the trigger's handoffs pass none.
export async function handoff(tx: Database, conversationId: string, reason: string, policy: PolicyRow, exceptRunId?: string): Promise<boolean> {
  const flipped = await tx.execute(sql`
    update conversations set handled_by = 'people', status = case when status = 'resolved' then status else 'waiting' end,
      waiting_since = coalesce(waiting_since, now()), preview = ${policy.handoff_message}, version = version + 1, updated_at = now()
    where id = ${conversationId} and handled_by = 'agent' returning id`);
  if (!flipped.length) return false;
  await retireAgentRuns(tx, conversationId, "handed_off", exceptRunId);
  // clock_timestamp(), not the transaction's now(): the handoff shares a
  // transaction with the visitor message it answers and must sort after it.
  await tx.execute(sql`
    insert into messages (id, conversation_id, kind, body, author_name, author_user_id, request_id, ai_run_id, agent_authored, created_at)
    values (${randomUUID()}, ${conversationId}, 'outgoing', ${policy.handoff_message}, ${policy.agent_name}, null, ${randomUUID()}::uuid, null, true, clock_timestamp())`);
  const auditId = randomUUID();
  await tx.execute(sql`insert into audit_events (id, conversation_id, actor_user_id, action, details)
    values (${auditId}, ${conversationId}, null, 'agent_handoff', ${JSON.stringify({ reason })}::jsonb)`);
  await recordSlack(tx, conversationId, { change: "handoff", auditId, reason, messageId: null });
  // The bell: whoever holds it, or everyone who can see the inbox while nobody does.
  await notify(tx, { kind: "agent_handoff", conversationId, actorName: policy.agent_name, to: "assignee_or_everyone" });
  return true;
}

// The trigger: a visitor message in an agent-held conversation of an active auto
// inbox enqueues one agent run. Caller holds the conversation lock inside the
// visitor transaction, after the message and its version bump. Never throws at
// the visitor: every path that does not queue reports why.
export async function enqueueAgentRun(tx: Database, conversationId: string): Promise<"queued" | "skipped" | "handed_off"> {
  const rows = await tx.execute(sql`select inbox_id, version, handled_by, status from conversations where id = ${conversationId}`);
  const conversation = rows[0];
  if (!conversation || conversation.status === "resolved") return "skipped";
  const { active, policy } = await autoActive(tx, String(conversation.inbox_id));
  let afterHandoff = false;
  if (conversation.handled_by !== "agent") {
    // People hold the conversation. The one way the agent still answers is the
    // after-handoff policy: a waiting conversation on the agent's own handoff
    // that no staff member has written on since.
    if (!active || conversation.status !== "waiting" || !(await afterHandoffGate(tx, conversationId, policy.answer_after_handoff))) return "skipped";
    afterHandoff = true;
  }
  // A lapsed gate must not strand a conversation the agent still holds: people take it, and the visitor is told once.
  if (!active) { await handoff(tx, conversationId, "auto_suspended", policy); return "handed_off"; }
  const running = await tx.execute(sql`select 1 from ai_runs where conversation_id = ${conversationId} and kind = 'reply' and state in ('queued', 'running')`);
  if (running.length) return "skipped";
  const day = String((await tx.execute(sql`select (clock_timestamp() at time zone 'UTC')::date::text as day`))[0].day);
  // The inbox's limit on agent replies per UTC day: how many visitors a day
  // this inbox's agent answers unreviewed before people take over. A product
  // rule set per inbox in AI settings, not an AI cost cap (Codefox Admin's
  // per-app limits own spend, and cannot tell one inbox from another).
  const reservation = await tx.execute(sql`
    insert into ai_daily_budgets (scope, day, reserved) values (${`auto:${String(conversation.inbox_id)}`}, ${day}::date, 1)
    on conflict (scope, day) do update set reserved = ai_daily_budgets.reserved + 1
    where ai_daily_budgets.reserved < ${policy.auto_daily_limit} returning reserved`);
  if (!reservation.length) {
    // A waiting conversation is already handed off: an exhausted limit stays
    // silent, but the trail says why the agent never answered.
    if (afterHandoff) {
      await tx.execute(sql`insert into audit_events (id, conversation_id, actor_user_id, action, details)
        values (${randomUUID()}, ${conversationId}, null, 'agent_after_handoff_skipped', ${JSON.stringify({ reason: "budget" })}::jsonb)`);
      return "skipped";
    }
    await handoff(tx, conversationId, "budget", policy);
    return "handed_off";
  }
  const inbox = await tx.execute(sql`select knowledge_revision from inboxes where id = ${conversation.inbox_id}`);
  await tx.execute(sql`
    insert into ai_runs (id, inbox_id, conversation_id, actor_user_id, origin, request_id, kind, conversation_version, policy_revision, knowledge_revision)
    values (${randomUUID()}, ${conversation.inbox_id}, ${conversationId}, null, 'agent', ${randomUUID()}::uuid, 'reply', ${Number(conversation.version)}, ${policy.revision}, ${inbox[0].knowledge_revision})`);
  return "queued";
}

// The mirror of the reservation in enqueueAgentRun: a superseded run's unit
// goes back before the requeue reserves again, so a burst of visitor messages
// costs one unit net, exactly as one message did. The reserved check (between
// 1 and 200) forbids storing 0, so a one-unit row is deleted instead of
// decremented.
async function releaseAgentRunReservation(tx: Database, run: AiRunRow): Promise<void> {
  const scope = `auto:${run.inbox_id}`;
  await tx.execute(sql`delete from ai_daily_budgets where scope = ${scope} and day = (clock_timestamp() at time zone 'UTC')::date and reserved = 1`);
  await tx.execute(sql`update ai_daily_budgets set reserved = reserved - 1 where scope = ${scope} and day = (clock_timestamp() at time zone 'UTC')::date and reserved > 1`);
}

// A run superseded by newer visitor messages is audited and requeued through
// the ordinary trigger: the fresh run re-reads the policy, the budget and the
// after-handoff gate, and answers the latest message. The caller has already
// ended the old run (stale, reason superseded), so the one-active-run slot is
// free. Nothing is sent to the visitor for the old run. The release and the
// requeue run in a nested transaction: a throw rolls back to its savepoint and
// is audited (agent_supersede_requeue_failed), so the run stays terminal
// instead of rolling the worker's transaction back to queued and stalling the
// queue. A skipped requeue — the after-handoff budget skip — falls back to the
// stale path's dispatch, which sends the still-waiting line once and stays
// silent otherwise.
export async function supersedeAgentRun(tx: Database, run: AiRunRow): Promise<void> {
  await tx.execute(sql`insert into audit_events (id, conversation_id, actor_user_id, action, details)
    values (${randomUUID()}, ${run.conversation_id}, null, 'agent_superseded', ${JSON.stringify({ aiRunId: run.id, conversationVersion: run.conversation_version })}::jsonb)`);
  // The usage row exists only once the run has started; before that this is a no-op.
  await tx.execute(sql`update ai_usage set outcome = 'superseded' where run_id = ${run.id}`);
  let requeued: "queued" | "skipped" | "handed_off" | "failed";
  try {
    requeued = await tx.transaction(async (nested) => {
      const sp = nested as unknown as Database;
      await releaseAgentRunReservation(sp, run);
      return enqueueAgentRun(sp, run.conversation_id);
    });
  } catch {
    requeued = "failed";
    await tx.execute(sql`insert into audit_events (id, conversation_id, actor_user_id, action, details)
      values (${randomUUID()}, ${run.conversation_id}, null, 'agent_supersede_requeue_failed', ${JSON.stringify({ aiRunId: run.id })}::jsonb)`);
  }
  if (requeued === "skipped") await dispatchAgentRun(tx, { ...run, state: "stale", reason: "superseded" }, null, "superseded");
}

// The dispatch rule as a pure function: what the policy does with a finished
// run, given the run's view and the invalidation check. The worker applies it;
// the evaluation CLI reports it per case so the corpus measures the same rule.
// "n/a" is a summary: summaries never dispatch. Otherwise "sent" or
// "handoff:<reason>". A social, clarify or converse state only exists because
// validation accepted it under the policy, so it dispatches as a send.
export function dispatchDecision(view: { kind: string; state: string; reason: string | null; citations: unknown[]; body: string | null }, invalid: string | null): string {
  if (view.kind !== "reply") return "n/a";
  if (view.state === "social" || view.state === "clarify" || view.state === "converse") return invalid ? `handoff:${invalid}` : "sent";
  if (view.state !== "ready" || view.reason !== null || view.citations.length === 0 || !view.body) return `handoff:${view.reason ?? "invalid_output"}`;
  if (invalid) return `handoff:${invalid}`;
  return "sent";
}

// The per-conversation guard counts agent messages that carry a run, since UTC
// midnight: every send path below — answer, social, clarify, after-handoff —
// passes through it.
async function guardExceeded(tx: Database, run: AiRunRow, policy: PolicyRow): Promise<boolean> {
  // The UTC day boundary as a timestamptz: a bare timestamp would be read in the session's time zone.
  const today = await tx.execute(sql`select count(*)::int as n from messages where conversation_id = ${run.conversation_id} and agent_authored and ai_run_id is not null and created_at >= (date_trunc('day', clock_timestamp() at time zone 'UTC') at time zone 'UTC')`);
  return Number(today[0].n) >= policy.auto_conversation_guard;
}

// A non-empty closer line is appended as the final sentence of a sent cited
// answer; the citations are unaffected. Empty means off. The append happens
// after validation, so it is capped against the messages body check (10,000
// characters): a body that would overflow goes out without the closer.
function withCloser(body: string, policy: PolicyRow): string {
  if (!policy.closer_line) return body;
  const closed = `${body} ${policy.closer_line}`;
  return closed.length <= 10_000 ? closed : body;
}

async function sendAgentMessage(tx: Database, run: AiRunRow, policy: PolicyRow, body: string): Promise<string> {
  const messageId = randomUUID();
  await tx.execute(sql`
    insert into messages (id, conversation_id, kind, body, author_name, author_user_id, request_id, ai_run_id, agent_authored)
    values (${messageId}, ${run.conversation_id}, 'outgoing', ${body}, ${policy.agent_name}, null, ${randomUUID()}::uuid, ${run.id}, true)`);
  return messageId;
}

// Dispatch is the only place an agent message is written. The worker calls it
// inside its finalising transaction, after the run row is updated, holding the
// inbox and conversation locks from lockAiConversation. Every agent run reaches
// here on every terminal path, so the visitor is never left with a silent
// withheld run: the reply goes out, or people take the conversation once.
// `evaluated` is what the completion behind `output` said of the model that
// answered (DetailedCompletion.evaluated), false when there was none.
export async function dispatchAgentRun(tx: Database, run: AiRunRow, output: { state: string; body: string | null; citations: AiCitation[]; reason: string | null } | null, failure: string | null, evaluated = false): Promise<"sent" | "handed_off"> {
  const policy = await policyRow(tx, run.inbox_id);
  const conversation = (await tx.execute(sql`select handled_by, status, still_waiting_sent_at from conversations where id = ${run.conversation_id}`))[0];
  if (!conversation) return "handed_off";

  // Only an evaluated model answers visitors, and Culpeo names none itself.
  // Through Codefox Admin, the gateway says per completion whether the model
  // it routed to is marked evaluated for Culpeo's reply tier (Admin → AI).
  // Anything short of a plain yes — Admin
  // says no, an Admin too old to say, no completion at all — is withheld: the
  // run reads needs_review with reason model_not_evaluated, as a guard
  // rejection does, and the paths below hand off or send the still-waiting line.
  if ((run.state === "ready" || run.state === "social" || run.state === "clarify" || run.state === "converse") && evaluated !== true) {
    await tx.execute(sql`update ai_runs set state = 'needs_review', reason = 'model_not_evaluated' where id = ${run.id}`);
    run = { ...run, state: "needs_review", reason: "model_not_evaluated" };
  }

  if (conversation.handled_by !== "agent") {
    // After-handoff dispatch: the conversation waits for a person on the agent's
    // own handoff, and the policy lets the agent keep answering until a staff
    // member writes. Anything else — a takeover, a resolved conversation, the
    // flag off — stays silent exactly as today.
    if (conversation.status !== "waiting" || !(await afterHandoffGate(tx, run.conversation_id, policy.answer_after_handoff))) return "handed_off";
    const view = { kind: run.kind, state: run.state, reason: run.reason ?? failure, citations: run.citations, body: output?.body ?? null };
    if (run.state === "ready" && dispatchDecision(view, null) === "sent" && !(await runInvalidReason(tx, run)) && !(await guardExceeded(tx, run, policy))) {
      const body = withCloser(output!.body!, policy);
      const messageId = await sendAgentMessage(tx, run, policy, body);
      // The conversation stays waiting for a person: status and waiting_since are untouched.
      await tx.execute(sql`update conversations set preview = ${body}, version = version + 1, updated_at = now() where id = ${run.conversation_id}`);
      await tx.execute(sql`update ai_runs set state = 'sent' where id = ${run.id}`);
      await tx.execute(sql`insert into audit_events (id, conversation_id, actor_user_id, action, details)
        values (${randomUUID()}, ${run.conversation_id}, null, 'agent_replied', ${JSON.stringify({ messageId, aiRunId: run.id, conversationVersion: run.conversation_version, afterHandoff: true, references: run.citations.map(({ chunkId, versionId }) => ({ chunkId, versionId })) })}::jsonb)`);
      await recordSlack(tx, run.conversation_id, { change: "agent_message", messageId });
    await recordWhatsApp(tx, run.conversation_id, { messageId, kind: "outgoing" });
      return "sent";
    }
    // Anything the agent cannot answer after the handoff earns one still-waiting
    // line per conversation — never a second handoff message — and nothing at
    // all while a newer run is already answering the latest message.
    if (conversation.still_waiting_sent_at) return "handed_off";
    const pending = await tx.execute(sql`select 1 from ai_runs where conversation_id = ${run.conversation_id} and origin = 'agent' and state in ('queued', 'running') and id <> ${run.id} limit 1`);
    if (pending.length) return "handed_off";
    const messageId = randomUUID();
    await tx.execute(sql`
      insert into messages (id, conversation_id, kind, body, author_name, author_user_id, request_id, ai_run_id, agent_authored)
      values (${messageId}, ${run.conversation_id}, 'outgoing', ${policy.still_waiting_line}, ${policy.agent_name}, null, ${randomUUID()}::uuid, ${run.id}, true)`);
    await tx.execute(sql`update conversations set preview = ${policy.still_waiting_line}, still_waiting_sent_at = clock_timestamp(), version = version + 1, updated_at = now() where id = ${run.conversation_id}`);
    await tx.execute(sql`insert into audit_events (id, conversation_id, actor_user_id, action, details)
      values (${randomUUID()}, ${run.conversation_id}, null, 'agent_still_waiting', ${JSON.stringify({ messageId, aiRunId: run.id, reason: run.reason ?? failure })}::jsonb)`);
    await recordSlack(tx, run.conversation_id, { change: "still_waiting", messageId, reason: run.reason ?? failure });
    // The still-waiting line is written to the visitor, so it goes to their phone too.
    await recordWhatsApp(tx, run.conversation_id, { messageId, kind: "outgoing" });
    return "sent";
  }

  // Social, clarify and converse sends. The model chose the branch; the words
  // are the policy's social line, or the validated question or conversational
  // reply (which carries no digit, address or link). All count against the
  // guard like any send; a converse also extends the conversation's run of them.
  if (run.state === "social" || run.state === "clarify" || run.state === "converse") {
    if (await guardExceeded(tx, run, policy)) {
      // The run carries the rejection too, so run views report guard rather than a guessed staleness.
      await tx.execute(sql`update ai_runs set state = 'needs_review', reason = 'guard' where id = ${run.id}`);
      await handoff(tx, run.conversation_id, "guard", policy, run.id);
      return "handed_off";
    }
    const body = run.state === "social" ? policy.social_line.replaceAll("{agent}", policy.agent_name) : String(output?.body ?? run.body ?? "");
    const messageId = await sendAgentMessage(tx, run, policy, body);
    await tx.execute(sql`update conversations set ${run.state === "clarify" ? sql`agent_clarify_used_at = clock_timestamp(),` : run.state === "converse" ? sql`agent_converse_streak = agent_converse_streak + 1,` : sql.empty()} preview = ${body}, waiting_since = null, status = case when status = 'resolved' then 'open' else status end, version = version + 1, updated_at = now() where id = ${run.conversation_id}`);
    await tx.execute(sql`update ai_runs set state = 'sent' where id = ${run.id}`);
    await tx.execute(sql`insert into audit_events (id, conversation_id, actor_user_id, action, details)
      values (${randomUUID()}, ${run.conversation_id}, null, 'agent_replied', ${JSON.stringify({ messageId, aiRunId: run.id, conversationVersion: run.conversation_version, outcome: run.state })}::jsonb)`);
    await recordSlack(tx, run.conversation_id, { change: "agent_message", messageId });
    await recordWhatsApp(tx, run.conversation_id, { messageId, kind: "outgoing" });
    return "sent";
  }

  const view = { kind: run.kind, state: run.state, reason: run.reason ?? failure, citations: run.citations, body: output?.body ?? null };
  let decision = dispatchDecision(view, null);
  // The invalidation check runs only for output that would otherwise send, and
  // before the insert below: the agent's own send bumps the version.
  if (decision === "sent") decision = dispatchDecision(view, await runInvalidReason(tx, run));
  if (decision !== "sent") { await handoff(tx, run.conversation_id, decision.replace(/^handoff:/, ""), policy, run.id); return "handed_off"; }
  if (await guardExceeded(tx, run, policy)) {
    // The run carries the rejection too, so run views report guard rather than a guessed staleness.
    await tx.execute(sql`update ai_runs set state = 'needs_review', reason = 'guard' where id = ${run.id}`);
    await handoff(tx, run.conversation_id, "guard", policy, run.id);
    return "handed_off";
  }
  const body = withCloser(output!.body!, policy);
  const messageId = await sendAgentMessage(tx, run, policy, body);
  await tx.execute(sql`update conversations set agent_converse_streak = 0, preview = ${body}, waiting_since = null, status = case when status = 'resolved' then 'open' else status end, version = version + 1, updated_at = now() where id = ${run.conversation_id}`);
  await tx.execute(sql`update ai_runs set state = 'sent' where id = ${run.id}`);
  await tx.execute(sql`insert into audit_events (id, conversation_id, actor_user_id, action, details)
    values (${randomUUID()}, ${run.conversation_id}, null, 'agent_replied', ${JSON.stringify({ messageId, aiRunId: run.id, conversationVersion: run.conversation_version, references: run.citations.map(({ chunkId, versionId }) => ({ chunkId, versionId })) })}::jsonb)`);
  await recordSlack(tx, run.conversation_id, { change: "agent_message", messageId });
    await recordWhatsApp(tx, run.conversation_id, { messageId, kind: "outgoing" });
  return "sent";
}

// Ownership between the agent and people is explicit state. Acting on a
// conversation takes it over; handing it back is a deliberate call.
export async function takeOver(tx: Database, conversationId: string, actorId: string, via: "reply" | "note" | "update"): Promise<boolean> {
  const flipped = await tx.execute(sql`update conversations set handled_by = 'people' where id = ${conversationId} and handled_by = 'agent' returning id`);
  if (!flipped.length) return false;
  await retireAgentRuns(tx, conversationId, "taken_over");
  await tx.execute(sql`insert into audit_events (id, conversation_id, actor_user_id, action, details)
    values (${randomUUID()}, ${conversationId}, ${actorId}, 'taken_over', ${JSON.stringify({ via })}::jsonb)`);
  return true;
}

export async function returnToAgent(db: Database, actor: StaffUser, conversationId: string, expectedVersion: number) {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await lockAiConversation(tx, conversationId);
    const rows = await tx.execute(sql`select inbox_id, version, handled_by from conversations where id = ${conversationId}`);
    const row = rows[0];
    if (!row) throw notFound();
    const live = await requireKnowledgeInbox(tx, actor, String(row.inbox_id));
    if (Number(row.version) !== expectedVersion) throw new AppError("conversation_changed", 409, "The conversation changed. Refresh and try again.");
    const { policy } = await autoActive(tx, String(row.inbox_id));
    if (policy.mode !== "auto") throw new AppError("auto_not_enabled", 409, "This inbox is not in auto mode.");
    if (row.handled_by === "agent") return;
    // A queued after-handoff run must not outlive the return: left alive it
    // would go stale on the version bump below, and its dispatch — seeing the
    // conversation agent-held again — would hand it straight back to people
    // with a second handoff line.
    await retireAgentRuns(tx, conversationId, "returned_to_agent");
    // The still-waiting line is per wait: a later handoff may send it once more.
    await tx.execute(sql`update conversations set handled_by = 'agent', still_waiting_sent_at = null, agent_converse_streak = 0, version = version + 1, updated_at = now() where id = ${conversationId}`);
    // A staff reply draft still pending would occupy the one active reply slot
    // the agent's trigger checks, so the next visitor message would queue
    // nothing and the draft would end stale without anyone answering. It is
    // retired with the return; summaries never dispatch and are left alone.
    const retired = await tx.execute(sql`update ai_runs set state = 'stale', reason = 'returned_to_agent', completed_at = clock_timestamp()
      where conversation_id = ${conversationId} and origin = 'staff' and kind = 'reply' and state in ('queued', 'running') returning id`);
    if (retired.length) await tx.execute(sql`update ai_usage set outcome = 'returned_to_agent' where run_id in (${sql.join(retired.map((run) => sql`${run.id}`), sql`, `)})`);
    const auditId = randomUUID();
    await tx.execute(sql`insert into audit_events (id, conversation_id, actor_user_id, action, details)
      values (${auditId}, ${conversationId}, ${live.id}, 'returned_to_agent', '{}'::jsonb)`);
    await recordSlack(tx, conversationId, { change: "updated", auditId, resolved: false });
  });
  return getConversation(db, actor, conversationId);
}
