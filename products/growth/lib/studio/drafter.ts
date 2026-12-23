import type { Refused } from "@/lib/access/manage";
import { AI_WORDS, aiNotReady, AiError, llmClient } from "@/lib/ai/client";
import type { Env } from "@/lib/config/env";
import { ANSWER_SCHEMA, GUARD_WORDS, guardBlock, guardBlocks, guardBlogPost, type GuardedBlogPost, guardDraft, guardFit, guardPage, guardPageWords, guardPost, guardReply, type GuardedBlock, type GuardedDraft, type GuardedPage, type GuardedPost, type HelperRefusal, type PlacedQuote } from "./guard";
import type { DraftPayload, HelperPayload } from "./prompt";
import type { EmailDocument } from "@/lib/design/document";
import type { PageBlock } from "@/lib/pages/document";
import type { AccountForRender } from "@/lib/social/render";
import { HELPER_REFUSE } from "./words";
import { guardTranslation, TRANSLATE_SCHEMA, translationPrompt, type GuardedTranslation, type TranslateSource } from "./translate-guard";

/**
 * The model is given no tools and its answer has no field that could reach anyone; the guard reads it before anyone
 * sees it. Only this file, `./subjects.ts` and `./images.ts` may import the model's client.
 */

export interface DraftUsage {
  model: string;
  tier: "best" | "fast";
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  cost_micro_usd?: number;
}

export interface DraftOptions {
  env?: Env;
  fetchImpl?: typeof fetch;
  /**
   * The same ask sent again carries the same id, and Admin answers it from what it already did instead of billing it
   * twice.
   */
  requestId?: string;
  /**
   * The caller will send this ask again under the same id, so Admin is asked to keep the answer, briefly, for that
   * repeat alone. Without it Admin keeps nothing.
   */
  keepForRepeat?: boolean;
}

/**
 * Admin's MCP gateway waits 120 s for create_studio_draft, Growth's own screens 120 s (nginx), and reading material
 * takes at most 20 s first, so the model has 90.
 */
export const DRAFT_TIMEOUT_MS = 90_000;

/** Admin's MCP gateway gives `draft_email` its ordinary 55 s, so the model has 50. */
export const BLOCKS_TIMEOUT_MS = 50_000;


/** The outcome is not known: the same ask may be sent again as it is. */
export type UnknownOutcome = { error: string; unknown: true };

/** A refusal before any model call: the caller gives back the place it took under its cap. */
export type NotAsked = { error: string; notAsked: true };

/**
 * Only this side's own deadline (a timeout with no HTTP status) or a dropped connection. Admin's own answers are
 * definite: a 504 means it keeps nothing, and a 409 `duplicate_request` that the first ask under that id ended, so
 * the caller starts a new ask.
 */
export function outcomeUnknown(err: unknown): boolean {
  return !(err instanceof AiError) || (err.kind === "timeout" && err.status === undefined);
}

interface AskAs {
  tier: "best" | "fast";
  maxTokens: number;
  temperature: number;
  timeoutMs: number;
  schema: (typeof ANSWER_SCHEMA)[keyof typeof ANSWER_SCHEMA] | typeof TRANSLATE_SCHEMA;
}

export const ASK_AS = {
  draft: { tier: "best", maxTokens: 4000, temperature: 0.4, timeoutMs: DRAFT_TIMEOUT_MS, schema: ANSWER_SCHEMA.draft },
  blocks: { tier: "best", maxTokens: 3000, temperature: 0.4, timeoutMs: BLOCKS_TIMEOUT_MS, schema: ANSWER_SCHEMA.blocks },
  post: { tier: "best", maxTokens: 1500, temperature: 0.5, timeoutMs: 60_000, schema: ANSWER_SCHEMA.post },
  page: { tier: "best", maxTokens: 6000, temperature: 0.4, timeoutMs: DRAFT_TIMEOUT_MS, schema: ANSWER_SCHEMA.page },
  block: { tier: "best", maxTokens: 1200, temperature: 0.4, timeoutMs: 45_000, schema: ANSWER_SCHEMA.block },
  blog_post: { tier: "best", maxTokens: 6000, temperature: 0.4, timeoutMs: DRAFT_TIMEOUT_MS, schema: ANSWER_SCHEMA.blog_post },
  fit: { tier: "fast", maxTokens: 800, temperature: 0.3, timeoutMs: 30_000, schema: ANSWER_SCHEMA.fit },
  page_words: { tier: "fast", maxTokens: 800, temperature: 0.3, timeoutMs: 30_000, schema: ANSWER_SCHEMA.page_words },
  reply: { tier: "best", maxTokens: 800, temperature: 0.4, timeoutMs: BLOCKS_TIMEOUT_MS, schema: ANSWER_SCHEMA.reply },
  translate: { tier: "fast", maxTokens: 16_000, temperature: 0.2, timeoutMs: DRAFT_TIMEOUT_MS, schema: TRANSLATE_SCHEMA },
  outreach_line: { tier: "best", maxTokens: 400, temperature: 0.5, timeoutMs: 30_000, schema: ANSWER_SCHEMA.outreach_line },
  reply_sort: { tier: "fast", maxTokens: 100, temperature: 0, timeoutMs: 30_000, schema: ANSWER_SCHEMA.reply_sort },
} as const satisfies Record<string, AskAs>;

