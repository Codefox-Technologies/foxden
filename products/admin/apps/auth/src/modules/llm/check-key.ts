import { providerCredentials } from "@/config/env";
import type { PasteableProviderId } from "./keys";
import { PROVIDERS } from "./providers";

/**
 * A pasted key is asked about before it is saved, with one authenticated GET that names no model and costs
 * nothing. Only the vendor's own refusal refuses; when it cannot be reached the answer is `unchecked`, and the
 * caller saves the key and says so.
 */

/**
 * A request that needs a good key and nothing else: the model list, except at OpenRouter, which shows that
 * list to anybody and reads the key at `/key`.
 */
const CHECK_PATH: Partial<Record<PasteableProviderId, string>> = {
  anthropic: "/v1/models",
  groq: "/models",
  xai: "/models",
  google: "/models",
  deepseek: "/models",
  moonshot: "/models",
  openrouter: "/key",
  openai: "/models",
  // Voyage has no read that needs nothing but a key, so its key is saved unchecked.
};

/** 401 for most, 400 from Google and xAI, 403 from some. */
const REFUSED = new Set([400, 401, 403]);

export type KeyCheck = "ok" | "refused" | "unchecked";

/** Never throws, and never returns or logs the key or the answer's body. */
export async function checkProviderKey(
  provider: PasteableProviderId,
  key: string,
  opts: { fetcher?: typeof fetch; baseUrl?: string; timeoutMs?: number } = {},
): Promise<KeyCheck> {
  const baseUrl = opts.baseUrl ?? providerCredentials(provider, new Map([[provider, key]]))?.baseUrl;
  const path = CHECK_PATH[provider];
  if (!baseUrl || !path) return "unchecked";
  const headers: Record<string, string> =
    PROVIDERS[provider].kind === "anthropic"
      ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
      : { authorization: `Bearer ${key}` };
  try {
    const response = await (opts.fetcher ?? fetch)(`${baseUrl.replace(/\/+$/, "")}${path}`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    if (response.ok) return "ok";
    return REFUSED.has(response.status) ? "refused" : "unchecked";
  } catch {
    return "unchecked";
  }
}
