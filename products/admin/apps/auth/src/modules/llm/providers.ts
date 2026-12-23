import type { AiProviderId } from "@codefox/shared/ai/providers.ts";

/**
 * Two wire dialects: Anthropic's Messages API, and OpenAI's `/chat/completions` for every other chat vendor. A
 * new vendor that speaks either is an entry here plus its models in `pricing.ts`. One with no key is refused
 * at call time, with a code that names the key.
 */

/**
 * `anthropic` and `openai` are chat; `embed` only turns text into vectors. The sides never cross. Pictures are
 * no kind of their own: an `embed` vendor that also draws is in {@link IMAGE_SHARED_PROVIDER}.
 */
type ProviderKind = "anthropic" | "openai" | "embed";

export type ProviderId =
  | "anthropic"
  | "groq"
  | "xai"
  | "google"
  | "deepseek"
  | "moonshot"
  | "openrouter"
  | "openai"
  | "voyage";

export interface ProviderSpec {
  id: ProviderId;
  label: string;
  note: string;
  kind: ProviderKind;
  apiKeyEnvVar: string;
  /** Anthropic's alone, which the tests' doubles use. */
  baseUrlEnvVar?: string;
  /**
   * Without a trailing slash. The Anthropic adapter appends `/v1/messages`, the OpenAI one `/chat/completions`,
   * so it already includes the vendor's version segment.
   */
  defaultBaseUrl: string;
  /**
   * The vendor returns a call's cost in its response. For an aggregator, whose prices move without notice: a
   * model with no rate would meter as `null`, which does not count toward the spend ceiling.
   */
  reportsCost?: boolean;
}

export const PROVIDERS: Record<ProviderId, ProviderSpec> = {
  anthropic: {
    id: "anthropic",
    label: "Anthropic",
    note: "Claude",
    kind: "anthropic",
    apiKeyEnvVar: "ANTHROPIC_API_KEY",
    baseUrlEnvVar: "ANTHROPIC_BASE_URL",
    defaultBaseUrl: "https://api.anthropic.com",
  },
  groq: {
    id: "groq",
    label: "Groq",
    note: "open-weight models on Groq's inference hardware",
    kind: "openai",
    apiKeyEnvVar: "GROQ_API_KEY",
    // The same key and base also serve speech to text, allowlisted by `pricing.ts`'s TRANSCRIPTION_MODELS, never
    // by `MODELS`.
    defaultBaseUrl: "https://api.groq.com/openai/v1",
  },
  xai: {
    id: "xai",
    label: "xAI",
    note: "Grok",
    kind: "openai",
    apiKeyEnvVar: "XAI_API_KEY",
    defaultBaseUrl: "https://api.x.ai/v1",
  },
  google: {
    id: "google",
    label: "Google",
    note: "Gemini, through its OpenAI-compatible endpoint",
    kind: "openai",
    apiKeyEnvVar: "GEMINI_API_KEY",
    // Gemini's OpenAI-compatible surface, so it needs no adapter of its own.
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  },
  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    note: "DeepSeek chat and reasoner",
    kind: "openai",
    apiKeyEnvVar: "DEEPSEEK_API_KEY",
    defaultBaseUrl: "https://api.deepseek.com/v1",
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    note: "an aggregator: hundreds of models behind one key, priced by the vendor",
    kind: "openai",
    apiKeyEnvVar: "OPENROUTER_API_KEY",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    reportsCost: true,
  },
  moonshot: {
    id: "moonshot",
    label: "Moonshot",
    note: "Kimi",
    kind: "openai",
    apiKeyEnvVar: "MOONSHOT_API_KEY",
    defaultBaseUrl: "https://api.moonshot.ai/v1",
  },
  // No chat tier reaches these vendors.
  openai: {
    id: "openai",
    label: "OpenAI",
    note: "embeddings (text-embedding-3) and pictures (GPT Image 2.6)",
    kind: "embed",
    apiKeyEnvVar: "OPENAI_API_KEY",
    defaultBaseUrl: "https://api.openai.com/v1",
  },
  voyage: {
    id: "voyage",
    label: "Voyage AI",
    note: "embeddings",
    kind: "embed",
    apiKeyEnvVar: "VOYAGE_API_KEY",
    defaultBaseUrl: "https://api.voyageai.com/v1",
  },
};

export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

export type ChatProviderId = Exclude<ProviderId, EmbedProviderId>;

export type EmbedProviderId = "openai" | "voyage";

export const EMBED_SHARED_PROVIDER: Record<EmbedProviderId, AiProviderId> = { openai: "openai", voyage: "voyage" };

export type ImageProviderId = "openai";

export const IMAGE_SHARED_PROVIDER: Record<ImageProviderId, AiProviderId> = { openai: "openai" };

/**
 * DeepSeek and Moonshot speak OpenAI's chat API with no key shape of their own, so they are
 * `openai-compatible` there.
 */
export const SHARED_PROVIDER: Record<ChatProviderId, AiProviderId> = {
  anthropic: "anthropic",
  groq: "groq",
  xai: "xai",
  google: "google",
  openrouter: "openrouter",
  deepseek: "openai-compatible",
  moonshot: "openai-compatible",
};

function isProviderId(value: string): value is ProviderId {
  return value in PROVIDERS;
}

/** `null`, never a throw on a string from a database row. */
export function providerSpec(id: string): ProviderSpec | null {
  return isProviderId(id) ? PROVIDERS[id] : null;
}

/** `policy.ts` refuses a routing row that crosses sides. */
export function isChatProvider(spec: ProviderSpec): boolean {
  return spec.kind === "anthropic" || spec.kind === "openai";
}

export function chatProviderId(spec: ProviderSpec): ChatProviderId | null {
  return isChatProvider(spec) ? (spec.id as ChatProviderId) : null;
}

export function isEmbedProvider(spec: ProviderSpec): spec is ProviderSpec & { id: EmbedProviderId } {
  return spec.kind === "embed";
}

export function isImageProvider(spec: ProviderSpec): spec is ProviderSpec & { id: ImageProviderId } {
  return Object.hasOwn(IMAGE_SHARED_PROVIDER, spec.id);
}
