import { and, desc, eq, sql } from "drizzle-orm";
import type { JobRow } from "@codefox/shared/jobs/outbox.ts";
import { db } from "@/lib/db/client";
import { aiUsage, callAi, callAnalyses, transcripts } from "@/lib/db/schema/ai";
import { interactions } from "@/lib/db/schema/engine";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import { newId } from "@/lib/ids";
import { callOutcomeSet } from "@/lib/campaigns/outcome-sets";
import { bargeSpansFor } from "@/lib/calls/transcript";
import type { OutcomeSetRecord } from "@/lib/campaigns/builtin";
import { judge } from "./facts";
import { AiJobError } from "./jobs";
import type { LlmClient } from "@codefox/shared/ai/client.ts";
import { readAiPolicy } from "./policy";
import { llmFailureCode, lowConfidenceLanguage, PROMPT_VERSION, readSummary, SUMMARY_MAX_TOKENS, summarySchema, systemPrompt,
  transcriptMessage, type Summary } from "./summary";
import { gatewayPreflight, SUMMARY_ROUTE, SUMMARY_TIER, type GatewayState } from "./gateway";
import { aiAttributionUser } from "./attribution";

/**
 * `ai.analyze` (plan 05 A2): one committed transcript revision to the Codefox Admin AI gateway on Cape's `best` tier,
 * and back as a summary, an outcome hint from the call's own set, a follow-up and flags — or a named failure. Queued by
 * the transcript's own commit when the tenant's policy summarises (`./commit.ts`).
 *
 * Which model answers is Codefox Admin's choice (Admin → Usage's routing for `cape`/`best`, changed there with no deploy;
 * product owner). Cape names no model, pins none, and never fails because the answer came from a model it
 * did not expect: it records the model the gateway says answered, on `call_analyses.model` and in `ai_usage`, so every
 * summary says what wrote it. Admin prices the request and holds Cape's limits; Cape keeps no prices or budget.
 * While Admin isn't connected there is no summary client (the suite's one AI rule, `./mode.ts`).
 *
 *  1. The ownership generation must still be the job's and the call still `analysing` (`06` r2 [M3]).
 *  2. Codefox Admin must be connected (`./llm.ts`; `llm_unconfigured` without it), and Admin must not already say it
 *     would refuse: Cape
 *     switched off there, a limit reached, no model routed to Cape's tier, no key for the model it routes to, the
 *     signature refused — each ends the job as itself (`gateway_*`, terminal) before the transcript is sent.
 *  3. Judged again immediately before the send (review 7b C1) — the same `eligibility()` the import ran.
 *  4. The transcript is redacted again, fenced as untrusted data, after a system prompt that holds no word of the call
 *     (`./summary.ts`); effort `low` (Admin passes it only to a model that takes it), the schema in the request.
 *  5. The answer is recorded the moment it arrives, read against the contract (an outcome outside the set is
 *     `unknown`), and committed only if the generation is unchanged, the transcript is still the segment's latest
 *     revision, and its audio still exists.
 *
 * Failures: Admin not connected `llm_unconfigured`, a refusal or a 4xx `llm_refused`, an answer cut off at its token
 * limit `llm_truncated` (all terminal); a 429, 5xx, timeout or dropped connection `llm_down` and an answer off-contract
 * `llm_invalid` (retried). There is no fallback model.
 */
export interface AnalyzeDeps {
  /** The summary client (`./llm.ts`): Admin's gateway; null while Admin isn't connected. */
  llm: LlmClient | null;
  /** The Codefox Admin gateway's answer (`./gateway.ts`, cached): why it would refuse, before anything is sent. */
  gateway?: () => Promise<GatewayState | null>;
}

/** What `ai_usage.model` says of an answer that named no model (review 7c M-2). */
const UNNAMED_MODEL = "(unnamed)";

/** A failed request as the job's error (`./summary.ts` `llmFailureCode` decides which). */
const llmFailure = (error: unknown, aborted: boolean) => { const f = llmFailureCode(error, aborted); return new AiJobError(f.code, f.retryable, f.detail); };

