import { describe, expect, it } from "vitest";
import { checkProviderKey } from "./check-key";
import { PASTEABLE_PROVIDERS } from "./keys";
import { PROVIDERS } from "./providers";

/**
 * The pasted-key check, against a stand-in vendor. Every key here is a made-up string; none was ever issued.
 */

const KEY = "sk-made-up-0123456789abcdefghijklmnop";

type Call = { url: string; init: RequestInit };

function vendor(status: number): { fetcher: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response("{}", { status });
  }) as typeof fetch;
  return { fetcher, calls };
}

const at = (provider: keyof typeof PROVIDERS) => PROVIDERS[provider].defaultBaseUrl;

describe("checkProviderKey", () => {
  it("asks every vendor a key can be pasted for, at its own base URL, with one GET that carries no body", async () => {
    // Voyage has no read that needs a key and nothing else: its key is saved unchecked (the next test).
    for (const provider of PASTEABLE_PROVIDERS.filter((id) => id !== "voyage")) {
      const { fetcher, calls } = vendor(200);
      expect(await checkProviderKey(provider, KEY, { fetcher, baseUrl: at(provider) })).toBe("ok");
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url.startsWith(`${at(provider)}/`)).toBe(true);
      expect(calls[0]!.init.method).toBe("GET");
      expect(calls[0]!.init.body).toBeUndefined();
    }
  });

  it("saves a Voyage key unchecked, without asking Voyage anything", async () => {
    const { fetcher, calls } = vendor(200);
    expect(await checkProviderKey("voyage", KEY, { fetcher, baseUrl: at("voyage") })).toBe("unchecked");
    expect(calls).toHaveLength(0);
  });

  it("speaks each dialect's own header: x-api-key to Anthropic, a bearer token to the rest", async () => {
    const anthropic = vendor(200);
    await checkProviderKey("anthropic", KEY, { fetcher: anthropic.fetcher, baseUrl: at("anthropic") });
    expect(anthropic.calls[0]!.url).toBe("https://api.anthropic.com/v1/models");
    const sent = new Headers(anthropic.calls[0]!.init.headers);
    expect(sent.get("x-api-key")).toBe(KEY);
    expect(sent.get("anthropic-version")).toBe("2023-06-01");
    expect(sent.get("authorization")).toBeNull();

    const groq = vendor(200);
    await checkProviderKey("groq", KEY, { fetcher: groq.fetcher, baseUrl: at("groq") });
    expect(groq.calls[0]!.url).toBe("https://api.groq.com/openai/v1/models");
    expect(new Headers(groq.calls[0]!.init.headers).get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it("asks OpenRouter about the key itself: its model list answers anybody, so it would pass a made-up key", async () => {
    const { fetcher, calls } = vendor(200);
    await checkProviderKey("openrouter", KEY, { fetcher, baseUrl: at("openrouter") });
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/key");
  });

  it.each([401, 403, 400])("a key the vendor refuses (%i) is refused", async (status) => {
    expect(await checkProviderKey("anthropic", KEY, { fetcher: vendor(status).fetcher, baseUrl: at("anthropic") })).toBe("refused");
  });

  it.each([404, 429, 500, 503])("an answer that says nothing about the key (%i) is not a refusal", async (status) => {
    expect(await checkProviderKey("google", KEY, { fetcher: vendor(status).fetcher, baseUrl: at("google") })).toBe("unchecked");
  });

  it("a vendor that cannot be reached is not a refusal either", async () => {
    const fetcher = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await checkProviderKey("xai", KEY, { fetcher, baseUrl: at("xai") })).toBe("unchecked");
  });
});
