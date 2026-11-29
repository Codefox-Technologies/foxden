/**
 * The one place a provider id turns into a chat backend: Admin's gateway calls every vendor through it
 * (`products/admin/apps/auth/src/modules/llm/service.ts`). No product calls a vendor itself: AI goes through Admin's
 * gateway or is off (`./mode.ts`).
 *
 * Dependency-free (no zod, `node:*`).
 */

import { anthropicBackend, openAiChatBackend, type LlmBackend } from "./backend.ts";
import { AI_RETRY_POLICY, type AiRetryPolicy, type ModelTier } from "./core.ts";
import type { AiProviderId } from "./providers.ts";

/**
 * The shared backend for one provider, configured the way that provider wants it: the one place a provider id turns
 * into a wire dialect and its optional fields. Admin's gateway calls every vendor through it, and the conformance test runs exactly what the gateway runs.
 * `retry` defaults to {@link AI_RETRY_POLICY}.
 */
export function chatBackendFor(
  provider: AiProviderId,
  opts: {
    apiKey: string;
    models: Partial<Record<ModelTier, string>>;
    baseUrl: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    retry?: AiRetryPolicy;
  },
): LlmBackend {
  const { apiKey, models, baseUrl, timeoutMs, fetchImpl } = opts;
  const retry = opts.retry ?? AI_RETRY_POLICY;
  const common = { apiKey, models, baseUrl, timeoutMs, fetchImpl, retry };
  switch (provider) {
    case "anthropic":
      return anthropicBackend(common);
    case "openai":
      return openAiChatBackend({ ...common, name: "openai", structuredOutput: true, effortParam: "reasoning_effort", maxTokensParam: "max_completion_tokens" });
    case "google":
      return openAiChatBackend({ ...common, name: "google", structuredOutput: true, effortParam: "reasoning_effort" });
    case "openrouter":
      // Prompt and extract: OpenRouter fronts hundreds of models, and structured output is per model there.
      return openAiChatBackend({
        ...common,
        name: "openrouter",
        effortParam: "reasoning",
        headers: { "http-referer": "https://codefox.ai", "x-openrouter-title": "Codefox" },
      });
    case "groq":
      // Structured output and reasoning effort exist on some Groq models only: prompt and extract, no effort.
      return openAiChatBackend({ ...common, name: "groq" });
    case "xai":
      return openAiChatBackend({ ...common, name: "xai" });
    case "openai-compatible":
      return openAiChatBackend({ ...common, name: "openai-compatible", apiKeyHeader: true });
    case "voyage":
    case "cohere":
    case "mistral":
      // Embeddings only (`./providers.ts`): the gateway's routing never sends a chat model to one.
      throw new Error(`${provider} does not chat`);
  }
}
