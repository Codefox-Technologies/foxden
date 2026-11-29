/**
 * Per-model USD pricing for the LLM gateway's usage meter, and the one table
 * that says which vendor serves which model. Pure, zero I/O — no env, no
 * database, no network — so every rate and every rounding rule is
 * unit-testable on its own.
 *
 * **Everything is integer micro-USD (1,000,000 = $1), and all arithmetic is
 * BigInt.** A currency computation done in JS `number` is a float computation
 * whether or not anyone calls it one, and `0.1 * 3_000_000` really does not
 * equal `300000` in IEEE-754. Every rate below is stored as a whole number of
 * micro-USD per million tokens (Mtok), and every multiplication/division
 * happens in BigInt before the single, final conversion back to `number` — a
 * conversion safe here only because a real invoice-scale cost never
 * approaches `Number.MAX_SAFE_INTEGER` micro-USD (9 × 10^9 dollars).
 *
 * **This table is also the routing allowlist.** `policy.ts` refuses to save a
 * model that is not here, and the console's routing editor only offers these —
 * so adding a vendor's model is one entry, and an unpriced model can never be
 * configured by accident.
 *
 * **Rates are hand-maintained and there is no automated feed.** Whoever
 * changes a vendor's published pricing edits `MODELS` in the same change, and
 * `pricing.test.ts` pins the current numbers so a stale table fails CI the day
 * somebody forgets. Two consequences worth stating plainly:
 *
 *  - `claude-sonnet-5`'s $2/$10 launched as introductory pricing due to rise
 *    to $3/$15 on 2026-09-01, but Anthropic has since made $2/$10 the
 *    standard price and cancelled the increase (pricing page note
 *    "claude-sonnet-5-introductory-pricing", verified 2026-08-14) — the
 *    hand-edit previously documented for that date is no longer due.
 *  - `claude-sonnet-5-5` and `claude-haiku-5-5` were entered on 2026-10-21
 *    from platform.claude.com/docs/en/about-claude/pricing and each model's
 *    overview page, verified that day. Haiku 5.5 is the first model here
 *    priced by prompt length — see `longPrompt` on `ModelSpec`.
 *  - **The non-Anthropic rates were entered on 2026-08-14 from published list
 *    prices and have NOT been reconciled against an invoice.** They are good
 *    enough to rank models by cost and to drive the monthly ceiling roughly;
 *    verify a vendor's page before you trust a spend cap set against it. A
 *    model whose rate is genuinely unknown belongs here with `rate: null` —
 *    routable, and recorded as unpriced spend (the dashboard's "unpriced
 *    calls" stat exists for exactly that) rather than silently costed wrong.
 */

import { SPEECH_MODEL_VOICES } from "@codefox/shared/ai/speech-voices.ts";
import type { ProviderId } from "./providers";

/** A model unknown to this table prices as `null`, never `0` — see `priceUsage`. */
interface ModelRate {
  inputMicroUsdPerMtok: bigint;
  outputMicroUsdPerMtok: bigint;
}

/**
 * What a model costs and who serves it.
 *
 * `rate: null` means routable but unpriced — see the module doc. `provider`
 * is what `service.ts` dispatches on, so a model is never reachable without a
 * vendor to reach it at.
 */
export interface ModelSpec {
  provider: ProviderId;
  rate: ModelRate | null;
  /**
   * A second, higher rate for a long prompt, as Anthropic prices Claude Haiku
   * 5.5. A call whose prompt exceeds `overInputTokens` pays this rate for its
   * input AND its output, with the same cache multipliers. The prompt counts
   * uncached input plus cache reads plus cache writes, because that is how the
   * vendor counts it. Read only when `rate` is set.
   */
  longPrompt?: { overInputTokens: number; rate: ModelRate };
  /**
   * Cache tokens are priced as multiples of the input rate. Anthropic
   * publishes 1.25x write / 0.1x read; a vendor that reports no cache tokens
   * at all makes these moot (0 tokens times any rate is 0), which is why the
   * default is safe for every OpenAI-dialect vendor here.
   */
  cacheWriteMultiplier?: readonly [bigint, bigint];
  cacheReadMultiplier?: readonly [bigint, bigint];
}