/** The call may not go (now): excluded with its reason, its generation bumped, an event with the reason only. */
async function exclude(owner: EngineLease, segmentId: string, generation: number, reason: string) {
  await decide(owner, async d => {
    const [row] = await d.tx.select().from(callAi).where(eq(callAi.segmentId, segmentId)).for("update");
    if (!row || row.ownershipGeneration !== generation || row.state !== "analysing") return;
    await d.tx.update(callAi).set({ state: "excluded", excludedReason: reason, ownershipGeneration: generation + 1, updatedAt: new Date() })
      .where(eq(callAi.segmentId, segmentId));
    await d.event("ai.excluded", { segmentId, reason, ownershipGeneration: generation, step: "analyze" },
      { tenantId: row.tenantId, clientId: row.clientId, interactionId: row.interactionId });
  });
}

export interface AnalysisCommit {
  segmentId: string; generation: number; transcriptId: string; revision: number; route: string; model: string; outcomeSet: OutcomeSetRecord; summary: Summary;
}

/**
 * One leased decision: kept only if the generation is the job's, the call still `analysing`, the transcript still the
 * segment's latest live revision, and its audio not deleted (D18; the segment row shared, as retention takes it for
 * update). `call_ai` goes to `ready`; `analysis.ready` carries ids and the prompt version — never a word of the summary.
 */
export async function commitAnalysis(owner: EngineLease, c: AnalysisCommit): Promise<"committed" | "stale"> {
  return decide(owner, async d => {
    const [row] = await d.tx.select().from(callAi).where(eq(callAi.segmentId, c.segmentId)).for("update");
    if (!row || row.ownershipGeneration !== c.generation || row.state !== "analysing") return "stale" as const;
    const [segment] = await d.tx.execute<{ deleted: boolean }>(sql`SELECT deleted_at IS NOT NULL AS deleted FROM recording_segments
      WHERE id = ${c.segmentId} FOR SHARE`);
    const [latest] = await d.tx.select({ id: transcripts.id, deletedAt: transcripts.deletedAt }).from(transcripts)
      .where(eq(transcripts.segmentId, c.segmentId)).orderBy(desc(transcripts.revision)).limit(1);
    if (segment?.deleted || latest?.id !== c.transcriptId || latest.deletedAt) return "stale" as const;
    const id = newId("ana");
    await d.tx.insert(callAnalyses).values({ id, segmentId: c.segmentId, interactionId: row.interactionId, tenantId: row.tenantId, clientId: row.clientId,
      transcriptId: c.transcriptId, transcriptRevision: c.revision, ownershipGeneration: c.generation, llmRoute: c.route, model: c.model,
      promptVersion: PROMPT_VERSION, outcomeSet: c.outcomeSet.logName, summary: c.summary.summary,
      suggestedOutcome: c.summary.suggestedOutcome, outcomeConfidence: c.summary.outcomeConfidence === null ? null : c.summary.outcomeConfidence.toFixed(3),
      followUp: c.summary.followUp, flags: c.summary.flags });
    await d.tx.update(callAi).set({ state: "ready", updatedAt: new Date() }).where(eq(callAi.segmentId, c.segmentId));
    await d.event("analysis.ready", { segmentId: c.segmentId, analysisId: id, transcriptId: c.transcriptId, revision: c.revision, route: c.route,
      model: c.model, promptVersion: PROMPT_VERSION, outcomeSet: c.outcomeSet.logName, ownershipGeneration: c.generation },
      { tenantId: row.tenantId, clientId: row.clientId, interactionId: row.interactionId });
    return "committed" as const;
  });
}

