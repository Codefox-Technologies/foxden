import { describe, expect, it, vi } from "vitest";
import {
  clampForModel,
  extractJsonObject,
  safeErrorCode,
  unwrapSchemaEnvelope,
} from "../src/ai/core.js";
import {
  adminGatewayBackend,
  anthropicBackend,
  openRouterBackend,
  toOpenRouterSlug,
} from "../src/ai/backend.js";
import { createLlmClient } from "../src/ai/client.js";
import type { LlmBackend } from "../src/ai/backend.js";
import { signBody, signedGatewayPayload, verifySignature } from "../src/contracts/hmac.js";

const stubBackend = (over: Partial<LlmBackend> = {}): LlmBackend => ({
  name: "stub",
  nativeJsonSchema: false,
  complete: async () => "ok",
  ...over,
});

describe("extractJsonObject", () => {
  it("pulls the object out of a fenced reply", () => {
    expect(extractJsonObject('Sure!\n```json\n{"a":1}\n```')).toBe('{"a":1}');
  });
  it("returns null rather than repairing broken JSON", () => {
    expect(extractJsonObject("{not json}")).toBeNull();
    expect(extractJsonObject("no braces here")).toBeNull();
  });
});

describe("safeErrorCode", () => {
  it("surfaces a code-shaped enum only", () => {
    expect(safeErrorCode("anthropic", 400, '{"error":{"type":"invalid_request_error"}}')).toBe(
      "anthropic_400:invalid_request_error",
    );
  });
  it("omits a non-JSON body, which could echo prompt content", () => {
    expect(safeErrorCode("gw", 500, "Bad input: 'the client said their budget is 40k'")).toBe("gw_500");
  });
  it("omits free-text codes", () => {
    expect(safeErrorCode("gw", 400, '{"code":"this has spaces"}')).toBe("gw_400");
  });
  // Admin's gateway refuses with `{"error":"<code>"}`. Before this was read, a
  // product saw a bare `admin_429` and could not tell "come back tomorrow"
  // from "the monthly bill is at its cap" from "an owner turned you off".
  it("surfaces the gateway's string `error` code", () => {
    expect(safeErrorCode("admin", 429, '{"error":"daily_call_limit_exceeded"}')).toBe(
      "admin_429:daily_call_limit_exceeded",
    );
    expect(safeErrorCode("admin", 403, '{"error":"app_disabled"}')).toBe("admin_403:app_disabled");
  });
  it("omits a free-text string `error` (attack: echoed input in a vendor's error string)", () => {
    expect(safeErrorCode("gw", 400, '{"error":"the client said their budget is 40k"}')).toBe("gw_400");
  });
  // Admin answers `provider_not_configured:<vendor>` when it holds no key for the vendor a tier routes to. Dropped
  // whole, it reached products as a bare `admin_503`, which they retry; it is an operator's fix, not an outage.
  it("keeps a code with its own `:` parts, such as admin's provider_not_configured:<vendor>", () => {
    expect(safeErrorCode("admin", 503, '{"error":"provider_not_configured:groq"}')).toBe("admin_503:provider_not_configured:groq");
    expect(safeErrorCode("admin", 503, '{"error":"gateway_not_configured"}')).toBe("admin_503:gateway_not_configured");
  });
  it("still omits anything that is not code-shaped around the colons, and anything past 64 characters", () => {
    expect(safeErrorCode("admin", 503, '{"error":"provider_not_configured: the key"}')).toBe("admin_503");
    expect(safeErrorCode("admin", 503, '{"error":"a::b"}')).toBe("admin_503");
    expect(safeErrorCode("admin", 503, '{"error":":leading"}')).toBe("admin_503");
    expect(safeErrorCode("admin", 503, JSON.stringify({ error: `code:${"x".repeat(64)}` }))).toBe("admin_503");
  });
});

describe("clampForModel", () => {
  it("keeps head and tail so wrap-up content survives", () => {
    const text = "START" + "x".repeat(5000) + "END";
    const out = clampForModel(text, 500);
    expect(out.startsWith("START")).toBe(true);
    expect(out.endsWith("END")).toBe(true);
    expect(out).toContain("truncated");
    expect(out.length).toBeLessThanOrEqual(500);
  });
  it("is a no-op under budget", () => {
    expect(clampForModel("short", 100)).toBe("short");
  });
});

