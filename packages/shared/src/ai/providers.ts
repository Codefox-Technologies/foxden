/**
 * The AI providers a vendor key can reach, what each one offers, and how a key says whose it is. Pure data and pure
 * functions: no env, no network, no imports. Admin's gateway (a key pasted on its AI gateway page) and `foxden` read
 * the same table, so "which provider is this key" has one answer in the suite. No product holds a key.
 *
 * Detection never calls the network: a key's shape (and, where a caller passes them, a base URL or an explicit
 * provider) is the only evidence. A key nobody can place is refused rather than guessed at.
 */

/** What a provider's API can do for a product: chat completions, speech-to-text, the voice, and embeddings. */
export type AiService = "chat" | "transcribe" | "speak" | "embed";

export interface AiProviderSpec {
  /** What a person calls it. */
  label: string;
  /** The API root (no trailing slash), or null where the operator must give one (`AI_BASE_URL`). */
  defaultBaseUrl: string | null;
  /**
   * The services one key for this provider serves. Speech goes to `<root>/audio/transcriptions` and
   * `<root>/audio/speech`, OpenAI's shape, which is why only providers that answer there list them. Embeddings go to
   * each provider's own route in its own dialect (`./embed.ts`): `<root>/embeddings` for OpenAI's shape (OpenAI,
   * Mistral, an OpenAI-compatible server) and Voyage's, `<root>/embed` for Cohere's.
   */
  services: readonly AiService[];
}

/**
 * The providers, by the id `AI_PROVIDER` takes and detection answers. `openai-compatible` is any server speaking
 * OpenAI's chat API at the operator's `AI_BASE_URL` (Mistral, Together, DeepSeek, Azure OpenAI, a local Ollama or
 * vLLM); its audio support is unknown, so its speech needs `AI_TRANSCRIBE_*` / `AI_SPEAK_*` of its own. It does list
 * embeddings: an operator who names an embedding model for it (`AI_EMBED_MODEL`) is saying the server has one, and a
 * local server is how text stays on the box.
 *
 * Voyage, Cohere and Mistral serve embeddings only here: Voyage and Cohere have no chat a product calls, and Mistral's
 * chat is reached as `openai-compatible` at `AI_BASE_URL`, as it always was.
 */
