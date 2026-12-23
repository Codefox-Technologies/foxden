/**
 * **Integer micro-USD (1,000,000 = $1), all arithmetic in BigInt**: a price in JS `number` is a float.
 * **This table is also the routing allowlist**: `policy.ts` refuses a model that is not here, so an unpriced
 * one is never configured by accident.
 * **Rates are kept by hand, from published list prices.** The non-Anthropic ones have NOT been reconciled
 * against an invoice: check a vendor's page before trusting a spend cap set against them. A model whose rate
 * is unknown gets `rate: null`, routable and recorded as unpriced.
 */

import { IMAGE_SIZES, type ImageSize } from "@codefox/shared/ai/core.ts";
import type { ImageUsage } from "@codefox/shared/ai/image.ts";
import { SPEECH_MODEL_VOICES } from "@codefox/shared/ai/speech-voices.ts";
import type { ProviderId } from "./providers";

/** A model unknown to this table prices as `null`, never `0`. */
interface ModelRate {
  inputMicroUsdPerMtok: bigint;
  outputMicroUsdPerMtok: bigint;
}

/** `rate: null` means routable but unpriced. `provider` is what `service.ts` dispatches on. */
interface ModelSpec {
  provider: ProviderId;
  rate: ModelRate | null;
  /**
   * A call whose prompt exceeds `overInputTokens` pays this rate for its input AND its output, with the same
   * cache multipliers. The prompt counts uncached input plus cache reads and writes, as the vendor counts it.
   */
  longPrompt?: { overInputTokens: number; rate: ModelRate };
  /**
   * Multiples of the input rate. The default is Anthropic's 1.25x write and 0.1x read, harmless for a vendor
   * that reports no cache tokens.
   */
  cacheWriteMultiplier?: readonly [bigint, bigint];
  cacheReadMultiplier?: readonly [bigint, bigint];
}

const MODELS: Record<string, ModelSpec> = {
  "claude-fable-5": {
    provider: "anthropic",
    rate: { inputMicroUsdPerMtok: 10_000_000n, outputMicroUsdPerMtok: 50_000_000n },
  },
  // Cache reads are 0.05x input, not the 0.1x default.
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
  // Cache reads are 0.05x input, not the 0.1x default.
  "claude-sonnet-5-5": {
    provider: "anthropic",
    rate: { inputMicroUsdPerMtok: 2_000_000n, outputMicroUsdPerMtok: 10_000_000n },
    cacheReadMultiplier: [1n, 20n],
  },
  "claude-sonnet-5": {
    provider: "anthropic",
    rate: { inputMicroUsdPerMtok: 2_000_000n, outputMicroUsdPerMtok: 10_000_000n },
  },
  // Priced by prompt length: $0.10/$0.50 up to 100,000 prompt tokens, $0.50/$2.50 over it. The default cache
  // multipliers hold in both tiers.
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

  // DeepSeek prices a cache HIT far below a fresh input token and charges nothing extra to write one, hence its
  // own multipliers.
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

  // `rate: null` on purpose: OpenRouter's prices are its upstreams' and move without notice, so these meter from
  // the cost it reports on the response (`providers.ts`, `reportsCost`). The `vendor/model` ids keep them apart
  // from the same model reached directly.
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
};

const MTOK = 1_000_000n;

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
}

interface PricedCost {
  costMicroUsd: number;
  inputRateMicroUsdPerMtok: number;
  outputRateMicroUsdPerMtok: number;
  cacheWriteRateMicroUsdPerMtok: number;
  cacheReadRateMicroUsdPerMtok: number;
}

/**
 * Cache rates are derived from the input rate; a vendor that prices caching differently overrides them in its
 * own entry.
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

/** `null`, never `0`: a model with no rate is a pricing gap, not a free call, and is stored as such. */
export function priceUsage(model: string, usage: TokenUsage): PricedCost | null {
  const spec = MODELS[model];
  if (!spec?.rate) return null;

  assertNonNegativeInteger(usage.inputTokens, "inputTokens");
  assertNonNegativeInteger(usage.outputTokens, "outputTokens");
  assertNonNegativeInteger(usage.cacheWriteTokens, "cacheWriteTokens");
  assertNonNegativeInteger(usage.cacheReadTokens, "cacheReadTokens");

  // `inputTokens` is the UNCACHED input only (service.ts), so the cache tokens are added back for the vendor's
  // threshold.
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

  // Half up: truncating would undercount every call.
  const costMicroUsd = (numerator + MTOK / 2n) / MTOK;

  return {
    costMicroUsd: Number(costMicroUsd),
    inputRateMicroUsdPerMtok: Number(rate.inputMicroUsdPerMtok),
    outputRateMicroUsdPerMtok: Number(rate.outputMicroUsdPerMtok),
    cacheWriteRateMicroUsdPerMtok: Number(writeRate),
    cacheReadRateMicroUsdPerMtok: Number(readRate),
  };
}