const MODELS: Record<string, ModelSpec> = {
  "claude-fable-5": {
    provider: "anthropic",
    rate: { inputMicroUsdPerMtok: 10_000_000n, outputMicroUsdPerMtok: 50_000_000n },
  },
  // Cache reads are $0.20/Mtok on Opus 5.5 (0.05x input), not the 0.1x default.
  "claude-opus-5-5": {
    provider: "anthropic",
    rate: { inputMicroUsdPerMtok: 4_000_000n, outputMicroUsdPerMtok: 20_000_000n },
    cacheReadMultiplier: [1n, 20n],
  },
  "claude-opus-5": {
    provider: "anthropic",
    rate: { inputMicroUsdPerMtok: 5_000_000n, outputMicroUsdPerMtok: 25_000_000n },
  },
  "claude-opus-4-8": {
    provider: "anthropic",
    rate: { inputMicroUsdPerMtok: 5_000_000n, outputMicroUsdPerMtok: 25_000_000n },
  },
  // Cache reads are $0.10/Mtok on Sonnet 5.5 (0.05x input, as on Opus 5.5),
  // not the 0.1x default. Same $2/$10 as Sonnet 5.
  "claude-sonnet-5-5": {
    provider: "anthropic",
    rate: { inputMicroUsdPerMtok: 2_000_000n, outputMicroUsdPerMtok: 10_000_000n },
    cacheReadMultiplier: [1n, 20n],
  },
  // Launched as introductory pricing, since made standard — see the module doc.
  "claude-sonnet-5": {
    provider: "anthropic",
    rate: { inputMicroUsdPerMtok: 2_000_000n, outputMicroUsdPerMtok: 10_000_000n },
  },
  // Priced by prompt length: $0.10/$0.50 up to 100,000 prompt tokens,
  // $0.50/$2.50 over it. Cache writes are 1.25x and reads 0.1x input in both
  // tiers, so the default multipliers hold.
  "claude-haiku-5-5": {
    provider: "anthropic",
    rate: { inputMicroUsdPerMtok: 100_000n, outputMicroUsdPerMtok: 500_000n },
    longPrompt: {
      overInputTokens: 100_000,
      rate: { inputMicroUsdPerMtok: 500_000n, outputMicroUsdPerMtok: 2_500_000n },
    },
  },
  "claude-haiku-4-5": {
    provider: "anthropic",
    rate: { inputMicroUsdPerMtok: 1_000_000n, outputMicroUsdPerMtok: 5_000_000n },
  },

  "gemini-2.5-pro": {
    provider: "google",
    rate: { inputMicroUsdPerMtok: 1_250_000n, outputMicroUsdPerMtok: 10_000_000n },
  },
  "gemini-2.5-flash": {
    provider: "google",
    rate: { inputMicroUsdPerMtok: 300_000n, outputMicroUsdPerMtok: 2_500_000n },
  },

  "grok-4": {
    provider: "xai",
    rate: { inputMicroUsdPerMtok: 3_000_000n, outputMicroUsdPerMtok: 15_000_000n },
  },
  "grok-3-mini": {
    provider: "xai",
    rate: { inputMicroUsdPerMtok: 300_000n, outputMicroUsdPerMtok: 500_000n },
  },

  // ── DeepSeek ──────────────────────────────────────────────────────────────
  // DeepSeek prices a cache HIT far below a fresh input token and charges
  // nothing extra to write one, which is a different shape from Anthropic's —
  // hence the explicit multipliers rather than the inherited default.
  "deepseek-chat": {
    provider: "deepseek",
    rate: { inputMicroUsdPerMtok: 270_000n, outputMicroUsdPerMtok: 1_100_000n },
    cacheWriteMultiplier: [1n, 1n],
    cacheReadMultiplier: [7n, 27n],
  },
  "deepseek-reasoner": {
    provider: "deepseek",
    rate: { inputMicroUsdPerMtok: 550_000n, outputMicroUsdPerMtok: 2_190_000n },
    cacheWriteMultiplier: [1n, 1n],
    cacheReadMultiplier: [1n, 4n],
  },

  "kimi-k2-0905-preview": {
    provider: "moonshot",
    rate: { inputMicroUsdPerMtok: 600_000n, outputMicroUsdPerMtok: 2_500_000n },
  },

  // ── OpenRouter (aggregator) ───────────────────────────────────────────────
  // `rate: null` on purpose, and the only models in this table without one.
  // OpenRouter's prices are its upstreams', and they move without notice — a
  // local copy would be wrong quietly. These meter from the cost OpenRouter
  // reports on the response itself (`providers.ts`, `reportsCost`), which is
  // the number that actually appears on the invoice.
  //
  // Model ids are `vendor/model` here, which is also what keeps them from
  // colliding with the same model reached directly: `anthropic/claude-sonnet-4`
  // through OpenRouter and `claude-sonnet-5` direct are two different rows,
  // two different bills, and two different vendors on the usage page.
  "openrouter/auto": { provider: "openrouter", rate: null },
  "anthropic/claude-sonnet-4": { provider: "openrouter", rate: null },
  "openai/gpt-4o": { provider: "openrouter", rate: null },
  "meta-llama/llama-3.3-70b-instruct": { provider: "openrouter", rate: null },
  "qwen/qwen-2.5-72b-instruct": { provider: "openrouter", rate: null },

  "llama-3.3-70b-versatile": {
    provider: "groq",
    rate: { inputMicroUsdPerMtok: 590_000n, outputMicroUsdPerMtok: 790_000n },
  },
  "moonshotai/kimi-k2-instruct": {
    provider: "groq",
    rate: { inputMicroUsdPerMtok: 1_000_000n, outputMicroUsdPerMtok: 3_000_000n },
  },

  // ── TypeSafe (Jev, a System One classifier) ───────────────────────────────
  // A classifier, not a chat model: only the `decide` tier may route here
  // (`policy.ts`). Bills input only — $0.042/Mtok is 42,000 micro-USD, a whole
  // number in this unit, and output is free (docs.typesafe.ai, entered
  // 2026-09-29, not reconciled against an invoice). The id is pinned to a
  // version: a new Jev is a new row, never a silent upgrade under the old one.
  "jev-1.13.0": {
    provider: "typesafe",
    rate: { inputMicroUsdPerMtok: 42_000n, outputMicroUsdPerMtok: 0n },
  },
};