/**
 * The model's raw answer, for outreach's own guard (`lib/outbound/ai/`) to read before anyone sees it. Outreach never
 * imports the model's client.
 */
export async function askForOutreach(kind: "outreach_line" | "reply_sort" | "reply", payload: { system: string; user: string }, asker: { id: string }, opts: DraftOptions = {}): Promise<Refused | UnknownOutcome | NotAsked | { text: string; usage: DraftUsage }> {
  return ask(payload, asker, opts, ASK_AS[kind]);
}

async function ask(payload: { system: string; user: string }, asker: { id: string }, opts: DraftOptions, as: AskAs): Promise<Refused | UnknownOutcome | NotAsked | { text: string; usage: DraftUsage }> {
  const notReady = await aiNotReady(as.tier, opts);
  if (notReady) return { error: AI_WORDS[notReady], notAsked: true };
  try {
    const done = await llmClient(asker, { ...opts, timeoutMs: as.timeoutMs }).completeDetailed({
      tier: as.tier,
      system: payload.system,
      user: payload.user,
      maxTokens: as.maxTokens,
      schema: as.schema,
      temperature: as.temperature,
      ...(opts.requestId ? { requestId: opts.requestId } : {}),
      ...(opts.requestId && opts.keepForRepeat ? { keepForRepeat: true } : {}),
    });
    if (done.truncated) return { error: GUARD_WORDS.cutOff };
    const cost = done.costMicroUsd;
    return {
      text: done.text,
      usage: { model: done.model, tier: as.tier, input_tokens: done.usage.inputTokens, output_tokens: done.usage.outputTokens, latency_ms: done.latencyMs, ...(typeof cost === "number" ? { cost_micro_usd: cost } : {}) },
    };
  } catch (err) {
    if (err instanceof AiError && (err.kind === "rate_limit" || err.status === 429)) return { error: AI_WORDS.limit };
    if (err instanceof AiError && err.kind === "output_truncated") return { error: GUARD_WORDS.cutOff };
    if (err instanceof AiError && (err.kind === "schema_parse_failed" || err.kind === "empty_response")) return { error: GUARD_WORDS.malformed };
    console.warn("[ai] studio draft failed:", err instanceof Error ? err.message : "unknown");
    if (outcomeUnknown(err)) return { error: AI_WORDS.failed, unknown: true };
    return { error: AI_WORDS.failed };
  }
}

export async function draftWith(payload: DraftPayload & { shape: "draft" }, asker: { id: string }, opts: DraftOptions = {}): Promise<Refused | UnknownOutcome | NotAsked | (GuardedDraft & { usage: DraftUsage })> {
  const answered = await ask(payload, asker, opts, ASK_AS.draft);
  if ("error" in answered) return answered;
  const guarded = guardDraft(answered.text, payload);
  if ("error" in guarded) return guarded;
  return { ...guarded, usage: answered.usage };
}

/** The translation guard refuses anything but changed words. */
export async function translateWith(source: TranslateSource, from: string, to: string, voice: { tone: string; avoidWords: readonly string[] } | null, asker: { id: string }, opts: DraftOptions = {}): Promise<Drafted<GuardedTranslation>> {
  const answered = await ask(translationPrompt(source, from, to, voice), asker, opts, ASK_AS.translate);
  if ("error" in answered) return answered;
  const guarded = guardTranslation(answered.text, source);
  if ("error" in guarded) return guarded;
  return { ...guarded, usage: answered.usage };
}

export async function blocksWith(payload: DraftPayload & { shape: "blocks" }, asker: { id: string }, opts: DraftOptions = {}): Promise<Refused | NotAsked | { document: EmailDocument; notes: string[] }> {
  const answered = await ask(payload, asker, opts, ASK_AS.blocks);
  if ("error" in answered) return answered;
  return guardBlocks(answered.text, payload);
}

