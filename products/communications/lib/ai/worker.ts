import { sql } from "drizzle-orm";
import type { DetailedCompletion, LlmClient } from "@codefox/shared/ai";
import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { agentQueryMessages, followUpParts, retrieveKnowledge, retrieveKnowledgeForAgent } from "@/lib/knowledge/retrieval";
import { bodyForModel } from "./withheld";
import type { KnowledgeEvidence } from "@/lib/knowledge/types";
import { dispatchAgentRun, supersedeAgentRun } from "./agent";
import { recordSlack } from "@/lib/slack/record";
import { knowledgeLanguage } from "./config";
import { buildPrompt, type ContextMessage, type ReplyPolicy } from "./prompts";
import { parseQueries, plausiblyOtherLanguage, REWRITE_TIMEOUT_MS, rewriteRequest, type QueryRewrite } from "./query-rewrite";
import { policyRow, runInvalidReason, supersededByVisitor } from "./policy";
import { lockAiConversation } from "./service";
import type { AiCitation, AiRunRow } from "./types";
import { validateOutput, type ValidatedOutput } from "./validation";
import { gatewayRefusal } from "./words";

// Conversational replies in a row before the agent stops talking and hands off.
const CONVERSE_LIMIT = 3;

// The shared backends throw a bare code (`admin_401:bad_signature`, `anthropic_429`, `admin_output_truncated`),
// never the provider's body. Anything that is not shaped like one is reduced to the error's name, so a parse
// error quoting the response cannot reach the log.
const SAFE_CODE = /^[\w.:-]{1,64}$/;
function failureCode(error: unknown): string {
  if (!(error instanceof Error)) return "error";
  return SAFE_CODE.test(error.message) ? error.message : SAFE_CODE.test(error.name) ? error.name : "error";
}

// The texts a reply run's query is built from, rewritten into the knowledge
// language when they are plausibly not in it (query-rewrite.ts); null when no
// call was made. One bounded attempt inside the run's 45-second model budget,
// never retried: a failure, timeout or malformed output leaves queries null,
// and retrieval keeps the visitor's own words.
async function rewriteForRetrieval(client: LlmClient, texts: string[], externalUserId: string | undefined): Promise<QueryRewrite | null> {
  const language = knowledgeLanguage();
  if (!client.configured || !texts.length || !plausiblyOtherLanguage(texts.join(" "), language)) return null;
  const started = Date.now();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const completion = await Promise.race([
      client.completeDetailed({ ...rewriteRequest(texts, language), signal: controller.signal, ...(externalUserId ? { externalUserId } : {}) }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error("query_rewrite_timeout")); }, REWRITE_TIMEOUT_MS); }),
    ]);
    const queries = completion.truncated ? null : parseQueries(completion.text, texts);
    if (!queries) console.error("query_rewrite_failed", "invalid_output");
    return { queries, usage: completion.usage, latencyMs: Date.now() - started };
  } catch (error) {
    console.error("query_rewrite_failed", failureCode(error));
    return { queries: null, usage: null, latencyMs: Date.now() - started };
  } finally { if (timer) clearTimeout(timer); }
}

/**
 * A `system` summary run is one Culpeo asked for itself, to put on a Slack card (lib/slack/summary.ts). It is never
 * dispatched — only `agent` runs are — but the card that said "Summary on its way" has to stop saying it, however
 * the run ended, so every terminal path queues the card's update.
 */
async function slackSummaryEnded(tx: Database, run: AiRunRow): Promise<void> {
  if (run.origin === "system") await recordSlack(tx, run.conversation_id, { change: "summary_ready", runId: run.id });
}

