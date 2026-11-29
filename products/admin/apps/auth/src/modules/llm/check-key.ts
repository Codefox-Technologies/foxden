import { providerCredentials } from "@/config/env";
import type { PasteableProviderId } from "./keys";
import { PROVIDERS } from "./providers";

/**
 * A pasted vendor key is asked about before it is saved.
 *
 * A made-up key used to be stored as it came: the page said the key was added, the getting-started step was done
 * and every product read as ready, until the first real call failed (end-to-end test, F25). One
 * authenticated GET to the vendor the key was placed with answers it. The request names no model and writes
 * nothing, so it costs nothing.
 *
 * Only the vendor's own refusal refuses. When it cannot be reached, or answers something that says nothing about
 * the key, the answer is `unchecked` and the caller saves the key and says so.
 */

/**
 * The path, under the vendor's base URL in `providers.ts`, of a request that needs a good key and nothing else:
 * the model list, except at OpenRouter, which shows that list to anybody and reads the key at `/key`.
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
  // Voyage has no read that needs nothing but a key, so its key is saved unchecked and said to be.
};

/** What each vendor answers a key it does not know: 401 for most, 400 from Google and xAI, 403 from some. */
const REFUSED = new Set([400, 401, 403]);

export type KeyCheck = "ok" | "refused" | "unchecked";

/** Ask `provider` whether `key` is one it accepts. Never throws, and never returns or logs the key or the answer's body. */
export async function checkProviderKey(
  provider: PasteableProviderId,
  key: string,
  opts: { fetcher?: typeof fetch; baseUrl?: string; timeoutMs?: number } = {},
): Promise<KeyCheck> {
  // The endpoint the gateway itself would call with this key; none when the gateway is switched off.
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