type Drafted<G> = Refused | UnknownOutcome | NotAsked | (G & { usage: DraftUsage });

export async function draftPostWith(payload: DraftPayload & { shape: "post" }, asker: { id: string }, accounts: readonly AccountForRender[], opts: DraftOptions = {}): Promise<Drafted<GuardedPost>> {
  const answered = await ask(payload, asker, opts, ASK_AS.post);
  if ("error" in answered) return answered;
  const guarded = guardPost(answered.text, payload, accounts);
  return "error" in guarded ? guarded : { ...guarded, usage: answered.usage };
}

export async function draftPageWith(payload: DraftPayload & { shape: "page" }, asker: { id: string }, ctx: { formId: string | null; quotes: readonly PlacedQuote[] }, opts: DraftOptions = {}): Promise<Drafted<GuardedPage>> {
  const answered = await ask(payload, asker, opts, ASK_AS.page);
  if ("error" in answered) return answered;
  const guarded = guardPage(answered.text, payload, ctx);
  return "error" in guarded ? guarded : { ...guarded, usage: answered.usage };
}

export async function draftBlockWith(payload: DraftPayload & { shape: "block" }, asker: { id: string }, current: PageBlock, opts: DraftOptions = {}): Promise<Drafted<GuardedBlock>> {
  const answered = await ask(payload, asker, opts, ASK_AS.block);
  if ("error" in answered) return answered;
  const guarded = guardBlock(answered.text, payload, current);
  return "error" in guarded ? guarded : { ...guarded, usage: answered.usage };
}

export async function draftBlogPostWith(payload: DraftPayload & { shape: "blog_post" }, asker: { id: string }, ctx: { quotes: readonly PlacedQuote[] }, opts: DraftOptions = {}): Promise<Drafted<GuardedBlogPost>> {
  const answered = await ask(payload, asker, opts, ASK_AS.blog_post);
  if ("error" in answered) return answered;
  const guarded = guardBlogPost(answered.text, payload, ctx);
  return "error" in guarded ? guarded : { ...guarded, usage: answered.usage };
}

const helperWords = (why: HelperRefusal, kind: "fit" | "page_words") => (why === "malformed" ? HELPER_REFUSE.malformed : why === "long" ? HELPER_REFUSE.stillLong : kind === "fit" ? HELPER_REFUSE.changed : HELPER_REFUSE.none);

/**
 * A helper keeps nothing and reads only what is on the screen it was pressed on. An answer that fails its guard is
 * refused whole.
 */
export async function fitWith(payload: HelperPayload & { kind: "fit" }, asker: { id: string }, account: AccountForRender, opts: DraftOptions = {}): Promise<Refused | UnknownOutcome | NotAsked | { text: string; count: number; limit: number; usage: DraftUsage }> {
  const answered = await ask(payload, asker, opts, ASK_AS.fit);
  if ("error" in answered) return answered;
  const guarded = guardFit(answered.text, payload, account);
  return "refused" in guarded ? { error: helperWords(guarded.refused, "fit") } : { ...guarded, usage: answered.usage };
}

export async function pageWordsWith(payload: HelperPayload & { kind: "page_words" }, asker: { id: string }, opts: DraftOptions = {}): Promise<Refused | UnknownOutcome | NotAsked | { pairs: Array<{ title: string; description: string }>; usage: DraftUsage }> {
  const answered = await ask(payload, asker, opts, ASK_AS.page_words);
  if ("error" in answered) return answered;
  const guarded = guardPageWords(answered.text, payload);
  return "refused" in guarded ? { error: helperWords(guarded.refused, "page_words") } : { ...guarded, usage: answered.usage };
}

/**
 * Nothing is saved or sent here. The caller's request id goes to Admin so a repeat is answered from what it already
 * did.
 */
export async function askReply(payload: DraftPayload & { shape: "reply" }, asker: { id: string }, opts: DraftOptions = {}): Promise<Refused | UnknownOutcome | NotAsked | { text: string; notes: string[]; usage: DraftUsage }> {
  const answered = await ask(payload, asker, opts, ASK_AS.reply);
  if ("error" in answered) {
    if (answered.error === GUARD_WORDS.cutOff) return { ...answered, error: GUARD_WORDS.reply.cutOff };
    if (answered.error === GUARD_WORDS.malformed) return { ...answered, error: GUARD_WORDS.reply.malformed };
    return answered;
  }
  const guarded = guardReply(answered.text, payload);
  if ("error" in guarded) return guarded;
  return { ...guarded, usage: answered.usage };
}
