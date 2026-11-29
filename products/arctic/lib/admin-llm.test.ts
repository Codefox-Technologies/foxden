import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// lib/admin-llm.ts is `import "server-only"`; stub it so vitest can load the
// module (same pattern as lib/anthropic-enhance.test.ts).
vi.mock("server-only", () => ({}));

const { adminGatewayConfigured, adminLlmBackend, classify, ADMIN_CLASSIFY_UNCONFIGURED } = await import("./admin-llm");
const { verifySignature, signedGatewayPayload, signBody } = await import(
  "@codefox/shared/contracts/hmac.ts"
);

const GATEWAY_PATH = "/api/llm/complete";

const ORIGIN = "https://admin.codefox.test";
const SECRET = "test-feed-secret";

describe("adminGatewayConfigured", () => {
  const original = { ...process.env };

  afterEach(() => {
    process.env = { ...original };
  });

  it("is false with neither env var set", () => {
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    expect(adminGatewayConfigured()).toBe(false);
  });

  it("is false with only one of the two set", () => {
    process.env.CODEFOX_AUTH_ORIGIN = ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    expect(adminGatewayConfigured()).toBe(false);
  });

  it("is true with both set", () => {
    process.env.CODEFOX_AUTH_ORIGIN = ORIGIN;
    process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
    expect(adminGatewayConfigured()).toBe(true);
  });
});

