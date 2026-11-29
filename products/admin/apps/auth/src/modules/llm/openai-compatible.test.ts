import { describe, expect, it, vi } from "vitest";
import { PROVIDERS } from "./providers";
import { completeViaOpenAiCompatible, completeWithProvider } from "./service";
import { BilledUpstreamError } from "./billed-error";

/**
 * The adapter every non-Anthropic vendor shares.
 *
 * Two things here are money, not plumbing: cached input must not be billed
 * twice (vendors report it as a subset of prompt tokens), and a provider's
 * error body must never reach a thrown Error — it can echo the caller's
 * transcript or CRM data into a log line.
 */

const CONFIG = { apiKey: "sk-test", baseUrl: "https://api.groq.com/openai/v1" };
const REQUEST = { system: "be brief", user: "hello", maxTokens: 100, tier: "fast" as const };

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const REPLY = {
  choices: [{ message: { content: "hi" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 10, completion_tokens: 5 },
};

describe("the request", () => {
  it("posts /chat/completions with a bearer key and system+user messages", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(REPLY));

    await completeViaOpenAiCompatible("groq", CONFIG, "llama-3.3-70b-versatile", REQUEST, fetchMock as never);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("llama-3.3-70b-versatile");
    expect(body.messages).toEqual([
      { role: "system", content: "be brief" },
      { role: "user", content: "hello" },
    ]);
    // Omitted, not sent as undefined — a vendor that validates strictly would
    // reject an explicit null temperature.
    expect("temperature" in body).toBe(false);
  });

  it("inlines a schema into the system prompt rather than sending response_format", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(REPLY));

    await completeViaOpenAiCompatible(
      "deepseek",
      CONFIG,
      "deepseek-chat",
      { ...REQUEST, schema: { name: "verdict", schema: { type: "object" } } },
      fetchMock as never,
    );

    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.messages[0].content).toContain("verdict");
    // Support for the native parameter is uneven across these vendors; sending
    // it would 400 on some for a feature the caller never asked for.
    expect("response_format" in body).toBe(false);
  });
});

describe("effort", () => {
  // `effort` is Anthropic's `output_config.effort`. An OpenAI-dialect vendor
  // spreads unknown providerOptions into its body, so it must never get one.
  it("never reaches a non-Anthropic vendor, on the wire or under its name", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(REPLY));

    await completeViaOpenAiCompatible(
      "groq",
      CONFIG,
      "llama-3.3-70b-versatile",
      { ...REQUEST, effort: "low" },
      fetchMock as never,
    );

    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(JSON.stringify(body)).not.toContain("effort");
    expect("output_config" in body).toBe(false);
  });
});

describe("usage accounting", () => {
  it("subtracts cached tokens from input so the same token is not billed twice", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        ...REPLY,
        usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 800 } },
      }),
    );

    const result = await completeViaOpenAiCompatible("groq", CONFIG, "m", REQUEST, fetchMock as never);

    expect(result.usage).toEqual({
      inputTokens: 200,
      outputTokens: 50,
      cacheWriteTokens: 0,
      cacheReadTokens: 800,
    });
  });

  it("reads DeepSeek's own cache-hit field name", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        ...REPLY,
        usage: { prompt_tokens: 300, completion_tokens: 10, prompt_cache_hit_tokens: 100 },
      }),
    );

    const result = await completeViaOpenAiCompatible("deepseek", CONFIG, "deepseek-chat", REQUEST, fetchMock as never);
    expect(result.usage.inputTokens).toBe(200);
    expect(result.usage.cacheReadTokens).toBe(100);
  });

  /**
   * A content-filtered OpenAI-dialect reply is a refusal, as Anthropic's is
   * (the suite's one completion contract). Its tokens are still billed, so
   * they ride on the error and the route meters the `failed` row with them:
   * on OpenRouter the vendor's cost is the only spend meter there is.
   */
  it("refuses a content-filtered reply but keeps what it cost", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: "partial" }, finish_reason: "content_filter" }],
        usage: { prompt_tokens: 5000, completion_tokens: 300, cost: 0.0034567 },
      }),
    );

    const error = await completeViaOpenAiCompatible(
      "openrouter", CONFIG, "openrouter/auto", REQUEST, fetchMock as never, true,
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BilledUpstreamError);
    expect((error as BilledUpstreamError).message).toBe("openrouter_refusal");
    expect((error as BilledUpstreamError).usage.inputTokens).toBe(5000);
    expect((error as BilledUpstreamError).usage.outputTokens).toBe(300);
    expect((error as BilledUpstreamError).providerCostMicroUsd).toBe(3457);
  });

  it("keeps DeepSeek's and Moonshot's own names in their error codes", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ error: { code: "invalid_api_key" } }, 401));
    await expect(
      completeViaOpenAiCompatible("deepseek", CONFIG, "deepseek-chat", REQUEST, fetchMock as never),
    ).rejects.toThrow(/^deepseek_401:invalid_api_key$/);
  });

  it("reports truncation when the model stopped at the length ceiling", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: "half a th" }, finish_reason: "length" }], usage: {} }),
    );
    const result = await completeViaOpenAiCompatible("xai", CONFIG, "grok-4", REQUEST, fetchMock as never);
    expect(result.truncated).toBe(true);
  });
});