export function analyzeHandler(owner: EngineLease, deps: AnalyzeDeps) {
  return async (job: JobRow, signal: AbortSignal): Promise<void> => {
    const segmentId = String(job.payload.segmentId), generation = Number(job.payload.ownershipGeneration);
    const transcriptId = String(job.payload.transcriptId);
    const [row] = await db.select().from(callAi).where(eq(callAi.segmentId, segmentId));
    if (!row || row.ownershipGeneration !== generation || row.state !== "analysing") return; // someone else's now
    const policy = await readAiPolicy(db, row.tenantId);
    if (!policy?.summarise) return; // switched off: the policy's save already moved the call on
    const client = deps.llm;
    if (!client) throw new AiJobError("llm_unconfigured", false, "no summary client: Cape is not connected to Codefox Admin's AI gateway (CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET)");
    const route = SUMMARY_ROUTE;
    // 2. A refusal the gateway has already said it would give ends the job here, before the transcript is sent.
    const gw = await deps.gateway?.() ?? null;
    const preflight = gw && gatewayPreflight(gw, "summary");
    if (preflight && !preflight.ok) throw new AiJobError(preflight.code, false, preflight.detail);

    const [t] = await db.select().from(transcripts).where(and(eq(transcripts.id, transcriptId), eq(transcripts.segmentId, segmentId)));
    if (!t || t.deletedAt || !t.channels) return; // gone (retention) — the retention decision already moved the call on
    const [call] = await db.select({ direction: interactions.direction }).from(interactions).where(eq(interactions.id, row.interactionId));
    // The call's own set (plan 03 P7: a campaign call's, in the version it was dialled under), so the hint is one its wrap-up takes.
    const set = await callOutcomeSet(db, { id: row.interactionId, direction: call?.direction ?? "inbound" });
    // 5e review M7: when a lead could be heard on the agent's lane — said in the transcript turn, never who she was.
    const [segment] = await db.execute<{ duration_ms: number | null }>(sql`SELECT duration_ms FROM recording_segments WHERE id = ${segmentId}`);
    const barges = segment?.duration_ms ? await bargeSpansFor(row.interactionId, segmentId, segment.duration_ms) : [];
    const system = systemPrompt(set), { user } = transcriptMessage(t.channels, barges);
    // 3. Judged again, immediately before the send.
    const [fresh] = await db.select({ generation: callAi.ownershipGeneration, state: callAi.state }).from(callAi).where(eq(callAi.segmentId, segmentId));
    if (fresh?.generation !== generation || fresh.state !== "analysing") return;
    const judged = await judge(db, segmentId);
    if (!judged) return;
    if (!judged.verdict.eligible) { await exclude(owner, segmentId, generation, judged.verdict.reason); return; }

    // 4. The request, on Cape's tier: no model named; Admin's routing chooses it.
    const externalUserId = await aiAttributionUser(db, row.tenantId, row.interactionId) ?? undefined;
    let answer;
    try {
      // The user id is the gateway's attribution, never the vendor's. Effort `low`: Admin passes it only to a model that takes it.
      answer = await client.completeDetailed({ system, user, maxTokens: SUMMARY_MAX_TOKENS, tier: SUMMARY_TIER,
        effort: "low", signal, externalUserId, schema: { name: "call_summary", schema: summarySchema(set) } });
    } catch (error) { throw llmFailure(error, signal.aborted); }
    // 5. What answered, recorded at once (Admin prices it): an answer naming no model
    //    is put down as unnamed, never guessed.
    const model = answer.model || UNNAMED_MODEL;
    await db.insert(aiUsage).values({ tenantId: row.tenantId, interactionId: row.interactionId, segmentId, jobId: job.id, kind: "llm", route,
      model, inputTokens: answer.usage.inputTokens, outputTokens: answer.usage.outputTokens });
    // Review 7c M-3: stopped at its token limit — the same request stops there again, so it ends here, recorded once.
    if (answer.truncated) throw new AiJobError("llm_truncated", false, `stopped at max_tokens (${SUMMARY_MAX_TOKENS})`);
    let summary: Summary;
    try { summary = readSummary(answer.text, set, { lowConfidenceLanguage: lowConfidenceLanguage(t.languageSpans, policy.languages) }); }
    catch (error) { throw llmFailure(error, false); }
    const committed = await commitAnalysis(owner, { segmentId, generation, transcriptId, revision: t.revision, route, model,
      outcomeSet: set, summary });
    if (committed === "stale") console.log(`Cape AI: ${segmentId}'s summary was discarded: the call changed hands, was transcribed again, or its audio was deleted`);
  };
}