export const AI_PROVIDERS = {
  anthropic: { label: "Anthropic", defaultBaseUrl: "https://api.anthropic.com", services: ["chat"] },
  openai: { label: "OpenAI", defaultBaseUrl: "https://api.openai.com/v1", services: ["chat", "transcribe", "speak", "embed"] },
  google: { label: "Google Gemini", defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", services: ["chat"] },
  openrouter: { label: "OpenRouter", defaultBaseUrl: "https://openrouter.ai/api/v1", services: ["chat"] },
  groq: { label: "Groq", defaultBaseUrl: "https://api.groq.com/openai/v1", services: ["chat", "transcribe", "speak"] },
  xai: { label: "xAI", defaultBaseUrl: "https://api.x.ai/v1", services: ["chat"] },
  "openai-compatible": { label: "OpenAI-compatible", defaultBaseUrl: null, services: ["chat", "embed"] },
  voyage: { label: "Voyage AI", defaultBaseUrl: "https://api.voyageai.com/v1", services: ["embed"] },
  cohere: { label: "Cohere", defaultBaseUrl: "https://api.cohere.com/v2", services: ["embed"] },
  mistral: { label: "Mistral", defaultBaseUrl: "https://api.mistral.ai/v1", services: ["embed"] },
} as const satisfies Record<string, AiProviderSpec>;

export type AiProviderId = keyof typeof AI_PROVIDERS;

export const AI_PROVIDER_IDS = Object.keys(AI_PROVIDERS) as AiProviderId[];

export function isAiProviderId(value: string): value is AiProviderId {
  return Object.hasOwn(AI_PROVIDERS, value);
}

/** Whether one key for this provider serves the service. */
export function aiProviderOffers(provider: AiProviderId, service: AiService): boolean {
  return (AI_PROVIDERS[provider].services as readonly AiService[]).includes(service);
}

/**
 * Key prefixes, as each vendor documents or issues them (read). Longest first, so a vendor's own prefix
 * wins over a shorter one it shares (`sk-ant-` and `sk-or-` over OpenAI's bare `sk-`). A prefix marked `shared` is
 * one other vendors' keys also use (DeepSeek, LiteLLM and most proxies issue `sk-` keys), so it means OpenAI only
 * while no `AI_BASE_URL` points elsewhere. Cohere and Mistral keys have no prefix of their own: name them with
 * `AI_PROVIDER` (or `AI_EMBED_PROVIDER`).
 */
export const AI_KEY_PREFIXES: ReadonlyArray<{ prefix: string; provider: AiProviderId; shared?: true }> = [
  { prefix: "sk-svcacct-", provider: "openai" },
  { prefix: "sk-proj-", provider: "openai" },
  { prefix: "sk-ant-", provider: "anthropic" },
  { prefix: "sk-or-", provider: "openrouter" },
  { prefix: "AIza", provider: "google" },
  { prefix: "gsk_", provider: "groq" },
  { prefix: "xai-", provider: "xai" },
  { prefix: "pa-", provider: "voyage" },
  { prefix: "sk-", provider: "openai", shared: true },
];

/** How the provider was decided, in words a person reads after the provider's name ("OpenAI, from the key's prefix"). */
export type AiDetectionSource = "AI_PROVIDER" | "key prefix" | "AI_BASE_URL" | "ANTHROPIC_API_KEY" | "AI_EMBED_PROVIDER" | "AI_EMBED_BASE_URL";

export type AiProviderDetection =
  | { ok: true; provider: AiProviderId; via: AiDetectionSource }
  | { ok: false; reason: "unknown_provider" | "unrecognised_key" };

/**
 * Whose key this is, from what the operator gave and nothing else:
 *
 *  1. An explicit provider (`AI_PROVIDER`) wins, if it names one of {@link AI_PROVIDERS}.
 *  2. Else a vendor's own prefix ({@link AI_KEY_PREFIXES}); `AI_BASE_URL` beside it is that vendor behind a proxy.
 *  3. Else, with `AI_BASE_URL`, an OpenAI-compatible server, which is also what a shared prefix (`sk-`) means there.
 *  4. Else a shared prefix is its usual owner (OpenAI), and anything unrecognised refuses: it is never guessed at.
 */
export function detectAiProvider(input: { key: string; baseUrl?: string; explicit?: string }): AiProviderDetection {
  const explicit = input.explicit?.trim();
  if (explicit) return isAiProviderId(explicit) ? { ok: true, provider: explicit, via: "AI_PROVIDER" } : { ok: false, reason: "unknown_provider" };
  const key = input.key.trim();
  const baseUrl = Boolean(input.baseUrl?.trim());
  const match = AI_KEY_PREFIXES.find((p) => key.startsWith(p.prefix) && key.length > p.prefix.length);
  if (match && !match.shared) return { ok: true, provider: match.provider, via: "key prefix" };
  if (baseUrl) return { ok: true, provider: "openai-compatible", via: "AI_BASE_URL" };
  if (match) return { ok: true, provider: match.provider, via: "key prefix" };
  return { ok: false, reason: "unrecognised_key" };
}

/** "OpenAI, from the key's prefix": the provider and how it was decided, never the key. */
export function detectionWords(provider: AiProviderId, via: AiDetectionSource): string {
  const how =
    via === "key prefix"
      ? "from the key's prefix"
      : via === "AI_BASE_URL" || via === "AI_EMBED_BASE_URL"
        ? `at ${via}`
        : via === "AI_PROVIDER" || via === "AI_EMBED_PROVIDER"
          ? `named by ${via}`
          : "on ANTHROPIC_API_KEY";
  return `${AI_PROVIDERS[provider].label}, ${how}`;
}