export function isKnownModel(model: string): boolean {
  return model in MODELS;
}

/**
 * The *only* mapping from a model to its provider. The routing policy stores a model and nothing else, because
 * a vendor column could disagree with it.
 */
export function providerForModel(model: string): ProviderId | null {
  return MODELS[model]?.provider ?? null;
}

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
 * Billed per hour of audio, and kept out of `MODELS`, the chat allowlist, so a speech model can never be
 * pinned to a chat tier. This is the `transcribe` tier's own allowlist (`audio-routing.ts`).
 */
interface TranscriptionModelSpec {
  provider: ProviderId;
  microUsdPerHour: bigint;
  /** The vendor bills at least this much audio per request. */
  minBilledMs: number;
}

const TRANSCRIPTION_MODELS: Record<string, TranscriptionModelSpec> = {
  // Groq's list price: $0.04 per hour of audio, 10 s minimum per request. Not reconciled against an invoice.
  "whisper-large-v3-turbo": { provider: "groq", microUsdPerHour: 40_000n, minBilledMs: 10_000 },
};

const MS_PER_HOUR = 3_600_000n;

export function transcriptionProviderFor(model: string): ProviderId | null {
  return transcriptionSpec(model)?.provider ?? null;
}

/** Own keys only: `constructor` is not a model. */
function transcriptionSpec(model: string): TranscriptionModelSpec | undefined {
  return Object.hasOwn(TRANSCRIPTION_MODELS, model) ? TRANSCRIPTION_MODELS[model] : undefined;
}

export function transcriptionModels(): Array<{ model: string; provider: ProviderId }> {
  return Object.entries(TRANSCRIPTION_MODELS).map(([model, spec]) => ({ model, provider: spec.provider }));
}

interface PricedAudio {
  billedMs: number;
  costMicroUsd: number;
  rateMicroUsdPerHour: number;
}

/** `null` for a model this table does not price. Rounds half up. */
export function priceAudio(model: string, audioMs: number): PricedAudio | null {
  const spec = transcriptionSpec(model);
  if (!spec) return null;
  if (!Number.isFinite(audioMs) || audioMs < 0) throw new Error(`audioMs must be a non-negative number, got ${audioMs}`);
  const billedMs = Math.max(Math.ceil(audioMs), spec.minBilledMs);
  const costMicroUsd = (BigInt(billedMs) * spec.microUsdPerHour + MS_PER_HOUR / 2n) / MS_PER_HOUR;
  return { billedMs, costMicroUsd: Number(costMicroUsd), rateMicroUsdPerHour: Number(spec.microUsdPerHour) };
}

/**
 * Billed per character of input, and kept out of `MODELS` so a chat tier is never offered one. The `speak`
 * tier's allowlist; its voices are the only ones `/speak` accepts.
 */
interface SpeechModelSpec {
  provider: ProviderId;
  microUsdPerMillionChars: bigint;
  /** A request naming any other is refused. */
  voices: readonly { id: string; label: string }[];
}