describe("createLlmClient", () => {
  it("reports unconfigured with no backends and throws a recognizable code", async () => {
    const client = createLlmClient({ backends: [] });
    expect(client.configured).toBe(false);
    expect(client.provider).toBe("none");
    await expect(client.complete({ system: "", user: "", maxTokens: 10, tier: "fast" })).rejects.toThrow(
      "no_ai_provider_configured",
    );
  });

  it("falls through when the preference is unavailable, rather than degrading", () => {
    const a = stubBackend({ name: "a" });
    expect(createLlmClient({ backends: [a], preference: "tonecast" }).provider).toBe("a");
  });

  it("passes the schema straight through for a native backend", async () => {
    const complete: LlmBackend["complete"] = vi.fn(async () => '{"a":1}');
    const client = createLlmClient({
      backends: [stubBackend({ nativeJsonSchema: true, complete })],
    });
    await client.complete({
      system: "SYS",
      user: "U",
      maxTokens: 10,
      tier: "fast",
      schema: { name: "s", schema: { type: "object" } },
    });
    expect(vi.mocked(complete).mock.calls[0]?.[0].system).toBe("SYS");
  });

  it("appends the schema instruction and extracts for a non-native backend", async () => {
    const complete: LlmBackend["complete"] = vi.fn(async () => 'Here you go:\n```json\n{"a":1}\n```');
    const client = createLlmClient({ backends: [stubBackend({ complete })] });
    const out = await client.complete({
      system: "SYS",
      user: "U",
      maxTokens: 10,
      tier: "fast",
      schema: { name: "s", schema: { type: "object" } },
    });
    expect(vi.mocked(complete).mock.calls[0]?.[0].system).toContain("Respond with ONLY a single JSON object");
    expect(out).toBe('{"a":1}');
  });

  it("throws rather than returning half-parsed output", async () => {
    const client = createLlmClient({
      backends: [stubBackend({ name: "gw", complete: async () => "sorry, no json today" })],
    });
    await expect(
      client.complete({
        system: "",
        user: "",
        maxTokens: 10,
        tier: "fast",
        schema: { name: "s", schema: {} },
      }),
    ).rejects.toThrow("gw_schema_parse_failed");
  });
});

describe("anthropicBackend", () => {
  it("sends the schema as output_config without the name the Messages API rejects", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ content: [{ text: '{"hello":1}' }] }), { status: 200 }),
    ) as unknown as typeof fetch;
    const backend = anthropicBackend({ apiKey: "k", fetchImpl });
    const out = await backend.complete({
      system: "s",
      user: "u",
      maxTokens: 100,
      tier: "best",
      schema: { name: "n", schema: { type: "object" } },
    });
    expect(out).toBe('{"hello":1}');
    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
    // Anthropic 400s on output_config.format.name ("Extra inputs are not permitted").
    expect(body.output_config.format).toEqual({ type: "json_schema", schema: { type: "object" } });
  });

  it("never sends the caller's user id to the vendor (it is admin's attribution, nobody else's)", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ content: [{ text: "ok" }] }), { status: 200 }),
    ) as unknown as typeof fetch;
    const backend = anthropicBackend({ apiKey: "k", fetchImpl });
    await backend.complete({ system: "s", user: "u", maxTokens: 10, tier: "fast", externalUserId: "usr_1" });
    const raw = (vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string;
    expect(raw).not.toContain("usr_1");
  });

  it("carries effort and the schema format under the one output_config key", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ content: [{ text: "{}" }] }), { status: 200 }),
    ) as unknown as typeof fetch;
    const backend = anthropicBackend({ apiKey: "k", fetchImpl });
    await backend.complete({
      system: "s",
      user: "u",
      maxTokens: 10,
      tier: "fast",
      effort: "medium",
      schema: { name: "n", schema: { type: "object" } },
    });
    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body.output_config).toEqual({
      format: { type: "json_schema", schema: { type: "object" } },
      effort: "medium",
    });
  });
});