describe("failures never leak the provider's body", () => {
  it("throws a code-shaped string on a non-2xx, not the echoed input", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        { error: { code: "rate_limit_exceeded", message: "your prompt began: Bastian said the deal is..." } },
        429,
      ),
    );

    await expect(
      completeViaOpenAiCompatible("groq", CONFIG, "m", REQUEST, fetchMock as never),
    ).rejects.toThrow(/^groq_429:rate_limit_exceeded$/);
  });

  it("throws a fixed code when a 2xx body is not JSON", async () => {
    const fetchMock = vi.fn(async () => new Response("<html>the transcript said…</html>", { status: 200 }));
    await expect(
      completeViaOpenAiCompatible("moonshot", CONFIG, "m", REQUEST, fetchMock as never),
    ).rejects.toThrow("moonshot_unparseable_response");
  });

  it("refuses an empty completion rather than returning a blank string", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ choices: [{ message: { content: "   " } }] }));
    await expect(
      completeViaOpenAiCompatible("google", CONFIG, "gemini-2.5-flash", REQUEST, fetchMock as never),
    ).rejects.toThrow("google_empty_response");
  });
});

describe("dispatch", () => {
  it("sends Anthropic models to the Messages API and everyone else to /chat/completions", async () => {
    const anthropicFetch = vi.fn(async () =>
      jsonResponse({
        type: "message",
        content: [{ type: "text", text: "hi" }],
        usage: { input_tokens: 0, output_tokens: 0 },
        stop_reason: "end_turn",
      }),
    );
    const groqFetch = vi.fn(async () => jsonResponse(REPLY));

    await completeWithProvider(PROVIDERS.anthropic, CONFIG, "claude-haiku-4-5", REQUEST, anthropicFetch as never);
    await completeWithProvider(PROVIDERS.groq, CONFIG, "llama-3.3-70b-versatile", REQUEST, groqFetch as never);

    expect((anthropicFetch.mock.calls[0] as unknown as [string])[0]).toContain("/v1/messages");
    expect((groqFetch.mock.calls[0] as unknown as [string])[0]).toContain("/chat/completions");
  });
});

/**
 * OpenRouter is the one vendor with no local rate table, so the cost it
 * reports IS the meter. Getting this wrong is not a display bug: an unpriced
 * call contributes nothing to the monthly spend ceiling, so a silently
 * dropped cost is an uncapped route.
 */
describe("vendor-reported cost", () => {
  it("asks for cost accounting only when the vendor reports it", async () => {
    const withCost = vi.fn(async () => jsonResponse(REPLY));
    const withoutCost = vi.fn(async () => jsonResponse(REPLY));

    await completeWithProvider(PROVIDERS.openrouter, CONFIG, "openrouter/auto", REQUEST, withCost as never);
    await completeWithProvider(PROVIDERS.groq, CONFIG, "llama-3.3-70b-versatile", REQUEST, withoutCost as never);

    const askBody = JSON.parse((withCost.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    const plainBody = JSON.parse((withoutCost.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(askBody.usage).toEqual({ include: true });
    expect("usage" in plainBody).toBe(false);
  });

  it("converts a reported USD cost to integer micro-USD", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ ...REPLY, usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.00123456 } }),
    );

    const result = await completeViaOpenAiCompatible(
      "openrouter", CONFIG, "openrouter/auto", REQUEST, fetchMock as never, true,
    );

    // Half-up to the whole micro-USD, the same unit and rounding as pricing.ts.
    expect(result.providerCostMicroUsd).toBe(1235);
  });

  it("omits the cost entirely when the vendor did not report one", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(REPLY));
    const result = await completeViaOpenAiCompatible(
      "openrouter", CONFIG, "openrouter/auto", REQUEST, fetchMock as never, true,
    );
    // Undefined, never 0 — a missing cost must stay visibly unpriced rather
    // than report a free call.
    expect(result.providerCostMicroUsd).toBeUndefined();
  });

  it("ignores a nonsense cost rather than metering it", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ ...REPLY, usage: { cost: Number.NaN } }),
    );
    const result = await completeViaOpenAiCompatible(
      "openrouter", CONFIG, "openrouter/auto", REQUEST, fetchMock as never, true,
    );
    expect(result.providerCostMicroUsd).toBeUndefined();
  });
});