const SPEECH_MODELS: Record<string, SpeechModelSpec> = {
  // Groq's list price: $22.00 per million characters. Not reconciled against an invoice. The voices are the
  // suite's one list (`@codefox/shared/ai/speech-voices.ts`).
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

export function speechProviderFor(model: string): ProviderId | null {
  return speechSpec(model)?.provider ?? null;
}

export function isSpeechVoice(model: string, voice: string): boolean {
  return speechSpec(model)?.voices.some((v) => v.id === voice) ?? false;
}

export function speechVoices(model: string): Array<{ id: string; label: string }> {
  return (speechSpec(model)?.voices ?? []).map((v) => ({ ...v }));
}

export function speechModels(): Array<{ model: string; provider: ProviderId; voices: string[] }> {
  return Object.entries(SPEECH_MODELS).map(([model, spec]) => ({ model, provider: spec.provider, voices: spec.voices.map((v) => v.id) }));
}

interface PricedCharacters {
  characters: number;
  costMicroUsd: number;
  rateMicroUsdPerMillionChars: number;
}

/** `null` for a model this table does not price. Rounds half up. */
export function priceCharacters(model: string, characters: number): PricedCharacters | null {
  const spec = speechSpec(model);
  if (!spec) return null;
  if (!Number.isInteger(characters) || characters < 0) throw new Error(`characters must be a non-negative integer, got ${characters}`);
  const costMicroUsd = (BigInt(characters) * spec.microUsdPerMillionChars + CHARS_PER_MILLION / 2n) / CHARS_PER_MILLION;
  return { characters, costMicroUsd: Number(costMicroUsd), rateMicroUsdPerMillionChars: Number(spec.microUsdPerMillionChars) };
}

/**
 * Billed per input token only, and kept out of `MODELS` so a chat tier is never offered one. The `embed`
 * tier's allowlist. `/embed` passes `dimensions` on only where the model shortens.
 */
interface EmbeddingModelSpec {
  provider: ProviderId;
  inputMicroUsdPerMtok: bigint;
  /** Takes a vector length (OpenAI's `dimensions`, Voyage's `output_dimension`). */
  shortens: boolean;
}

const EMBEDDING_MODELS: Record<string, EmbeddingModelSpec> = {
  // Published list prices per million input tokens. Not reconciled against an invoice.
  "text-embedding-3-small": { provider: "openai", inputMicroUsdPerMtok: 20_000n, shortens: true },
  "text-embedding-3-large": { provider: "openai", inputMicroUsdPerMtok: 130_000n, shortens: true },
  "voyage-3.5": { provider: "voyage", inputMicroUsdPerMtok: 60_000n, shortens: true },
  "voyage-3.5-lite": { provider: "voyage", inputMicroUsdPerMtok: 20_000n, shortens: true },
};

function embeddingSpec(model: string): EmbeddingModelSpec | undefined {
  return Object.hasOwn(EMBEDDING_MODELS, model) ? EMBEDDING_MODELS[model] : undefined;
}

export function embeddingProviderFor(model: string): ProviderId | null {
  return embeddingSpec(model)?.provider ?? null;
}

export function embeddingShortens(model: string): boolean {
  return embeddingSpec(model)?.shortens ?? false;
}

export function embeddingModels(): Array<{ model: string; provider: ProviderId }> {
  return Object.entries(EMBEDDING_MODELS).map(([model, spec]) => ({ model, provider: spec.provider }));
}

/** `null` for a model this table does not price. Rounds half up. */
export function priceEmbedding(model: string, inputTokens: number): { costMicroUsd: number; inputRateMicroUsdPerMtok: number } | null {
  const spec = embeddingSpec(model);
  if (!spec) return null;
  assertNonNegativeInteger(inputTokens, "inputTokens");
  const costMicroUsd = (BigInt(inputTokens) * spec.inputMicroUsdPerMtok + MTOK / 2n) / MTOK;
  return { costMicroUsd: Number(costMicroUsd), inputRateMicroUsdPerMtok: Number(spec.inputMicroUsdPerMtok) };
}

/**
 * Kept out of `MODELS` so a chat tier is never offered one; the `image` tier's allowlist. Priced by the
 * picture at its size, or by the tokens the vendor counts. A model its vendor shut down stays here `retired`,
 * for the spend it already billed, and is never offered or routed.
 */
type ImageModelSpec = { provider: ProviderId; sizes: readonly ImageSize[]; retired?: true } & (
  | { per: "image"; microUsdPerImage: Partial<Record<ImageSize, bigint>> }
  | { per: "token"; textInputMicroUsdPerMtok: bigint; imageInputMicroUsdPerMtok: bigint; imageOutputMicroUsdPerMtok: bigint }
);

/**
 * OpenAI takes any size with both edges multiples of 16, a ratio within 1:3 to 3:1 and 655,360 to 8,294,400
 * pixels, which every size of the shared contract keeps.
 */
const GPT_IMAGE_2_SIZES = IMAGE_SIZES;

const IMAGE_MODELS: Record<string, ImageModelSpec> = {
  // Shut down by OpenAI: retired, never routed again. Its per-picture prices at medium quality, the quality the
  // shared backend asks for; the prompt's own tokens are not added.
  "gpt-image-1": {
    provider: "openai",
    // It drew only its three fixed sizes.
    sizes: ["1024x1024", "1536x1024", "1024x1536"],
    per: "image",
    microUsdPerImage: { "1024x1024": 42_000n, "1536x1024": 63_000n, "1024x1536": 63_000n },
    retired: true,
  },
  // Per-token list prices at the medium quality the shared backend asks for. Not reconciled against an invoice.
  // Flare is the fast one, for a person who waits.
  "gpt-image-2.6-flare": { provider: "openai", sizes: GPT_IMAGE_2_SIZES, per: "token", textInputMicroUsdPerMtok: 5_000_000n, imageInputMicroUsdPerMtok: 8_000_000n, imageOutputMicroUsdPerMtok: 30_000_000n },
  "gpt-image-2.6-sunburst": { provider: "openai", sizes: GPT_IMAGE_2_SIZES, per: "token", textInputMicroUsdPerMtok: 5_000_000n, imageInputMicroUsdPerMtok: 8_000_000n, imageOutputMicroUsdPerMtok: 30_000_000n },
};

function imageSpec(model: string): ImageModelSpec | undefined {
  return Object.hasOwn(IMAGE_MODELS, model) ? IMAGE_MODELS[model] : undefined;
}

/** A retired model is never served. */
export function imageProviderFor(model: string): ProviderId | null {
  const spec = imageSpec(model);
  return spec && !spec.retired ? spec.provider : null;
}

/** Kept for the spend it billed, never routed. */
export function isRetiredImageModel(model: string): boolean {
  return imageSpec(model)?.retired === true;
}

/** `[]` for a model this table does not know. `/image` refuses any other size and `/status` names these. */
export function imageSizesFor(model: string): ImageSize[] {
  const sizes = imageSpec(model)?.sizes ?? [];
  return IMAGE_SIZES.filter((size) => sizes.includes(size));
}

export function imageModels(): Array<{ model: string; provider: ProviderId }> {
  return Object.entries(IMAGE_MODELS)
    .filter(([, spec]) => !spec.retired)
    .map(([model, spec]) => ({ model, provider: spec.provider }));
}

/**
 * `null` for a model this table does not price, or one sold by the token whose answer did not count them:
 * never a guess.
 */
export function priceImages(model: string, size: ImageSize, images: number, usage?: ImageUsage): { costMicroUsd: number; rateMicroUsdPerImage?: number } | null {
  const spec = imageSpec(model);
  if (!spec) return null;
  if (!Number.isInteger(images) || images < 0) throw new Error(`images must be a non-negative integer, got ${images}`);
  if (spec.per === "token") {
    if (!usage) return null;
    for (const n of [usage.inputTextTokens, usage.inputImageTokens, usage.outputTokens]) assertNonNegativeInteger(n, "image tokens");
    const micro =
      BigInt(usage.inputTextTokens) * spec.textInputMicroUsdPerMtok +
      BigInt(usage.inputImageTokens) * spec.imageInputMicroUsdPerMtok +
      BigInt(usage.outputTokens) * spec.imageOutputMicroUsdPerMtok;
    return { costMicroUsd: Number((micro + MTOK / 2n) / MTOK) };
  }
  const rate = spec.microUsdPerImage[size];
  if (rate === undefined) return null;
  return { costMicroUsd: Number(BigInt(images) * rate), rateMicroUsdPerImage: Number(rate) };
}

/** The vendor split reads this, so audio spend lands under its vendor and not `unknown`. */
export function anyProviderForModel(model: string): ProviderId | null {
  return (
    providerForModel(model) ??
    transcriptionProviderFor(model) ??
    speechProviderFor(model) ??
    embeddingProviderFor(model) ??
    // A retired image model's vendor too, for the spend it billed.
    imageSpec(model)?.provider ??
    null
  );
}

/**
 * Our own rate when this table has one, the vendor's reported cost only for a model it does not price, and
 * `null`, never `0`, when neither says. The gateway answers this number to the product, so the row and the
 * answer cannot disagree.
 */
export function completionCostMicroUsd(model: string, usage: TokenUsage, providerCostMicroUsd?: number): number | null {
  return priceUsage(model, usage)?.costMicroUsd ?? providerCostMicroUsd ?? null;
}
