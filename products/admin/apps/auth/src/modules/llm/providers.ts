import type { AiProviderId } from "@codefox/shared/ai/providers.ts";

/**
 * Which model vendors the gateway can reach, and how to talk to each.
 *
 * Pure data plus two lookups — no env, no I/O — so the registry is testable
 * and safe to import anywhere, including the console's routing editor.
 *
 * **Two wire dialects, not six.** Anthropic's Messages API is its own shape;
 * every other vendor here speaks OpenAI's `/chat/completions`. So the gateway
 * calls exactly two dialects, through the suite's shared backends
 * (`service.ts`, `SHARED_PROVIDER` below), and adding a seventh vendor
 * that speaks either dialect is an entry in this table plus its models in
 * `pricing.ts` — no new code path, no new adapter, nothing to review beyond
 * a base URL and a key name.
 *
 * A provider is *reachable* only when its key is set on the deployment
 * (`config/env.ts`). An unconfigured provider is not an error at boot — it is
 * a routing decision the gateway refuses at call time with a code naming which
 * key is missing, so half-configured estates degrade per-model rather than
 * per-service.
 */

/**
 * The dialect a provider's HTTP API speaks. `anthropic` and `openai` are chat
 * (`/api/llm/complete`); `systemone` is TypeSafe's classifier API
 * (`/api/llm/classify`), which answers typed questions about a state with
 * probabilities and writes no text. `embed` is a vendor that only turns text
 * into vectors (`/api/llm/embed`), called through the suite's shared embedding
 * backends in its own dialect. The sides never cross: see
 * {@link isChatProvider}, {@link isClassifierProvider} and {@link isEmbedProvider}.
 */
export type ProviderKind = "anthropic" | "openai" | "systemone" | "embed";

export type ProviderId =
  | "anthropic"
  | "groq"
  | "xai"
  | "google"
  | "deepseek"
  | "moonshot"
  | "openrouter"
  | "typesafe"
  | "openai"
  | "voyage";

export interface ProviderSpec {
  id: ProviderId;
  /** What a human calls it, for the console. */
  label: string;
  /** Whose models these are, when the vendor name differs from the brand. */
  note: string;
  kind: ProviderKind;
  /** Env var holding the credential. */
  apiKeyEnvVar: string;
  /**
   * Env var that overrides {@link defaultBaseUrl} — a proxy, a gateway, a mock.
   * Anthropic's alone, which the tests' doubles use; every other vendor's
   * endpoint is the constant below (issue #1009).
   */
  baseUrlEnvVar?: string;
  /**
   * Where the API lives, without a trailing slash. The Anthropic adapter
   * appends `/v1/messages`; the OpenAI-compatible one appends
   * `/chat/completions`, so a base URL here already includes the vendor's own
   * version segment.
   */
  defaultBaseUrl: string;
  /**
   * The vendor returns the money cost of a call in its own response, so the
   * gateway does not need a rate for the model to meter it.
   *
   * This exists for aggregators. OpenRouter fronts hundreds of models whose
   * prices are set by their upstreams and change without notice — a local rate
   * table for that is stale the week it is written, and a model with no rate
   * meters as `null` cost, which does not count toward the monthly spend
   * ceiling. An uncapped route is a worse failure than a slightly wrong number,
   * so for these vendors the invoice is the source of truth.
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
    // Also speech-to-text: the same key and base serve Whisper on
    // `/audio/transcriptions` (`/api/llm/transcribe`, `transcription.ts`),
    // allowlisted by `pricing.ts`'s TRANSCRIPTION_MODELS, never by `MODELS`.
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
    // Gemini's native API has its own shape; its OpenAI-compatible surface
    // costs nothing to use and keeps this vendor on the shared adapter rather
    // than earning a third one for a single provider.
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
    // The one vendor here that bills us directly and says what a call cost.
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
  typesafe: {
    id: "typesafe",
    label: "TypeSafe",
    note: "Jev (System One classifier)",
    kind: "systemone",
    apiKeyEnvVar: "TYPESAFE_API_KEY",
    // `systemone.ts` appends `/systemone`.
    defaultBaseUrl: "https://api.typesafe.ai/v1",
  },
  // Embeddings only (`/api/llm/embed`, hybrid search): pricing.ts's
  // EMBEDDING_MODELS are their routing allowlist, and no chat tier reaches them.
  openai: {
    id: "openai",
    label: "OpenAI",
    note: "embeddings (text-embedding-3)",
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

/** A vendor `/api/llm/complete` can call: every provider but the classifier and the embedding vendors. */
export type ChatProviderId = Exclude<ProviderId, "typesafe" | EmbedProviderId>;

/** A vendor `/api/llm/embed` can call. */
export type EmbedProviderId = "openai" | "voyage";

/** Each embedding vendor as the shared AI core names it: which shared embedding backend calls it. */
export const EMBED_SHARED_PROVIDER: Record<EmbedProviderId, AiProviderId> = { openai: "openai", voyage: "voyage" };

/**
 * Each chat vendor as the suite's shared AI core names it
 * (`@codefox/shared/ai/providers.ts`): which shared backend calls it, and
 * which services one of its keys serves in the capability matrix. DeepSeek
 * and Moonshot speak OpenAI's chat API with no key shape of their own, so
 * they are `openai-compatible` there, at the base URL above.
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

export function isProviderId(value: string): value is ProviderId {
  return value in PROVIDERS;
}

/** The spec for a provider id, or `null` — never a throw on a string from a DB row. */
export function providerSpec(id: string): ProviderSpec | null {
  return isProviderId(id) ? PROVIDERS[id] : null;
}

/**
 * Whether `/api/llm/complete` may send a chat request to this vendor. A
 * classifier handed a system prompt is at best a 4xx and at worst a billed
 * call that answers nothing, so both routes ask this, and `policy.ts` refuses
 * a routing row that crosses sides.
 */
export function isChatProvider(spec: ProviderSpec): boolean {
  return spec.kind === "anthropic" || spec.kind === "openai";
}

/** The vendor's id as a chat vendor, or `null` for the classifier and the embedding vendors. */
export function chatProviderId(spec: ProviderSpec): ChatProviderId | null {
  return isChatProvider(spec) ? (spec.id as ChatProviderId) : null;
}

/** Whether `/api/llm/classify` may send a classify request to this vendor. */
export function isClassifierProvider(spec: ProviderSpec): boolean {
  return spec.kind === "systemone";
}

/** Whether `/api/llm/embed` may send text to this vendor. */
export function isEmbedProvider(spec: ProviderSpec): spec is ProviderSpec & { id: EmbedProviderId } {
  return spec.kind === "embed";
}
