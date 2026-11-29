import { describe, expect, it, vi } from "vitest";
import { completeViaAnthropic, completeWithProvider, timeoutForOutputBudget } from "./service";
import { PROVIDERS } from "./providers";
import { BilledUpstreamError } from "./billed-error";

const CONFIG = { apiKey: "sk-test", baseUrl: "https://api.anthropic.com" };

/**
 * A Messages API 200 always carries `type`, typed content blocks and both
 * usage counters; the adapter now validates that shape rather than parsing by
 * hand, so the fields every fixture would otherwise repeat are defaulted here
 * and each test overrides only what it is about.
 */
function anthropicResponse(body: Record<string, unknown>, status = 200) {
  return new Response(
    JSON.stringify(
      status === 200
        ? { type: "message", usage: { input_tokens: 0, output_tokens: 0 }, ...body }
        : body,
    ),
    { status },
  );
}

describe("completeViaAnthropic", () => {
  it("captures token usage (incl. cache fields) and latency from the raw response", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({
        content: [{ type: "text", text: "hello there" }],
        usage: {
          input_tokens: 12,
          output_tokens: 34,
          cache_creation_input_tokens: 5,
          cache_read_input_tokens: 7,
        },
      }),
    ) as unknown as typeof fetch;

    const result = await completeViaAnthropic(
      CONFIG,
      "claude-sonnet-5",
      { system: "s", user: "u", maxTokens: 100, tier: "best" },
      fetchImpl,
    );

    expect(result.text).toBe("hello there");
    expect(result.usage).toEqual({
      inputTokens: 12,
      outputTokens: 34,
      cacheWriteTokens: 5,
      cacheReadTokens: 7,
    });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);

    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body.model).toBe("claude-sonnet-5");
  });

  /**
   * `clampMaxTokens` silently lowers a caller's budget to routing policy, so
   * the caller cannot tell a finished reply from one cut off at the ceiling.
   * A structured caller then reports unparseable JSON for what is really a
   * budget it never knew it exceeded — this flag is what lets it say so.
   */
  it("reports truncation when the model stops at max_tokens", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ content: [{ type: "text", text: '{"a": "b' }], stop_reason: "max_tokens" }),
    ) as unknown as typeof fetch;

    const result = await completeViaAnthropic(
      CONFIG,
      "claude-haiku-4-5",
      { system: "s", user: "u", maxTokens: 1024, tier: "fast" },
      fetchImpl,
    );

    expect(result.truncated).toBe(true);
  });

  it("does not report truncation on a normal end_turn", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ content: [{ type: "text", text: "done" }], stop_reason: "end_turn" }),
    ) as unknown as typeof fetch;

    const result = await completeViaAnthropic(
      CONFIG,
      "claude-haiku-4-5",
      { system: "s", user: "u", maxTokens: 1024, tier: "fast" },
      fetchImpl,
    );

    expect(result.truncated).toBe(false);
  });

  it("defaults absent cache-token fields to zero rather than throwing", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ content: [{ type: "text", text: "hi" }] }),
    ) as unknown as typeof fetch;

    const result = await completeViaAnthropic(
      CONFIG,
      "claude-haiku-4-5",
      { system: "s", user: "u", maxTokens: 10, tier: "fast" },
      fetchImpl,
    );

    expect(result.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
    });
  });

  it("enforces the schema by inlining the instruction, NOT via a native output_config param", async () => {
    // Regression: a native `output_config` param is not accepted on
    // anthropic-version 2023-06-01 (no beta header) — Anthropic rejected every
    // schema request with 400 invalid_request_error, so the schema must be
    // carried in the system prompt only.
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ content: [{ type: "text", text: '{"a":1}' }] }),
    ) as unknown as typeof fetch;

    await completeViaAnthropic(
      CONFIG,
      "claude-sonnet-5",
      {
        system: "SYS",
        user: "u",
        maxTokens: 10,
        tier: "best",
        schema: { name: "answer", schema: { type: "object" } },
      },
      fetchImpl,
    );

    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body.output_config).toBeUndefined();
    expect(body.response_format).toBeUndefined();
    expect(body.system).toContain("SYS");
    expect(body.system).toContain("Respond with ONLY a single JSON object");
  });

  it("forwards temperature to a model that accepts it, omits it otherwise", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ content: [{ type: "text", text: "ok" }] }),
    ) as unknown as typeof fetch;

    await completeViaAnthropic(
      CONFIG,
      "claude-haiku-4-5",
      { system: "s", user: "u", maxTokens: 10, tier: "fast", temperature: 0.2 },
      fetchImpl,
    );
    await completeViaAnthropic(
      CONFIG,
      "claude-haiku-4-5",
      { system: "s", user: "u", maxTokens: 10, tier: "fast" },
      fetchImpl,
    );

    const withTemp = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
    const without = JSON.parse((vi.mocked(fetchImpl).mock.calls[1]?.[1] as RequestInit).body as string);
    expect(withTemp.temperature).toBe(0.2);
    expect(without).not.toHaveProperty("temperature");
  });

  /**
   * Anthropic REMOVED the sampling parameters on its newest models: `temperature`
   * (and `top_p`/`top_k`) is rejected with a 400 by `claude-sonnet-5`,
   * `claude-opus-5` and `claude-opus-4-8` — three of the four Anthropic models
   * this gateway prices, and `claude-sonnet-5` is what routing policy hands the
   * `best` tier. Sending it there is a guaranteed failed call, so the adapter
   * drops it rather than forwarding a caller's temperature into a 400.
   *
   * The wire contract is unchanged: `temperature` stays a valid field on the
   * request, it simply cannot reach a vendor that refuses it.
   */
  it("drops temperature for a model whose vendor rejects sampling parameters", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ content: [{ type: "text", text: "ok" }] }),
    ) as unknown as typeof fetch;

    await completeViaAnthropic(
      CONFIG,
      "claude-sonnet-5",
      { system: "s", user: "u", maxTokens: 10, tier: "best", temperature: 0.2 },
      fetchImpl,
    );

    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body).not.toHaveProperty("temperature");
  });

  /**
   * Sonnet 5.5 and Haiku 5.5 return a 400 for any non-default temperature.
   * Corsac (0 and 0.3), Pampas (0.2) and Fennec (`PREDICTION_TEMPERATURE`) all
   * send one, so routing any of them to a 5.5 model would fail every call. The
   * gateway itself drops the value before the shared backend sees it, so the
   * wire never carries it.
   * `0` is the case most likely to slip through, because it is falsy. The
   * older models refuse sampling too, and the same list covers them.
   */
  it.each([
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
    "claude-sonnet-5",
    "claude-opus-5-5",
    "claude-opus-5",
    "claude-opus-4-8",
    "claude-fable-5",
  ])(
    "never forwards temperature to %s, while Haiku 4.5 still gets it",
    async (model) => {
      const fetchImpl = vi.fn(async () =>
        anthropicResponse({ content: [{ type: "text", text: "ok" }] }),
      ) as unknown as typeof fetch;
      const request = { system: "s", user: "u", maxTokens: 10, tier: "fast" as const, temperature: 0 };

      await completeViaAnthropic(CONFIG, model, request, fetchImpl);
      await completeViaAnthropic(CONFIG, "claude-haiku-4-5", request, fetchImpl);

      const wire = (n: number) => JSON.parse((vi.mocked(fetchImpl).mock.calls[n]?.[1] as RequestInit).body as string);
      expect(wire(0)).not.toHaveProperty("temperature");
      expect(wire(0).model).toBe(model);
      expect(wire(1).temperature).toBe(0);
    },
  );

  /**
   * Culpeo sends `effort: "low"` on replies and the gateway used to strip it, so
   * every reply ran at the vendor's default depth. It is honoured now, in the
   * one place the wire allows it: `output_config.effort`, never top level.
   */
  it.each([
    "claude-sonnet-5",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
    "claude-opus-5",
    "claude-opus-5-5",
    "claude-opus-4-8",
    "claude-fable-5",
  ])(
    "sends effort as output_config.effort to %s",
    async (model) => {
      const fetchImpl = vi.fn(async () =>
        anthropicResponse({ content: [{ type: "text", text: "ok" }] }),
      ) as unknown as typeof fetch;

      await completeViaAnthropic(
        CONFIG,
        model,
        { system: "s", user: "u", maxTokens: 10, tier: "fast", effort: "low" },
        fetchImpl,
      );

      const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
      expect(body.output_config).toEqual({ effort: "low" });
      expect(body).not.toHaveProperty("effort");
      // Effort alone must not turn on the native schema path or a thinking block.
      expect(body).not.toHaveProperty("thinking");
    },
  );

  it.each(["low", "medium", "high"] as const)("passes %s through unchanged", async (effort) => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ content: [{ type: "text", text: "ok" }] }),
    ) as unknown as typeof fetch;

    await completeViaAnthropic(
      CONFIG,
      "claude-sonnet-5",
      { system: "s", user: "u", maxTokens: 10, tier: "fast", effort },
      fetchImpl,
    );

    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body.output_config).toEqual({ effort });
  });

  // Haiku 4.5 answers `output_config.effort` with a 400. A guaranteed failed
  // metered call is worse than the effort being ignored, so the request is
  // byte-for-byte the one it would have been with no effort at all.
  it("ignores effort for a model that does not support it (Haiku 4.5)", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ content: [{ type: "text", text: "ok" }] }),
    ) as unknown as typeof fetch;
    const request = { system: "s", user: "u", maxTokens: 10, tier: "fast" as const };

    await completeViaAnthropic(CONFIG, "claude-haiku-4-5", { ...request, effort: "low" }, fetchImpl);
    await completeViaAnthropic(CONFIG, "claude-haiku-4-5", request, fetchImpl);

    const wire = (n: number) => (vi.mocked(fetchImpl).mock.calls[n]?.[1] as RequestInit).body as string;
    expect(JSON.parse(wire(0))).not.toHaveProperty("output_config");
    expect(wire(0)).toBe(wire(1));
  });

  it("ignores effort for a model this table has never heard of (allowlist, not denylist)", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ content: [{ type: "text", text: "ok" }] }),
    ) as unknown as typeof fetch;

    await completeViaAnthropic(
      CONFIG,
      "claude-some-future-model",
      { system: "s", user: "u", maxTokens: 10, tier: "fast", effort: "low" },
      fetchImpl,
    );

    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body).not.toHaveProperty("output_config");
  });

  it("leaves the wire body unchanged when no effort is asked for", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ content: [{ type: "text", text: "ok" }] }),
    ) as unknown as typeof fetch;

    await completeViaAnthropic(
      CONFIG,
      "claude-sonnet-5",
      { system: "s", user: "u", maxTokens: 10, tier: "fast" },
      fetchImpl,
    );

    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body).not.toHaveProperty("output_config");
    expect(body).not.toHaveProperty("effort");
  });

  it("does not let effort turn on native structured output (the schema stays inlined)", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ content: [{ type: "text", text: '{"a":1}' }] }),
    ) as unknown as typeof fetch;

    await completeViaAnthropic(
      CONFIG,
      "claude-sonnet-5",
      {
        system: "SYS",
        user: "u",
        maxTokens: 10,
        tier: "best",
        effort: "low",
        schema: { name: "answer", schema: { type: "object" } },
      },
      fetchImpl,
    );

    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body.output_config).toEqual({ effort: "low" });
    expect(body.system).toContain("Respond with ONLY a single JSON object");
  });

  it("never leaks the error body (attack: a 4xx body echoing input)", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("the client's transcript said: refund the invoice", { status: 400 }),
    ) as unknown as typeof fetch;

    await expect(
      completeViaAnthropic(CONFIG, "claude-sonnet-5", { system: "", user: "", maxTokens: 10, tier: "fast" }, fetchImpl),
    ).rejects.toThrow("anthropic_400");
  });

  it("maps a refusal stop_reason to a distinct, coded error", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ stop_reason: "refusal", content: [] }),
    ) as unknown as typeof fetch;

    await expect(
      completeViaAnthropic(CONFIG, "claude-sonnet-5", { system: "", user: "", maxTokens: 10, tier: "fast" }, fetchImpl),
    ).rejects.toThrow("anthropic_refusal");
  });

  // A refusal is still billed. The error carries what the vendor said it
  // charged, so the route's `failed` row keeps the spend inside the ceiling.
  it("carries a refused answer's billed usage on the error", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ stop_reason: "refusal", content: [], usage: { input_tokens: 900, output_tokens: 3 } }),
    ) as unknown as typeof fetch;

    const error = await completeViaAnthropic(CONFIG, "claude-sonnet-5", { system: "", user: "", maxTokens: 10, tier: "fast" }, fetchImpl).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BilledUpstreamError);
    expect((error as BilledUpstreamError).usage).toEqual({ inputTokens: 900, outputTokens: 3, cacheWriteTokens: 0, cacheReadTokens: 0 });
  });

  it("throws a coded error on an empty text body rather than returning one", async () => {
    const fetchImpl = vi.fn(async () => anthropicResponse({ content: [] })) as unknown as typeof fetch;

    await expect(
      completeViaAnthropic(CONFIG, "claude-sonnet-5", { system: "", user: "", maxTokens: 10, tier: "fast" }, fetchImpl),
    ).rejects.toThrow("anthropic_empty_response");
  });

  it("throws a coded error on a malformed 200 response rather than leaking the body (attack: non-JSON 2xx)", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("the client's transcript said: refund the invoice", { status: 200 }),
    ) as unknown as typeof fetch;

    await expect(
      completeViaAnthropic(CONFIG, "claude-sonnet-5", { system: "", user: "", maxTokens: 10, tier: "fast" }, fetchImpl),
    ).rejects.toThrow("anthropic_unparseable_response");
  });

  it("records a provider 500 as a coded failure, not a thrown raw body", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ error: { type: "overloaded_error" } }), { status: 500 }),
    ) as unknown as typeof fetch;

    await expect(
      completeViaAnthropic(CONFIG, "claude-sonnet-5", { system: "", user: "", maxTokens: 10, tier: "fast" }, fetchImpl),
    ).rejects.toThrow("anthropic_500:overloaded_error");
  });
});