/** One million tokens — the unit every rate above is quoted per. */
const MTOK = 1_000_000n;

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
}

export interface PricedCost {
  costMicroUsd: number;
  inputRateMicroUsdPerMtok: number;
  outputRateMicroUsdPerMtok: number;
  cacheWriteRateMicroUsdPerMtok: number;
  cacheReadRateMicroUsdPerMtok: number;
}

/**
 * Cache-write and cache-read rates are derived from the input rate, never
 * priced independently — the default multipliers match Anthropic's published
 * 1.25x write / 0.1x read, and a model whose vendor prices caching differently
 * overrides them in its own entry (see `deepseek-chat`).
 *
 * Every division rounds toward zero, which is the conservative direction for a
 * number the caller adds into a bill rather than subtracts from one.
 */
const DEFAULT_CACHE_WRITE: readonly [bigint, bigint] = [5n, 4n]; // 1.25x input
const DEFAULT_CACHE_READ: readonly [bigint, bigint] = [1n, 10n]; // 0.1x input

function scale(rate: bigint, [numerator, denominator]: readonly [bigint, bigint]): bigint {
  return (rate * numerator) / denominator;
}

function assertNonNegativeInteger(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${field} must be a non-negative integer token count, got ${value}`);
  }
}

/**
 * Price one call's token usage against `model`'s current rate, or `null` when
 * the model is unknown to this table OR known but deliberately unpriced.
 *
 * `null`, never `0`: a model with no rate is a pricing gap, not a free call,
 * and the caller (`usage.ts`) stores `null` verbatim so the dashboard's
 * "unpriced calls" stat can surface it instead of a silently wrong total.
 */
export function priceUsage(model: string, usage: TokenUsage): PricedCost | null {
  const spec = MODELS[model];
  if (!spec?.rate) return null;

  assertNonNegativeInteger(usage.inputTokens, "inputTokens");
  assertNonNegativeInteger(usage.outputTokens, "outputTokens");
  assertNonNegativeInteger(usage.cacheWriteTokens, "cacheWriteTokens");
  assertNonNegativeInteger(usage.cacheReadTokens, "cacheReadTokens");

  // `inputTokens` is the UNCACHED input only (service.ts), so the cache tokens
  // are added back to get the prompt length the vendor's threshold counts.
  const promptTokens = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  const rate =
    spec.longPrompt && promptTokens > spec.longPrompt.overInputTokens ? spec.longPrompt.rate : spec.rate;

  const writeRate = scale(rate.inputMicroUsdPerMtok, spec.cacheWriteMultiplier ?? DEFAULT_CACHE_WRITE);
  const readRate = scale(rate.inputMicroUsdPerMtok, spec.cacheReadMultiplier ?? DEFAULT_CACHE_READ);

  const numerator =
    BigInt(usage.inputTokens) * rate.inputMicroUsdPerMtok +
    BigInt(usage.outputTokens) * rate.outputMicroUsdPerMtok +
    BigInt(usage.cacheWriteTokens) * writeRate +
    BigInt(usage.cacheReadTokens) * readRate;

  // Round to the nearest whole micro-USD (half up) rather than truncating —
  // truncation would systematically undercount every single call, however
  // slightly, across an entire estate's traffic.
  const costMicroUsd = (numerator + MTOK / 2n) / MTOK;

  return {
    costMicroUsd: Number(costMicroUsd),
    inputRateMicroUsdPerMtok: Number(rate.inputMicroUsdPerMtok),
    outputRateMicroUsdPerMtok: Number(rate.outputMicroUsdPerMtok),
    cacheWriteRateMicroUsdPerMtok: Number(writeRate),
    cacheReadRateMicroUsdPerMtok: Number(readRate),
  };
}

/** Whether `model` is in this table at all — used by `policy.ts` as the routing allowlist. */
export function isKnownModel(model: string): boolean {
  return model in MODELS;
}

/**
 * Which vendor serves `model`, or `null` for a model this table never heard of.
 *
 * This is the *only* mapping from a model id to a provider in the estate. The
 * routing policy stores a model and nothing else, deliberately: an operator
 * choosing "gemini-2.5-flash" has already chosen Google, and a second column
 * naming the vendor would be a second answer that could disagree with the
 * first.
 */
export function providerForModel(model: string): ProviderId | null {
  return MODELS[model]?.provider ?? null;
}

/** Every model id this table knows, for the routing editor's `<Select>`. */
export const KNOWN_MODELS: readonly string[] = Object.keys(MODELS);

/** The same list grouped by vendor, so the editor can render `<optgroup>`s. */
export function modelsByProvider(): Array<{ provider: ProviderId; models: string[] }> {
  const grouped = new Map<ProviderId, string[]>();
  for (const [model, spec] of Object.entries(MODELS)) {
    const list = grouped.get(spec.provider) ?? [];
    list.push(model);
    grouped.set(spec.provider, list);
  }
  return [...grouped].map(([provider, models]) => ({ provider, models }));
}

/**
 * Transcription models: billed per hour of audio, never per token, and kept out
 * of `MODELS` on purpose — that table is the chat/classify routing allowlist,
 * and a speech model offered there could be pinned to a chat tier. This table
 * is the `transcribe` tier's own routing allowlist instead (`audio-routing.ts`):
 * the console's audio routing offers only these, and a v1 request that still
 * names its model is refused unless it is here, so a caller cannot pick an
 * unbounded spend. It also says who serves it — the one model→vendor mapping
 * for audio, as `MODELS` is for text.
 */
interface TranscriptionModelSpec {
  provider: ProviderId;
  microUsdPerHour: bigint;
  /** The vendor bills at least this much audio per request. */
  minBilledMs: number;
}

const TRANSCRIPTION_MODELS: Record<string, TranscriptionModelSpec> = {
  // Groq's list price, $0.04 per hour of audio with a 10 s minimum per request
  // (groq.com/pricing, entered 2026-10-19 — the figure Cape's own budget has
  // used; not reconciled against an invoice).
  "whisper-large-v3-turbo": { provider: "groq", microUsdPerHour: 40_000n, minBilledMs: 10_000 },
};

const MS_PER_HOUR = 3_600_000n;

/** The vendor that serves a transcription model, or `null` — the transcribe route's allowlist. */
export function transcriptionProviderFor(model: string): ProviderId | null {
  return transcriptionSpec(model)?.provider ?? null;
}

/** Own keys only: `constructor` is not a model. */
function transcriptionSpec(model: string): TranscriptionModelSpec | undefined {
  return Object.hasOwn(TRANSCRIPTION_MODELS, model) ? TRANSCRIPTION_MODELS[model] : undefined;
}

/** Every transcription model and its vendor — what `/api/llm/status` tells a product `/transcribe` accepts. */
export function transcriptionModels(): Array<{ model: string; provider: ProviderId }> {
  return Object.entries(TRANSCRIPTION_MODELS).map(([model, spec]) => ({ model, provider: spec.provider }));
}

export interface PricedAudio {
  /** The length billed: what was heard, raised to the vendor's per-request floor. */
  billedMs: number;
  costMicroUsd: number;
  rateMicroUsdPerHour: number;
}

/** Price one transcription of `audioMs`, or `null` for a model this table does not price. Rounds half up, like `priceUsage`. */
export function priceAudio(model: string, audioMs: number): PricedAudio | null {
  const spec = transcriptionSpec(model);
  if (!spec) return null;
  if (!Number.isFinite(audioMs) || audioMs < 0) throw new Error(`audioMs must be a non-negative number, got ${audioMs}`);
  const billedMs = Math.max(Math.ceil(audioMs), spec.minBilledMs);
  const costMicroUsd = (BigInt(billedMs) * spec.microUsdPerHour + MS_PER_HOUR / 2n) / MS_PER_HOUR;
  return { billedMs, costMicroUsd: Number(costMicroUsd), rateMicroUsdPerHour: Number(spec.microUsdPerHour) };
}

/**
 * Speech models: billed per character of input, never per token, and kept out
 * of `MODELS` for the same reason as `TRANSCRIPTION_MODELS` — a chat tier must
 * never be offered one. This table is the `speak` tier's routing allowlist
 * (`audio-routing.ts`), and its voices are the only ones `/speak` accepts for
 * the model a request is routed to — and what `/speak/status` lists, so a
 * product shows Admin's voices rather than a list of its own.
 */
interface SpeechModelSpec {
  provider: ProviderId;
  microUsdPerMillionChars: bigint;
  /** The vendor's voices for this model, with the words a person picks one by; a request naming any other is refused. */
  voices: readonly { id: string; label: string }[];
}

const SPEECH_MODELS: Record<string, SpeechModelSpec> = {
  // Canopy Labs' Orpheus on Groq: $22.00 per million characters
  // (console.groq.com/docs/model/canopylabs/orpheus-v1-english, read
  // 2026-10-20; not reconciled against an invoice). Its voices are the suite's
  // one list (`@codefox/shared/ai/speech-voices.ts`), which a product on its own
  // speech key offers too.
  "canopylabs/orpheus-v1-english": {
    provider: "groq",
    microUsdPerMillionChars: 22_000_000n,
    voices: SPEECH_MODEL_VOICES["canopylabs/orpheus-v1-english"]!,
  },
};

const CHARS_PER_MILLION = 1_000_000n;

function speechSpec(model: string): SpeechModelSpec | undefined {
  return Object.hasOwn(SPEECH_MODELS, model) ? SPEECH_MODELS[model] : undefined;
}

/** The vendor that serves a speech model, or `null` — the speak route's allowlist. */
export function speechProviderFor(model: string): ProviderId | null {
  return speechSpec(model)?.provider ?? null;
}

/** Whether `voice` is one of `model`'s voices. */
export function isSpeechVoice(model: string, voice: string): boolean {
  return speechSpec(model)?.voices.some((v) => v.id === voice) ?? false;
}

/** `model`'s voices with their labels, in the order a picker shows them; empty for a model this table does not know. */
export function speechVoices(model: string): Array<{ id: string; label: string }> {
  return (speechSpec(model)?.voices ?? []).map((v) => ({ ...v }));
}

/** Every speech model with its voice ids — what `/api/llm/speak/status` tells a v1 product it may ask for. */
export function speechModels(): Array<{ model: string; provider: ProviderId; voices: string[] }> {
  return Object.entries(SPEECH_MODELS).map(([model, spec]) => ({ model, provider: spec.provider, voices: spec.voices.map((v) => v.id) }));
}

export interface PricedCharacters {
  characters: number;
  costMicroUsd: number;
  rateMicroUsdPerMillionChars: number;
}

/** Price one speech request of `characters`, or `null` for a model this table does not price. Rounds half up. */
export function priceCharacters(model: string, characters: number): PricedCharacters | null {
  const spec = speechSpec(model);
  if (!spec) return null;
  if (!Number.isInteger(characters) || characters < 0) throw new Error(`characters must be a non-negative integer, got ${characters}`);
  const costMicroUsd = (BigInt(characters) * spec.microUsdPerMillionChars + CHARS_PER_MILLION / 2n) / CHARS_PER_MILLION;
  return { characters, costMicroUsd: Number(costMicroUsd), rateMicroUsdPerMillionChars: Number(spec.microUsdPerMillionChars) };
}

/**
 * Embedding models: billed per input token only, and kept out of `MODELS` for
 * the reason the audio tables are: a chat tier must never be offered one. This
 * table is the `embed` tier's routing allowlist (`audio-routing.ts` routes it
 * beside the audio tiers), says who serves each, and whether the model shortens
 * its vectors when asked (`dimensions`), which `/embed` passes on only then.
 */
interface EmbeddingModelSpec {
  provider: ProviderId;
  inputMicroUsdPerMtok: bigint;
  /** Takes a vector length (OpenAI's `dimensions`, Voyage's `output_dimension`). */
  shortens: boolean;
}

const EMBEDDING_MODELS: Record<string, EmbeddingModelSpec> = {
  // List prices per million input tokens (openai.com/api/pricing and
  // docs.voyageai.com/docs/pricing, entered 2026-11-06 from the published
  // lists; not reconciled against an invoice).
  "text-embedding-3-small": { provider: "openai", inputMicroUsdPerMtok: 20_000n, shortens: true },
  "text-embedding-3-large": { provider: "openai", inputMicroUsdPerMtok: 130_000n, shortens: true },
  "voyage-3.5": { provider: "voyage", inputMicroUsdPerMtok: 60_000n, shortens: true },
  "voyage-3.5-lite": { provider: "voyage", inputMicroUsdPerMtok: 20_000n, shortens: true },
};

function embeddingSpec(model: string): EmbeddingModelSpec | undefined {
  return Object.hasOwn(EMBEDDING_MODELS, model) ? EMBEDDING_MODELS[model] : undefined;
}

/** The vendor that serves an embedding model, or `null`: the embed route's allowlist. */
export function embeddingProviderFor(model: string): ProviderId | null {
  return embeddingSpec(model)?.provider ?? null;
}

/** Whether the model shortens its vectors on request. */
export function embeddingShortens(model: string): boolean {
  return embeddingSpec(model)?.shortens ?? false;
}

/** Every embedding model and its vendor, for the console's routing select. */
export function embeddingModels(): Array<{ model: string; provider: ProviderId }> {
  return Object.entries(EMBEDDING_MODELS).map(([model, spec]) => ({ model, provider: spec.provider }));
}

/** Price one embed request's input tokens, or `null` for a model this table does not price. Rounds half up. */
export function priceEmbedding(model: string, inputTokens: number): { costMicroUsd: number; inputRateMicroUsdPerMtok: number } | null {
  const spec = embeddingSpec(model);
  if (!spec) return null;
  assertNonNegativeInteger(inputTokens, "inputTokens");
  const costMicroUsd = (BigInt(inputTokens) * spec.inputMicroUsdPerMtok + MTOK / 2n) / MTOK;
  return { costMicroUsd: Number(costMicroUsd), inputRateMicroUsdPerMtok: Number(spec.inputMicroUsdPerMtok) };
}

/**
 * Who serves a model of any kind — chat, transcription or speech. The usage
 * dashboard's vendor split reads this, so audio spend lands under its vendor
 * rather than `unknown`.
 */
export function anyProviderForModel(model: string): ProviderId | null {
  return providerForModel(model) ?? transcriptionProviderFor(model) ?? speechProviderFor(model) ?? embeddingProviderFor(model);
}

/** Whether this table can put a price on `model` — false for a routable-but-unpriced one. */
export function isPricedModel(model: string): boolean {
  return Boolean(MODELS[model]?.rate);
}
