/**
 * Pure data and functions: no env, network or imports. Admin's gateway and `foxden` read this one table. A key's
 * shape is the only evidence; a key nobody can place is refused, never guessed at.
 */

/** What a provider's API can do for a product. */
export type AiService = "chat" | "transcribe" | "speak" | "embed" | "image";

export interface AiProviderSpec {
  /** What a person calls it. */
  label: string;
  /** The API root (no trailing slash), or null where the operator must give one (`AI_BASE_URL`). */
  defaultBaseUrl: string | null;
  /**
   * The services one key serves. List speech only for a provider answering OpenAI's `<root>/audio/*` shape;
   * embeddings and pictures only where a dialect is wired in `./embed.ts` or `./image.ts`.
   */
  services: readonly AiService[];
}

/**
 * The ids `AI_PROVIDER` takes. `openai-compatible` is any server at the operator's `AI_BASE_URL`: its audio
 * support is unknown, so its speech needs `AI_TRANSCRIBE_*` / `AI_SPEAK_*`. Voyage, Cohere and Mistral serve
 * embeddings only; Mistral's chat is reached as `openai-compatible`.
 */
export const AI_PROVIDERS = {
  anthropic: { label: "Anthropic", defaultBaseUrl: "https://api.anthropic.com", services: ["chat"] },
  openai: { label: "OpenAI", defaultBaseUrl: "https://api.openai.com/v1", services: ["chat", "transcribe", "speak", "embed", "image"] },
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
export function isAiProviderId(value: string): value is AiProviderId {
  return Object.hasOwn(AI_PROVIDERS, value);
}
/**
 * Longest first, so a vendor's own prefix wins over a shorter one it shares. A `shared` prefix is one other
 * vendors and proxies also issue: it means OpenAI only while no `AI_BASE_URL` points elsewhere. Cohere and Mistral
 * keys have no prefix: name them with `AI_PROVIDER`.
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

/** Words a person reads after the provider's name ("OpenAI, from the key's prefix"). */
export type AiDetectionSource = "AI_PROVIDER" | "key prefix" | "AI_BASE_URL" | "ANTHROPIC_API_KEY" | "AI_EMBED_PROVIDER" | "AI_EMBED_BASE_URL";

export type AiProviderDetection =
  | { ok: true; provider: AiProviderId; via: AiDetectionSource }
  | { ok: false; reason: "unknown_provider" | "unrecognised_key" };

/**
 * Whose key this is, in this order: an explicit `AI_PROVIDER`; a vendor's own prefix (an `AI_BASE_URL` beside it
 * is a proxy); with `AI_BASE_URL`, an OpenAI-compatible server; a shared prefix's usual owner. Anything else is
 * refused.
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