describe("one gateway call is one upstream request", () => {
  it("never retries a 500: a retry would bill three calls against one usage row", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({ type: "error", error: { type: "api_error" } }, 500),
    ) as unknown as typeof fetch;

    await expect(
      completeViaAnthropic(
        CONFIG,
        "claude-sonnet-5",
        { system: "s", user: "u", maxTokens: 100, tier: "best" },
        fetchImpl,
      ),
    ).rejects.toThrow();

    // `NO_RETRY` in service.ts. A retry policy on a metered call means three
    // provider charges, one `failed` row in the ledger, and a spend ceiling
    // that under-counts by 3x on every upstream wobble.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("makes exactly one request on the success path", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({
        content: [{ type: "text", text: "ok" }],
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    ) as unknown as typeof fetch;

    await completeViaAnthropic(
      CONFIG,
      "claude-sonnet-5",
      { system: "s", user: "u", maxTokens: 100, tier: "best" },
      fetchImpl,
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("timeoutForOutputBudget", () => {
  it("never waits less than the old fixed 60s", () => {
    expect(timeoutForOutputBudget(0)).toBe(60_000);
    expect(timeoutForOutputBudget(1)).toBeGreaterThanOrEqual(60_000);
  });

  it("scales with the output budget so an 8k-token write-up is not aborted mid-generation", () => {
    // 60s + 4096 × 30ms = 182.88s — above the old fixed 60s that turned a
    // slow success into a failed usage row and a 502.
    expect(timeoutForOutputBudget(4096)).toBe(182_880);
  });

  it("caps at the 300s ceiling regardless of budget", () => {
    expect(timeoutForOutputBudget(8192)).toBe(300_000);
    expect(timeoutForOutputBudget(1_000_000)).toBe(300_000);
  });
});

describe("completeWithProvider never reaches a classifier", () => {
  it("refuses a systemone provider before any request (attack: a chat body billed at Jev)", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    await expect(
      completeWithProvider(
        PROVIDERS.typesafe,
        { apiKey: "ts", baseUrl: PROVIDERS.typesafe.defaultBaseUrl },
        "jev-1.13.0",
        { system: "s", user: "u", maxTokens: 10, tier: "fast" },
        fetchImpl,
      ),
    ).rejects.toThrow("typesafe_not_a_chat_provider");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("a tool-use turn reaches the vendor in its own dialect and comes back as the suite's blocks", () => {
  const TOOLS = [{ name: "lookup", description: "Find a thing", inputSchema: { type: "object", properties: { q: { type: "string" } } } }];
  const HISTORY = [
    { role: "user" as const, content: "find x" },
    { role: "assistant" as const, content: [{ type: "tool_use" as const, id: "call_1", name: "lookup", input: { q: "x" } }] },
    { role: "user" as const, content: [{ type: "tool_result" as const, toolUseId: "call_1", content: "found it" }] },
  ];

  it("Anthropic: tools, history and cache marks go out; a tool_use answer comes back", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse({
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "call_2", name: "lookup", input: { q: "y" } }],
        usage: { input_tokens: 5, output_tokens: 3 },
      }),
    ) as unknown as typeof fetch;
    const result = await completeViaAnthropic(
      CONFIG,
      "claude-sonnet-5",
      { system: "s", user: "", maxTokens: 100, tier: "best", messages: HISTORY, tools: TOOLS, toolChoice: { type: "auto" }, cache: true },
      fetchImpl,
    );
    expect(result).toMatchObject({ text: "", stopReason: "tool_use" });
    expect(result.content).toEqual([{ type: "tool_use", id: "call_2", name: "lookup", input: { q: "y" } }]);
    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body.tools[0]).toMatchObject({ name: "lookup", input_schema: TOOLS[0]!.inputSchema });
    expect(body.messages.at(-1)).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "found it", cache_control: { type: "ephemeral" } }] });
    expect(body.tool_choice).toEqual({ type: "auto" });
  });

  it("an OpenAI-dialect vendor: function tools go out; a tool_calls answer comes back", async () => {
    const groq = PROVIDERS.groq;
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            model: "llama",
            choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "call_2", type: "function", function: { name: "lookup", arguments: '{"q":"y"}' } }] }, finish_reason: "tool_calls" }],
            usage: { prompt_tokens: 5, completion_tokens: 3 },
          }),
          { status: 200 },
        ),
    ) as unknown as typeof fetch;
    const result = await completeWithProvider(
      groq,
      { apiKey: "gsk", baseUrl: groq.defaultBaseUrl },
      "llama-3.3-70b-versatile",
      { system: "s", user: "", maxTokens: 100, tier: "fast", messages: HISTORY, tools: TOOLS },
      fetchImpl,
    );
    expect(result).toMatchObject({ text: "", stopReason: "tool_use" });
    expect(result.content).toEqual([{ type: "tool_use", id: "call_2", name: "lookup", input: { q: "y" } }]);
    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body.tools[0]).toEqual({ type: "function", function: { name: "lookup", description: "Find a thing", parameters: TOOLS[0]!.inputSchema } });
    expect(body.messages.at(-1)).toEqual({ role: "tool", tool_call_id: "call_1", content: "found it" });
  });
});