export async function processNextAiRun(db: Database, client: LlmClient): Promise<boolean> {
  const candidates = await db.execute(sql`
    select * from ai_runs where state = 'queued' or (state = 'running' and started_at < clock_timestamp() - interval '90 seconds')
    order by created_at, id limit 1
  `);
  if (!candidates[0]) return false;
  const candidate = candidates[0] as AiRunRow;
  // Whose AI usage the run is in Codefox Admin: the staff member who asked for it, else the one the conversation is
  // assigned to. The agent answering a visitor on an unassigned conversation is nobody's, and sends no id. Only this
  // Culpeo user id leaves for Admin.
  const attributedTo = candidate.actor_user_id
    ?? ((await db.execute(sql`select assignee_id from conversations where id = ${candidate.conversation_id}`))[0]?.assignee_id as string | null | undefined)
    ?? undefined;
  let retrieved: { evidence: KnowledgeEvidence[]; knowledgeRevision: number } = { evidence: [], knowledgeRevision: candidate.knowledge_revision };
  let retrievalAccessChanged = false;
  let rewrite: QueryRewrite | null = null;
  // Retrieval owns its read-only repeatable-read snapshot, outside claim locks.
  // Any query rewrite happens first, outside both: a model call never holds a
  // transaction open.
  if (candidate.state === "queued" && candidate.kind === "reply") {
    try {
      if (candidate.origin === "agent") {
        // The agent's query is built inside the retrieval snapshot: a short
        // follow-up reaches back to the clarifying question it answers. The
        // rewrite covers every message that query may read, keyed by ID, so a
        // newer message the snapshot sees is simply searched as written (and
        // the run is superseded at claim anyway).
        const parts = followUpParts(await agentQueryMessages(db, candidate.conversation_id));
        const sources = parts ? [parts.latest, parts.previousIncoming, parts.agentTurn].filter((m) => m !== undefined) : [];
        rewrite = await rewriteForRetrieval(client, sources.map((m) => m.body.slice(0, 200)), attributedTo);
        const queries = rewrite?.queries;
        const rewritten = queries ? new Map(sources.map((m, index) => [m.id, queries[index]!])) : undefined;
        retrieved = await retrieveKnowledgeForAgent(db, { inboxId: candidate.inbox_id, conversationId: candidate.conversation_id, rewritten });
      } else {
        const latest = await db.execute(sql`select body from messages where conversation_id = ${candidate.conversation_id} and kind = 'incoming' order by created_at desc, id desc limit 1`);
        const actors = await db.execute(sql`select id, email, name, role, status from users where id = ${candidate.actor_user_id}`);
        if (actors[0] && latest[0]) {
          const asked = String(latest[0].body).slice(0, 200);
          rewrite = await rewriteForRetrieval(client, [asked], attributedTo);
          retrieved = await retrieveKnowledge(db, actors[0] as StaffUser, { inboxId: candidate.inbox_id, query: rewrite?.queries?.[0] ?? asked, audience: "external" });
        }
      }
    } catch (error) {
      if (error instanceof AppError && error.code === "resource_not_found") retrievalAccessChanged = true;
      else throw error;
    }
  }
  // Which backend served the run: Codefox Admin's gateway (whose llm_usage row prices it), the only one there is.
  const provider = client.provider === "admin" ? "admin" : "none";
  // The shared adapters replace absent counters with zero. Even a partial
  // usage report cannot distinguish an unreported field from a genuine zero;
  // retain each positive counter and conservatively store unknown otherwise.
  const count = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
  const claim = async (tx: Database) => {
    await lockAiConversation(tx, candidate.conversation_id);
    const rows = await tx.execute(sql`select * from ai_runs where id = ${candidate.id} for update`);
    const run = rows[0] as AiRunRow;
    if (run.state === "running") {
      const expired = await tx.execute(sql`update ai_runs set state = 'failed', reason = 'interrupted', completed_at = clock_timestamp() where id = ${run.id} and started_at < clock_timestamp() - interval '90 seconds' returning id`);
      if (expired.length) await tx.execute(sql`update ai_usage set outcome = 'interrupted' where run_id = ${run.id}`);
      if (expired.length && run.origin === "agent") await dispatchAgentRun(tx, { ...run, state: "failed", reason: "interrupted" }, null, "interrupted");
      if (expired.length) await slackSummaryEnded(tx, run);
      return { handled: expired.length > 0, run: null };
    }
    if (run.state !== "queued") return { handled: false, run: null };
    const offeredCitations: AiCitation[] = retrieved.evidence.map((e) => ({ chunkId: e.id, versionId: e.versionId, title: e.title, versionNumber: e.versionNumber, page: e.page, quote: e.text }));
    const invalid = retrievalAccessChanged ? "access_changed" : retrieved.knowledgeRevision !== run.knowledge_revision ? "knowledge_changed" : await runInvalidReason(tx, { ...run, citations: offeredCitations });
    if (invalid) {
      // Invalid only because newer visitor messages arrived: supersede, audit
      // and requeue instead of handing the conversation off.
      if (run.origin === "agent" && invalid === "conversation_changed" && (await supersededByVisitor(tx, run))) {
        await tx.execute(sql`update ai_runs set state = 'stale', reason = 'superseded', completed_at = clock_timestamp() where id = ${run.id}`);
        await supersedeAgentRun(tx, run);
        return { handled: true, run: null };
      }
      await tx.execute(sql`update ai_runs set state = 'stale', reason = ${invalid}, completed_at = clock_timestamp() where id = ${run.id}`);
      if (run.origin === "agent") await dispatchAgentRun(tx, { ...run, state: "stale", reason: invalid }, null, invalid);
      await slackSummaryEnded(tx, run);
      return { handled: true, run: null };
    }
    if (!client.configured) {
      await tx.execute(sql`update ai_runs set state = 'failed', reason = 'ai_unavailable', completed_at = clock_timestamp() where id = ${run.id}`);
      if (run.origin === "agent") await dispatchAgentRun(tx, { ...run, state: "failed", reason: "ai_unavailable" }, null, "ai_unavailable");
      await slackSummaryEnded(tx, run);
      return { handled: true, run: null };
    }
    // The inbox policy as the prompt and validation see it. clarifyAllowed folds
    // in the one clarification the conversation already used, converseAllowed
    // the conversational replies it has had in a row. With every flag off the
    // prompt and validation are byte-identical to a policy-less run.
    let replyPolicy: ReplyPolicy | undefined;
    if (run.kind === "reply") {
      const policy = await policyRow(tx, run.inbox_id);
      const marks = (await tx.execute(sql`select agent_clarify_used_at is not null as clarified, agent_converse_streak as streak, handled_by from conversations where id = ${run.conversation_id}`))[0];
      replyPolicy = { socialReply: policy.social_reply, clarifyOnce: policy.clarify_once, clarifyAllowed: policy.clarify_once && marks?.clarified !== true,
        // After its own handoff the agent only answers from evidence (or says still-waiting); it does not chat.
        // A staff-requested draft previews what the agent would say, whoever holds the conversation.
        conversational: policy.conversational,
        converseAllowed: policy.conversational && (run.origin !== "agent" || marks?.handled_by === "agent") && Number(marks?.streak ?? 0) < CONVERSE_LIMIT };
    }
    // Without evidence a reply is normally refused without a model call. The
    // policy shapes change that: a greeting carries no evidence but wants the
    // social branch, an ambiguous question is exactly what clarify is for, and
    // a conversational agent says so itself when the sources do not cover it.
    if (run.kind === "reply" && !retrieved.evidence.length && !replyPolicy?.socialReply && !replyPolicy?.clarifyAllowed && !replyPolicy?.converseAllowed) {
      await tx.execute(sql`update ai_runs set state = 'needs_review', reason = 'missing_evidence', completed_at = clock_timestamp() where id = ${run.id}`);
      if (run.origin === "agent") await dispatchAgentRun(tx, { ...run, state: "needs_review", reason: "missing_evidence" }, null, "missing_evidence");
      return { handled: true, run: null };
    }
    const limit = run.kind === "reply" ? 20 : 50;
    const messages = await tx.execute(sql`
      select id, kind, ${bodyForModel} as body from messages where conversation_id = ${run.conversation_id}
      ${run.kind === "reply" ? sql`and kind in ('incoming', 'outgoing')` : sql.empty()}
      order by created_at desc, id desc limit ${limit + 1}
    `);
    const prompt = buildPrompt(run.kind, { messages: (messages.slice(0, limit) as ContextMessage[]).reverse(), evidence: retrieved.evidence, truncated: messages.length > limit }, undefined, replyPolicy);
    await tx.execute(sql`update ai_runs set state = 'running', started_at = clock_timestamp() where id = ${run.id}`);
    await tx.execute(sql`insert into ai_usage (run_id, provider, outcome) values (${run.id}, ${provider}, 'running')`);
    return { handled: true, run, prompt, replyPolicy };
  };
  const claimed = await db.transaction(async (tx) => {
    const result = await claim(tx);
    // A rewrite is a call made even when its run ends here without a reply
    // call (no evidence, stale, handed off): the run's usage row records it,
    // with the run's outcome. A run that went on to its call adds the
    // rewrite to the row when it finalises.
    if (rewrite && !result.run) {
      await tx.execute(sql`
        insert into ai_usage (run_id, provider, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens, latency_ms, outcome)
        select id, ${provider}, ${count(rewrite.usage?.inputTokens)}, ${count(rewrite.usage?.outputTokens)}, ${count(rewrite.usage?.cacheWriteTokens)}, ${count(rewrite.usage?.cacheReadTokens)},
          ${Math.min(2_147_483_647, rewrite.latencyMs)}, coalesce(reason, state) from ai_runs where id = ${candidate.id}
        on conflict (run_id) do nothing`);
    }
    return result;
  });
  if (!claimed.run || !claimed.prompt) return claimed.handled;
  const { run, prompt, replyPolicy } = claimed;
  const started = Date.now();
  let completion: DetailedCompletion | null = null;
  let output: ValidatedOutput | null = null;
  let failure = "provider_failed";
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A rewrite and the reply share the run's one 45-second model budget, so the
  // visitor's wait and the worker's shutdown timing are what they were without it.
  const timeoutMs = 45_000 - Math.min(REWRITE_TIMEOUT_MS, rewrite?.latencyMs ?? 0);
  try {
    completion = await Promise.race([
      client.completeDetailed({ ...prompt.request, timeoutMs, signal: controller.signal, ...(attributedTo ? { externalUserId: attributedTo } : {}) }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { failure = "provider_timeout"; controller.abort(); reject(new Error("provider_timeout")); }, timeoutMs); }),
    ]);
    output = completion.truncated ? { state: "needs_review", body: null, citations: [], messageIds: [], reason: "invalid_output" } : validateOutput(run.kind, completion.text, prompt.context, replyPolicy);
  } catch (error) {
    // Provider text is untrusted and may contain secrets or conversation data: only the code is logged, and the
    // stored reason stays in a closed vocabulary the UI, audit and pilot report read: provider_failed, or one of
    // Codefox Admin's refusals (lib/ai/words.ts), which the UI says in words and links to Admin → AI.
    console.error("ai_run_failed", run.id, failureCode(error));
    if (failure !== "provider_timeout") failure = gatewayRefusal(error) ?? failure;
  } finally { if (timer) clearTimeout(timer); }
  await db.transaction(async (tx) => {
    await lockAiConversation(tx, run.conversation_id);
    const rows = await tx.execute(sql`select * from ai_runs where id = ${run.id} for update`);
    const current = rows[0] as AiRunRow;
    // A terminal proposal still owns the one attempt's eventual usage. Keep
    // dismissal/recovery authoritative while recording the completed call.
    let outcome = current.reason ?? current.state;
    if (current.state === "running") {
      const interrupted = await tx.execute(sql`select started_at < clock_timestamp() - interval '90 seconds' as expired from ai_runs where id = ${run.id}`);
      const invalid = await runInvalidReason(tx, { ...current, citations: output?.citations ?? [] });
      // As at claim: a version that moved only for newer visitor messages
      // supersedes the run and requeues, instead of handing off.
      const superseded = !interrupted[0].expired && current.origin === "agent" && invalid === "conversation_changed" && (await supersededByVisitor(tx, current));
      const state = interrupted[0].expired ? "failed" : invalid ? "stale" : output?.state ?? "failed";
      const reason = interrupted[0].expired ? "interrupted" : superseded ? "superseded" : invalid ?? output?.reason ?? (output ? null : failure);
      await tx.execute(sql`
        update ai_runs set state = ${state}, body = ${output?.body ?? null},
          citations = ${JSON.stringify(output?.citations ?? [])}::jsonb, message_ids = ${JSON.stringify(output?.messageIds ?? [])}::jsonb,
          reason = ${reason}, completed_at = clock_timestamp() where id = ${run.id}
      `);
      outcome = reason ?? state;
      if (current.origin === "agent") {
        if (superseded) await supersedeAgentRun(tx, current);
        else await dispatchAgentRun(tx, { ...current, state, reason, citations: output?.citations ?? [], body: output?.body ?? null }, output, reason, completion?.evaluated === true);
      }
      await slackSummaryEnded(tx, current);
    }
    const usage = completion?.usage;
    // A rewrite's counters join the reply call's; while the reply's are
    // unknown the sum is too. A rewrite that failed adds nothing it cannot
    // know, and its wait is still part of the run's latency.
    const total = (reply: unknown, extra: unknown) => {
      const known = count(reply);
      return known === null ? null : Math.min(2_147_483_647, known + (count(extra) ?? 0));
    };
    await tx.execute(sql`
      update ai_usage set input_tokens = ${total(usage?.inputTokens, rewrite?.usage?.inputTokens)}, output_tokens = ${total(usage?.outputTokens, rewrite?.usage?.outputTokens)},
        cache_write_tokens = ${total(usage?.cacheWriteTokens, rewrite?.usage?.cacheWriteTokens)}, cache_read_tokens = ${total(usage?.cacheReadTokens, rewrite?.usage?.cacheReadTokens)},
        latency_ms = ${Math.min(2_147_483_647, Date.now() - started + (rewrite?.latencyMs ?? 0))}, outcome = ${outcome} where run_id = ${run.id}
    `);
  });
  return true;
}