describe("unwrapSchemaEnvelope", () => {
  /**
   * `jsonSchemaInstruction` asks for 'a single JSON object named "X"', and
   * models routinely take the name literally and nest the payload one level
   * deep. Arctic's summarizeMeeting already hand-rolled this un-nesting;
   * Sidecar's observer did not, and normalized an envelope into nothing.
   */
  const OBSERVATION = {
    type: "object",
    properties: { now: { type: "array" }, scope: { type: "object" } },
    required: ["now", "scope"],
  };

  it("unwraps a payload nested under the schema name", () => {
    const enveloped = JSON.stringify({ sidecar_observation: { now: [], scope: {} } });
    expect(JSON.parse(unwrapSchemaEnvelope(enveloped, "sidecar_observation", OBSERVATION))).toEqual({
      now: [],
      scope: {},
    });
  });

  it("leaves a correctly shaped payload alone", () => {
    const direct = JSON.stringify({ now: [1], scope: { a: 1 } });
    expect(JSON.parse(unwrapSchemaEnvelope(direct, "sidecar_observation", OBSERVATION))).toEqual({
      now: [1],
      scope: { a: 1 },
    });
  });

  it("does NOT unwrap when the schema genuinely wants that key at the top", () => {
    // A schema whose own required key happens to match its name: unwrapping
    // here would destroy a valid reply, so the required-keys check must win.
    const schema = { type: "object", properties: { report: { type: "object" } }, required: ["report"] };
    const valid = JSON.stringify({ report: { body: "x" } });
    expect(JSON.parse(unwrapSchemaEnvelope(valid, "report", schema))).toEqual({ report: { body: "x" } });
  });
});