describe("adminLlmBackend", () => {
  const original = { ...process.env };

  beforeEach(() => {
    process.env.CODEFOX_AUTH_ORIGIN = ORIGIN;
    process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
  });

  afterEach(() => {
    process.env = { ...original };
    vi.unstubAllGlobals();
  });

  it("returns null when the (reused access-feed) env vars are unset", () => {
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    expect(adminLlmBackend()).toBeNull();
  });

  it("signs a request that verifies against shared's own verifySignature with the same secret", async () => {
    let sentBody = "";
    let sentTimestamp = "";
    let sentSignature = "";

    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      sentBody = init.body as string;
      const headers = init.headers as Record<string, string>;
      sentTimestamp = headers["x-codefox-timestamp"];
      sentSignature = headers["x-codefox-signature"];
      return new Response(
        JSON.stringify({
          v: 1,
          text: "hello",
          provider: "admin",
          model: "claude-sonnet-5",
          usage: { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0 },
          latencyMs: 1,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const backend = adminLlmBackend();
    expect(backend).not.toBeNull();
    const text = await backend!.complete({
      system: "sys",
      user: "hi",
      maxTokens: 100,
      tier: "fast",
    });
    expect(text).toBe("hello");

    // The round-trip check that catches a raw-body-vs-re-serialized bug: sign
    // over the EXACT bytes fetch was called with, not a re-parsed copy.
    expect(
      verifySignature(
        signedGatewayPayload(sentTimestamp, "recall", GATEWAY_PATH, sentBody),
        SECRET,
        sentSignature,
      ),
    ).toBe(true);

    // A signature captured for one body must not verify against a different
    // one (catches the replay-into-another-payload bug, not just "any string
    // signs").
    const tamperedBody = sentBody.replace('"tier":"fast"', '"tier":"best"');
    expect(
      verifySignature(
        signedGatewayPayload(sentTimestamp, "recall", GATEWAY_PATH, tamperedBody),
        SECRET,
        sentSignature,
      ),
    ).toBe(false);

    // Wrong secret must not verify, even against the exact same bytes.
    expect(
      verifySignature(
        signedGatewayPayload(sentTimestamp, "recall", GATEWAY_PATH, sentBody),
        "wrong-secret",
        sentSignature,
      ),
    ).toBe(false);

    // Domain separation: a signature minted for "recall" must not verify as
    // if it had been minted for a different app claiming the same body+path.
    expect(
      verifySignature(
        signedGatewayPayload(sentTimestamp, "fennec", GATEWAY_PATH, sentBody),
        SECRET,
        sentSignature,
      ),
    ).toBe(false);

    // Sanity: signBody with the real secret over the same payload reproduces
    // the header exactly (not just "verifies", but IS the same signature).
    expect(
      signBody(signedGatewayPayload(sentTimestamp, "recall", GATEWAY_PATH, sentBody), SECRET),
    ).toBe(sentSignature);
  });
});

describe("classify (the gateway's /api/llm/classify, Jev behind it)", () => {
  const original = { ...process.env };
  const QUESTIONS = { needs_answer: { type: "noul" as const, instructions: "Did the prospect ask?" } };

  afterEach(() => {
    process.env = { ...original };
    vi.unstubAllGlobals();
  });

  it("throws a code-shaped provider_not_configured error, without any network, when the gateway is unset", async () => {
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(classify({ state: {}, questions: QUESTIONS, tier: "decide" })).rejects.toThrow(
      ADMIN_CLASSIFY_UNCONFIGURED,
    );
    expect(ADMIN_CLASSIFY_UNCONFIGURED).toMatch(/^[\w.-]+:provider_not_configured$/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts to /api/llm/classify as app recall, signed over the exact bytes sent", async () => {
    process.env.CODEFOX_AUTH_ORIGIN = ORIGIN;
    process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
    let sentUrl = "";
    let sentBody = "";
    let headers: Record<string, string> = {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        sentUrl = url;
        sentBody = init.body as string;
        headers = init.headers as Record<string, string>;
        return new Response(
          JSON.stringify({
            answers: { needs_answer: { type: "noul", noul: 0.9 } },
            model: "jev-1.13.0",
            provider: "typesafe",
            latencyMs: 210,
            usage: { inputTokens: 40, outputTokens: 0 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
    const result = await classify({ state: { transcript: [] }, questions: QUESTIONS, tier: "decide" });
    expect(result.answers.needs_answer).toEqual({ type: "noul", noul: 0.9 });
    expect(sentUrl).toBe(`${ORIGIN}/api/llm/classify`);
    expect(headers["x-codefox-app"]).toBe("recall");
    expect(
      verifySignature(
        signedGatewayPayload(headers["x-codefox-timestamp"], "recall", "/api/llm/classify", sentBody),
        SECRET,
        headers["x-codefox-signature"],
      ),
    ).toBe(true);
  });
});

/**
 * Connected is not ready: a fresh Codefox Admin holds no vendor
 * key and every call answers 503, so an AI control is drawn on `aiReady(tier)`,
 * the suite's one readiness check, signed as "recall" with the feed secret.
 */
describe("aiReady", () => {
  const original = { ...process.env };
  const status = (fast: boolean, best: boolean) => ({
    v: 1,
    limit: { allowed: true },
    limits: { enabled: true, dailyCallLimit: 500, dailyCalls: 0, monthlySpendLimitUsd: null, monthlySpendUsd: 0, configured: false },
    tiers: [
      { tier: "fast", model: "m-fast", configured: fast },
      { tier: "best", model: "m-best", configured: best },
    ],
    transcription: [],
  });

  beforeEach(async () => {
    (await import("@codefox/shared/ai")).forgetGatewayStatus();
  });

  afterEach(() => {
    process.env = { ...original };
  });

  it("is false without the gateway env, and asks nothing", async () => {
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const { aiReady } = await import("./admin-llm");
    expect(await aiReady("fast", { fetchImpl })).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("is true only for a tier whose key the gateway holds, from one signed status call", async () => {
    process.env.CODEFOX_AUTH_ORIGIN = ORIGIN;
    process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
    const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      seen.push({ url: String(url), headers: init.headers as Record<string, string>, body: String(init.body) });
      return new Response(JSON.stringify(status(true, false)), { status: 200 });
    }) as unknown as typeof fetch;
    const { aiReady } = await import("./admin-llm");

    expect(await aiReady("fast", { fetchImpl })).toBe(true);
    expect(await aiReady("best", { fetchImpl })).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe(`${ORIGIN}/api/llm/status`);
    const { headers, body } = seen[0]!;
    expect(headers["x-codefox-app"]).toBe("recall");
    expect(
      verifySignature(
        signedGatewayPayload(headers["x-codefox-timestamp"]!, "recall", "/api/llm/status", body),
        SECRET,
        headers["x-codefox-signature"],
      ),
    ).toBe(true);
  });
});