describe("adminGatewayBackend", () => {
  const SECRET = "app-secret";

  it("signs via the injected callback and never imports node:crypto directly", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          v: 1,
          text: "hi",
          provider: "admin",
          model: "claude-sonnet-5",
          usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 },
          latencyMs: 10,
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const backend = adminGatewayBackend({
      baseUrl: "https://admin.example.com",
      app: "recall",
      signRequest: (ts, app, path, body) => signBody(signedGatewayPayload(ts, app, path, body), SECRET),
      fetchImpl,
    });

    expect(backend.nativeJsonSchema).toBe(true);
    const out = await backend.complete({ system: "s", user: "u", maxTokens: 10, tier: "fast" });
    expect(out).toBe("hi");

    const [url, init] = vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://admin.example.com/api/llm/complete");
    const headers = init.headers as Record<string, string>;
    const rawBody = init.body as string;
    expect(
      verifySignature(
        signedGatewayPayload(headers["x-codefox-timestamp"] ?? "", "recall", "/api/llm/complete", rawBody),
        SECRET,
        headers["x-codefox-signature"] ?? null,
      ),
    ).toBe(true);
  });

  /**
   * The gateway enforces a schema by INLINING it into the system prompt
   * (admin's llm/service.ts) — it does not send Anthropic a native
   * `output_config`, because that 400s on `anthropic-version: 2023-06-01`.
   * So a schema reply routinely arrives wrapped in a markdown fence, and the
   * caller does `JSON.parse` on whatever this returns. Extraction is this
   * backend's job; without it every structured call in every product fails.
   */
  const schemaSpec = {
    name: "probe",
    schema: { type: "object", properties: { ok: { type: "string" } }, required: ["ok"] },
  };

  const replying = (text: string, truncated = false) =>
    vi.fn(async () =>
      new Response(
        JSON.stringify({
          v: 2,
          text,
          provider: "admin",
          model: "claude-haiku-4-5",
          usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 },
          latencyMs: 10,
          truncated,
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

  const gateway = (fetchImpl: typeof fetch) =>
    adminGatewayBackend({
      baseUrl: "https://admin.example.com",
      app: "recall",
      signRequest: (ts, app, path, body) => signBody(signedGatewayPayload(ts, app, path, body), SECRET),
      fetchImpl,
    });

  it("throws admin's no-key refusal with its vendor, so a product can tell it from an outage", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: "provider_not_configured:google" }), { status: 503 })) as unknown as typeof fetch;
    await expect(gateway(fetchImpl).complete({ system: "s", user: "u", maxTokens: 10, tier: "best" }))
      .rejects.toThrow(/^admin_503:provider_not_configured:google$/);
  });

  it("carries the caller's user id for attribution when given, and no such key otherwise", async () => {
    const fetchImpl = replying("hi");
    const backend = gateway(fetchImpl);
    await backend.complete({ system: "s", user: "u", maxTokens: 10, tier: "best", externalUserId: "usr_agent" });
    await backend.complete({ system: "s", user: "u", maxTokens: 10, tier: "best" });
    const bodyOf = (i: number) => JSON.parse((vi.mocked(fetchImpl).mock.calls[i] as [string, RequestInit])[1].body as string);
    expect(bodyOf(0).externalUserId).toBe("usr_agent");
    expect(bodyOf(1)).not.toHaveProperty("externalUserId");
  });

  it("returns parseable JSON when a schema reply arrives in a markdown fence", async () => {
    // The exact byte sequence production returned.
    const backend = gateway(replying('```json\n{"ok":"yes"}\n```'));
    const out = await backend.complete({
      system: "s",
      user: "u",
      maxTokens: 10,
      tier: "fast",
      schema: schemaSpec,
    });
    expect(() => JSON.parse(out)).not.toThrow();
    expect(JSON.parse(out)).toEqual({ ok: "yes" });
  });

  it("unwraps a fenced AND schema-name-enveloped reply", async () => {
    // Both defects at once — the exact shape production returned for Sidecar's
    // observer.
    const backend = gateway(replying('```json\n{\n  "probe": {\n    "ok": "yes"\n  }\n}\n```'));
    const out = await backend.complete({
      system: "s",
      user: "u",
      maxTokens: 10,
      tier: "fast",
      schema: {
        name: "probe",
        schema: { type: "object", properties: { ok: { type: "string" } }, required: ["ok"] },
      },
    });
    expect(JSON.parse(out)).toEqual({ ok: "yes" });
  });

  it("attack: a captured signature cannot be replayed against a different body", async () => {
    let capturedTimestamp = "";
    let capturedSignature = "";
    const fetchImpl = vi.fn(async (_url, init) => {
      const i = init as RequestInit;
      capturedTimestamp = (i.headers as Record<string, string>)["x-codefox-timestamp"] ?? "";
      capturedSignature = (i.headers as Record<string, string>)["x-codefox-signature"] ?? "";
      return new Response(
        JSON.stringify({
          v: 1,
          text: "hi",
          provider: "admin",
          model: "m",
          usage: { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 },
          latencyMs: 1,
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const backend = adminGatewayBackend({
      baseUrl: "https://admin.example.com",
      app: "recall",
      signRequest: (ts, app, path, body) => signBody(signedGatewayPayload(ts, app, path, body), SECRET),
      fetchImpl,
    });
    await backend.complete({ system: "s", user: "u", maxTokens: 10, tier: "fast" });

    // The captured signature is only valid for the exact body that was sent —
    // replaying it against a different (attacker-chosen) body must fail.
    const forgedBody = JSON.stringify({ v: 1, system: "s", user: "EVIL", maxTokens: 999, tier: "best" });
    expect(
      verifySignature(
        signedGatewayPayload(capturedTimestamp, "recall", "/api/llm/complete", forgedBody),
        SECRET,
        capturedSignature,
      ),
    ).toBe(false);
  });

  it("attack: a signature minted for one request path does not verify for another path", async () => {
    // Domain separation on path: the gateway and any future POST route sharing
    // this app secret must not accept a triple captured against one route as
    // valid for a different one, even with the identical body.
    const timestamp = "1700000000";
    const body = JSON.stringify({ v: 1, system: "s", user: "u", maxTokens: 10, tier: "fast" });
    const sig = signBody(signedGatewayPayload(timestamp, "recall", "/api/llm/complete", body), SECRET);
    expect(
      verifySignature(signedGatewayPayload(timestamp, "recall", "/api/apps/link", body), SECRET, sig),
    ).toBe(false);
  });

  it("attack: a signature minted for one app does not verify for a different app claiming the same body+path", async () => {
    // Domain separation on app id: a signature captured for `recall` must not
    // be replayable by (or against) a different app id sharing this secret,
    // even with the identical body and path.
    const timestamp = "1700000000";
    const path = "/api/llm/complete";
    const body = JSON.stringify({ v: 1, system: "s", user: "u", maxTokens: 10, tier: "fast" });
    const sig = signBody(signedGatewayPayload(timestamp, "recall", path, body), SECRET);
    expect(verifySignature(signedGatewayPayload(timestamp, "fennec", path, body), SECRET, sig)).toBe(false);
  });

  it("attack: an error body that echoes transcript-shaped text never reaches the thrown Error", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response("meeting transcript: the client said their Q4 budget is 40k", {
          status: 400,
        }),
    ) as unknown as typeof fetch;

    const backend = adminGatewayBackend({
      baseUrl: "https://admin.example.com",
      app: "recall",
      signRequest: (ts, app, path, body) => signBody(signedGatewayPayload(ts, app, path, body), SECRET),
      fetchImpl,
    });

    await expect(
      backend.complete({ system: "", user: "", maxTokens: 10, tier: "fast" }),
    ).rejects.toThrow(/^admin_400$/);
  });

  it("attack: the secret never appears in the URL or any header but the signature", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          v: 1,
          text: "hi",
          provider: "admin",
          model: "m",
          usage: { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 },
          latencyMs: 1,
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const backend = adminGatewayBackend({
      baseUrl: "https://admin.example.com",
      app: "recall",
      signRequest: (ts, app, path, body) => signBody(signedGatewayPayload(ts, app, path, body), SECRET),
      fetchImpl,
    });
    await backend.complete({ system: "s", user: "u", maxTokens: 10, tier: "fast" });

    const [url, init] = vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain(SECRET);
    const headers = init.headers as Record<string, string>;
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === "x-codefox-signature") continue;
      expect(value).not.toContain(SECRET);
    }
  });

  it("attack: the request carries no client-supplied model field", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          v: 1,
          text: "hi",
          provider: "admin",
          model: "m",
          usage: { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 },
          latencyMs: 1,
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const backend = adminGatewayBackend({
      baseUrl: "https://admin.example.com",
      app: "recall",
      signRequest: (ts, app, path, body) => signBody(signedGatewayPayload(ts, app, path, body), SECRET),
      fetchImpl,
    });
    // A caller cannot even express a model — CompletionRequest has no such
    // field — but assert the wire body directly so a future field addition to
    // CompletionRequest can't silently start forwarding one.
    await backend.complete({ system: "s", user: "u", maxTokens: 10, tier: "best", temperature: 0.2 });

    const [, init] = vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body).not.toHaveProperty("model");
    expect(body.tier).toBe("best");
    // v2 contract: temperature is forwarded on the wire.
    expect(body.v).toBe(2);
    expect(body.temperature).toBe(0.2);
  });

  it("reports Admin's evaluated answer as given, and leaves it absent when Admin did not say", async () => {
    const answering = (extra: Record<string, unknown>) =>
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            v: 2,
            text: "hi",
            provider: "admin",
            model: "claude-haiku-4-5",
            usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 },
            latencyMs: 1,
            ...extra,
          }),
          { status: 200 },
        ),
      ) as unknown as typeof fetch;
    const ask = (fetchImpl: typeof fetch) =>
      gateway(fetchImpl).completeDetailed!({ system: "s", user: "u", maxTokens: 10, tier: "fast" });

    expect((await ask(answering({ evaluated: true }))).evaluated).toBe(true);
    expect((await ask(answering({ evaluated: false }))).evaluated).toBe(false);
    // An Admin that predates the field: nothing is invented for it.
    expect(await ask(answering({}))).not.toHaveProperty("evaluated");
    // Anything but a boolean is not an answer.
    expect(await ask(answering({ evaluated: "yes" }))).not.toHaveProperty("evaluated");
  });

  it("forwards effort on the wire contract and omits it when unset", async () => {
    const fetchImpl = replying("hi");
    const backend = gateway(fetchImpl);
    await backend.complete({ system: "s", user: "u", maxTokens: 10, tier: "fast", effort: "low" });
    await backend.complete({ system: "s", user: "u", maxTokens: 10, tier: "fast" });
    const first = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit).body as string);
    const second = JSON.parse((vi.mocked(fetchImpl).mock.calls[1]?.[1] as RequestInit).body as string);
    expect(first.effort).toBe("low");
    expect(second).not.toHaveProperty("effort");
  });
});

describe("per-request timeoutMs", () => {
  /** A fetch that never resolves — it only rejects when its signal aborts. */
  const hangingFetch = ((_url: string, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    })) as unknown as typeof fetch;

  it("overrides the backend-construction default for a single call (attack: a long-budget completion killed at the one-size ceiling)", async () => {
    const backend = adminGatewayBackend({
      baseUrl: "https://admin.example",
      app: "recall",
      signRequest: () => "sha256=stub",
      timeoutMs: 60_000,
      fetchImpl: hangingFetch,
    });
    // Rejects in ~25ms only if the per-request value takes precedence; with
    // the old behaviour this call would sit until the 60s backend default.
    await expect(
      backend.complete({ system: "s", user: "u", maxTokens: 8192, tier: "best", timeoutMs: 25 }),
    ).rejects.toThrow(/timeout|abort/i);
  }, 2_000);
});

describe("completeDetailed", () => {
  const request = { system: "s", user: "u", maxTokens: 10, tier: "fast" as const };

  it("returns the backend's usage when the backend reports it", async () => {
    const backend: LlmBackend = {
      name: "stub",
      nativeJsonSchema: true,
      complete: async () => "hello",
      completeDetailed: async () => ({
        text: "hello", provider: "stub", model: "stub-1", latencyMs: 12,
        usage: { inputTokens: 3, outputTokens: 4, cacheWriteTokens: 0, cacheReadTokens: 0 },
      }),
    };
    const client = createLlmClient({ backends: [backend] });

    await expect(client.completeDetailed(request)).resolves.toMatchObject({
      text: "hello", model: "stub-1", usage: { inputTokens: 3, outputTokens: 4 },
    });
  });

  it("falls back to complete() and still reports the model it used", async () => {
    let calls = 0;
    const backend: LlmBackend = {
      name: "plain", nativeJsonSchema: false,
      complete: async () => { calls++; return "hi"; },
    };
    const client = createLlmClient({ backends: [backend] });

    const detailed = await client.completeDetailed(request);

    expect(calls).toBe(1);
    expect(detailed.text).toBe("hi");
    expect(detailed.provider).toBe("plain");
    expect(detailed.usage.inputTokens).toBe(0);
    expect(detailed.latencyMs).toBeGreaterThanOrEqual(0);
  });
});

/** Capture one request without a network call. */
function captureFetch(body: unknown = { content: [{ text: "ok" }] }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

const REQUEST = { tier: "best" as const, system: "s", user: "u", maxTokens: 100 };
function firstCall<T extends { init: RequestInit }>(calls: T[]): T {
  const call = calls[0];
  if (!call) throw new Error("expected the backend to have issued a request");
  return call;
}
const sentBody = (calls: { init: RequestInit }[]) =>
  JSON.parse(firstCall(calls).init.body as string);

describe("toOpenRouterSlug", () => {
  it("namespaces and dots the version, matching AcmeCRM's mapper", () => {
    expect(toOpenRouterSlug("claude-opus-4-8")).toBe("anthropic/claude-opus-4.8");
    expect(toOpenRouterSlug("claude-sonnet-5")).toBe("anthropic/claude-sonnet-5");
  });

  it("throws on an unmappable id rather than 404-ing at call time", () => {
    expect(() => toOpenRouterSlug("gpt-4")).toThrow(/unmappable_model/);
    expect(() => toOpenRouterSlug("claude-wrong-1")).toThrow(/unmappable_model/);
    expect(() => toOpenRouterSlug("  ")).toThrow(/empty_model/);
  });
});

describe("openRouterBackend", () => {
  it("posts the Anthropic Messages shape to /messages with a bearer key", async () => {
    const { calls, impl } = captureFetch();
    await openRouterBackend({ apiKey: "k", fetchImpl: impl }).complete(REQUEST);

    expect(firstCall(calls).url).toBe("https://openrouter.ai/api/v1/messages");
    const headers = firstCall(calls).init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer k");
    expect(headers["x-openrouter-title"]).toBe("Arctic");
    const body = sentBody(calls);
    expect(body.model).toBe("anthropic/claude-sonnet-5");
    expect(body.messages).toEqual([{ role: "user", content: "u" }]);
    expect(body.system).toBe("s");
  });

  it("forwards effort inside output_config, as the Anthropic-compatible endpoint expects", async () => {
    const { calls, impl } = captureFetch();
    await openRouterBackend({ apiKey: "k", fetchImpl: impl }).complete({ ...REQUEST, effort: "high" });
    expect(sentBody(calls).output_config).toEqual({ effort: "high" });
  });

  // The privacy gate. A legal/meeting-content deployment that asks for ZDR and
  // silently gets wide routing is the failure this pins: `zdr` alone still
  // permits providers that retain-but-do-not-train, so `data_collection: deny`
  // must ride with it or the pin does not mean what the operator thinks.
  it("sends zdr AND data_collection:deny together — never zdr alone", async () => {
    const { calls, impl } = captureFetch();
    await openRouterBackend({ apiKey: "k", routing: { zdr: true }, fetchImpl: impl }).complete(REQUEST);

    expect(sentBody(calls).provider).toEqual({ zdr: true, data_collection: "deny" });
  });

  it("carries provider order and a fallback pin", async () => {
    const { calls, impl } = captureFetch();
    await openRouterBackend({
      apiKey: "k",
      routing: { order: ["anthropic", "amazon-bedrock"], allowFallbacks: false },
      fetchImpl: impl,
    }).complete(REQUEST);

    expect(sentBody(calls).provider).toEqual({
      order: ["anthropic", "amazon-bedrock"],
      allow_fallbacks: false,
    });
  });
});
