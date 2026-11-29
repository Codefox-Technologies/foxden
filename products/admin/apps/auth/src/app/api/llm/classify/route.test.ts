import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { signBody, signedGatewayPayload, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { AI_CLASSIFY_CONTRACT_VERSION } from "@codefox/shared/ai/core.ts";
import type { ClassifyQuestion } from "@codefox/shared/ai/core.ts";
import { DEFAULT_LIMITS } from "@/modules/llm/limits";

const PATH = "/api/llm/classify";
const SECRET = "recall-secret-at-least-32-chars-long";

const feedSecretFor = vi.fn<(app: string) => string | null>();
const providerCredentials = vi.fn<(id: string) => { apiKey: string; baseUrl: string } | null>();
vi.mock("@/config/env", () => ({
  feedSecretFor: (app: string) => feedSecretFor(app),
  providerCredentials: (id: string) => providerCredentials(id),
  verifyFeedSignature: (app: string, payload: string, header: string | null) => {
    const secret = feedSecretFor(app);
    return secret !== null && verifySignature(payload, secret, header);
  },
}));

vi.mock("@/db/client", () => ({ db: {} }));

const resolveClassifyRouting = vi.fn();
vi.mock("@/modules/llm/policy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/policy")>();
  return { ...actual, resolveClassifyRouting: (...args: unknown[]) => resolveClassifyRouting(...args) };
});

const usageEnforcementSnapshot = vi.fn();
vi.mock("@/modules/llm/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/queries")>();
  return { ...actual, usageEnforcementSnapshot: (...args: unknown[]) => usageEnforcementSnapshot(...args) };
});

// The DB read only — `evaluateLimits` stays real, as on /complete.
const resolveAppLimits = vi.fn();
vi.mock("@/modules/llm/limits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/limits")>();
  return { ...actual, resolveAppLimits: (...args: unknown[]) => resolveAppLimits(...args) };
});

const beginUsage = vi.fn();
const finishUsage = vi.fn();
vi.mock("@/modules/llm/usage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/usage")>();
  return {
    ...actual,
    beginUsage: (...args: unknown[]) => beginUsage(...args),
    finishUsage: (...args: unknown[]) => finishUsage(...args),
  };
});

// The real adapter runs; only the network under it is a double. `fetch` is
// the global the adapter defaults to, and tests/no-network.ts makes an
// unmocked one throw.
const vendorFetch = vi.fn<typeof fetch>();

const { POST } = await import("./route");

const QUESTIONS: Record<string, ClassifyQuestion> = {
  objection: { type: "noul", instructions: "Did they object?" },
  stage: { type: "choice", instructions: "Which stage?", criteria: { discovery: null, close: "asking to sign" } },
  mood: { type: "score", instructions: "How warm?", criteria: ["cold", "neutral", "warm"] },
};

const TRANSCRIPT = "Customer: honestly the price is a dealbreaker for us";

const VALID_BODY = {
  v: AI_CLASSIFY_CONTRACT_VERSION,
  state: TRANSCRIPT,
  questions: QUESTIONS,
  tier: "decide",
  requestId: "req-c1",
};

const VENDOR_OK = {
  model: "jev-1.13.0",
  answers: {
    objection: { type: "noul", noul: 0.93 },
    stage: { type: "choice", choice: "close", probabilities: { discovery: 0.3, close: 0.7 }, confidence: 0.7 },
    mood: { type: "score", score: 0, legend: { "0": "cold" }, probabilities: { "0": 0.8, "1": 0.1, "2": 0.1 }, confidence: 0.8 },
  },
  usage: { input_tokens: 2_000_000, output_tokens: 3 },
};

interface BuildOpts {
  app?: string | null;
  body?: unknown;
  raw?: string;
  secret?: string;
  path?: string;
  timestamp?: string;
  signature?: string;
  headers?: Record<string, string>;
}

function buildRequest(opts: BuildOpts = {}): Request {
  const raw = opts.raw ?? JSON.stringify(opts.body ?? VALID_BODY);
  const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000).toString();
  const app = opts.app === undefined ? "recall" : opts.app;
  const signature =
    opts.signature ?? signBody(signedGatewayPayload(timestamp, app ?? "recall", opts.path ?? PATH, raw), opts.secret ?? SECRET);
  return new Request(`https://admin.example.com${PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(app === null ? {} : { "x-codefox-app": app }),
      "x-codefox-timestamp": timestamp,
      "x-codefox-signature": signature,
      ...opts.headers,
    },
    body: raw,
  });
}

const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vendorFetch);
  feedSecretFor.mockImplementation((app) => (app === "recall" || app === "fennec" ? SECRET : null));
  providerCredentials.mockImplementation((id) =>
    id === "typesafe" ? { apiKey: "ts-key", baseUrl: "https://api.typesafe.ai/v1" } : null,
  );
  resolveClassifyRouting.mockResolvedValue({ model: "jev-1.13.0" });
  usageEnforcementSnapshot.mockResolvedValue({ dailyCalls: 0, monthlySpendMicroUsd: 0 });
  resolveAppLimits.mockResolvedValue(DEFAULT_LIMITS);
  beginUsage.mockResolvedValue({ id: "llu_c1" });
  finishUsage.mockResolvedValue(undefined);
  vendorFetch.mockImplementation(async () => new Response(JSON.stringify(VENDOR_OK), { status: 200 }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/llm/classify — authentication (same gate as /complete)", () => {
  it("refuses an unknown app", async () => {
    const res = await POST(buildRequest({ app: "not-an-app" }));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("unknown_app");
  });

  it("refuses an app with no feed secret", async () => {
    const res = await POST(buildRequest({ app: "management" }));
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("no_feed_secret");
  });

  it("refuses a missing or stale timestamp", async () => {
    expect(await errorOf(await POST(buildRequest({ timestamp: "abc" })))).toBe("bad_timestamp");
    const stale = await POST(buildRequest({ timestamp: String(Math.floor(Date.now() / 1000) - 3600) }));
    expect(stale.status).toBe(401);
    expect(await errorOf(stale)).toBe("stale_request");
  });

  it("refuses a wrong secret", async () => {
    const res = await POST(buildRequest({ secret: "some-other-secret-at-least-32-chars" }));
    expect(res.status).toBe(401);
    expect(await errorOf(res)).toBe("bad_signature");
  });

  it("refuses a signature minted for /api/llm/complete (attack: cross-route replay)", async () => {
    const res = await POST(buildRequest({ path: "/api/llm/complete" }));
    expect(res.status).toBe(401);
    expect(await errorOf(res)).toBe("bad_signature");
  });

  it("refuses a signature minted for another app (attack: cross-app replay)", async () => {
    const raw = JSON.stringify(VALID_BODY);
    const ts = Math.floor(Date.now() / 1000).toString();
    const signature = signBody(signedGatewayPayload(ts, "fennec", PATH, raw), SECRET);
    const res = await POST(buildRequest({ raw, timestamp: ts, signature }));
    expect(res.status).toBe(401);
    expect(await errorOf(res)).toBe("bad_signature");
  });

  it("refuses a tampered body", async () => {
    const ts = Math.floor(Date.now() / 1000).toString();
    const signature = signBody(signedGatewayPayload(ts, "recall", PATH, JSON.stringify(VALID_BODY)), SECRET);
    const res = await POST(buildRequest({ body: { ...VALID_BODY, state: "tampered" }, timestamp: ts, signature }));
    expect(res.status).toBe(401);
  });

  it.each(["x-api-key", "anthropic-version", "authorization"])(
    "refuses a provider-shaped %s header (attack: smuggling a second credential)",
    async (header) => {
      const res = await POST(buildRequest({ headers: { [header]: "Bearer smuggled" } }));
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toBe("provider_header_forbidden");
    },
  );

  it("refuses an oversized body before reading it", async () => {
    const res = await POST(buildRequest({ headers: { "content-length": "5000000" } }));
    expect(res.status).toBe(413);
    expect(await errorOf(res)).toBe("payload_too_large");
    expect(feedSecretFor).not.toHaveBeenCalled();
  });
});

describe("POST /api/llm/classify — body validation", () => {
  const refusedWith = async (body: unknown, code: string, status = 400) => {
    const res = await POST(buildRequest({ body }));
    expect(res.status).toBe(status);
    expect(await errorOf(res)).toBe(code);
    expect(beginUsage).not.toHaveBeenCalled();
    expect(vendorFetch).not.toHaveBeenCalled();
  };

  it("refuses an unknown contract version", async () => {
    await refusedWith({ ...VALID_BODY, v: 2 }, "contract_version_mismatch");
  });

  it("refuses non-JSON", async () => {
    const res = await POST(buildRequest({ raw: "not json" }));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe("bad_body");
  });

  it("refuses a chat tier on the classify route", async () => {
    await refusedWith({ ...VALID_BODY, tier: "fast" }, "bad_body");
  });

  it("refuses empty questions", async () => {
    await refusedWith({ ...VALID_BODY, questions: {} }, "bad_body");
  });

  it("refuses more than 32 questions", async () => {
    const many = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`q${i}`, { type: "noul", instructions: "?" }]));
    await refusedWith({ ...VALID_BODY, questions: many }, "bad_body");
  });

  it("accepts exactly 32 questions", async () => {
    const many = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`q${i}`, { type: "noul", instructions: "?" }]));
    const answers = Object.fromEntries(Object.keys(many).map((id) => [id, { type: "noul", noul: 0.5 }]));
    vendorFetch.mockResolvedValue(new Response(JSON.stringify({ ...VENDOR_OK, answers }), { status: 200 }));
    const res = await POST(buildRequest({ body: { ...VALID_BODY, questions: many } }));
    expect(res.status).toBe(200);
  });

  it("refuses a choice question with no options", async () => {
    await refusedWith({ ...VALID_BODY, questions: { c: { type: "choice", instructions: "?", criteria: {} } } }, "bad_body");
  });

  it("refuses a choice question with more than 255 options", async () => {
    const criteria = Object.fromEntries(Array.from({ length: 256 }, (_, i) => [`o${i}`, null]));
    await refusedWith({ ...VALID_BODY, questions: { c: { type: "choice", instructions: "?", criteria } } }, "bad_body");
  });

  it("refuses a score question with fewer than 2 or more than 10 levels", async () => {
    await refusedWith({ ...VALID_BODY, questions: { s: { type: "score", instructions: "?", criteria: ["one"] } } }, "bad_body");
    await refusedWith(
      { ...VALID_BODY, questions: { s: { type: "score", instructions: "?", criteria: Array.from({ length: 11 }, (_, i) => `l${i}`) } } },
      "bad_body",
    );
  });

  it("refuses an unknown question type", async () => {
    await refusedWith({ ...VALID_BODY, questions: { x: { type: "freeform", instructions: "?" } } }, "bad_body");
  });

  it("refuses a state that is not a string, array or object", async () => {
    await refusedWith({ ...VALID_BODY, state: 42 }, "bad_body");
    await refusedWith({ ...VALID_BODY, state: null }, "bad_body");
  });

  it("refuses a missing requestId", async () => {
    const { requestId: _omit, ...rest } = VALID_BODY;
    await refusedWith(rest, "bad_body");
  });

  it("refuses a state over ~120k characters as request_too_large (Jev's 32k-token window)", async () => {
    await refusedWith({ ...VALID_BODY, state: "x".repeat(120_001) }, "request_too_large", 413);
  });

  it("measures an object state by its JSON size", async () => {
    await refusedWith({ ...VALID_BODY, state: { lines: Array.from({ length: 13_000 }, () => "ten chars") } }, "request_too_large", 413);
  });
});

describe("POST /api/llm/classify — limits and configuration", () => {
  it("refuses a disabled app with #1262's shape, before the meter row", async () => {
    resolveAppLimits.mockResolvedValue({ ...DEFAULT_LIMITS, enabled: false });
    const res = await POST(buildRequest());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "app_disabled" });
    expect(beginUsage).not.toHaveBeenCalled();
  });

  it("refuses at the daily call ceiling", async () => {
    usageEnforcementSnapshot.mockResolvedValue({ dailyCalls: DEFAULT_LIMITS.dailyCallLimit, monthlySpendMicroUsd: 0 });
    const res = await POST(buildRequest());
    expect(res.status).toBe(429);
    expect(await errorOf(res)).toBe("daily_call_limit_exceeded");
  });

  it("refuses at the 30-day spend ceiling", async () => {
    resolveAppLimits.mockResolvedValue({ ...DEFAULT_LIMITS, monthlySpendLimitMicroUsd: 1_000 });
    usageEnforcementSnapshot.mockResolvedValue({ dailyCalls: 0, monthlySpendMicroUsd: 1_000 });
    const res = await POST(buildRequest());
    expect(res.status).toBe(429);
    expect(await errorOf(res)).toBe("monthly_spend_limit_exceeded");
  });

  it("answers 503 provider_not_configured when TYPESAFE_API_KEY is unset", async () => {
    providerCredentials.mockReturnValue(null);
    const res = await POST(buildRequest());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "provider_not_configured" });
    expect(beginUsage).not.toHaveBeenCalled();
    expect(vendorFetch).not.toHaveBeenCalled();
  });

  it("refuses when routing lands on a chat model (attack: a transcript sent to a chat vendor as a classify call)", async () => {
    resolveClassifyRouting.mockResolvedValue({ model: "claude-haiku-4-5" });
    providerCredentials.mockReturnValue({ apiKey: "sk", baseUrl: "https://api.anthropic.com" });
    const res = await POST(buildRequest());
    expect(res.status).toBe(503);
    expect(await errorOf(res)).toBe("provider_kind_mismatch");
    expect(vendorFetch).not.toHaveBeenCalled();
  });

  it("refuses a replayed requestId as a duplicate", async () => {
    const { DuplicateUsageRequestError } = await import("@/modules/llm/usage");
    beginUsage.mockRejectedValue(new DuplicateUsageRequestError("req-c1"));
    const res = await POST(buildRequest());
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe("duplicate_request");
    expect(vendorFetch).not.toHaveBeenCalled();
  });
});

describe("POST /api/llm/classify — success", () => {
  it("calls TypeSafe with the pinned model, meters under tier decide, and returns the contract shape", async () => {
    const res = await POST(buildRequest());
    expect(res.status).toBe(200);

    const [url, init] = vendorFetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.typesafe.ai/v1/systemone");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer ts-key");
    expect(JSON.parse(init.body as string)).toEqual({ model: "jev-1.13.0", state: TRANSCRIPT, questions: QUESTIONS });
    expect(vendorFetch).toHaveBeenCalledTimes(1);

    expect(beginUsage).toHaveBeenCalledWith(
      {},
      { app: "recall", tier: "decide", model: "jev-1.13.0", externalUserId: null, requestId: "req-c1" },
    );
    expect(finishUsage).toHaveBeenCalledWith({}, { id: "llu_c1" }, "jev-1.13.0", {
      status: "succeeded",
      usage: { inputTokens: 2_000_000, outputTokens: 3, cacheWriteTokens: 0, cacheReadTokens: 0 },
    });

    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(["answers", "latencyMs", "model", "provider", "usage"]);
    expect(body.provider).toBe("typesafe");
    expect(body.model).toBe("jev-1.13.0");
    expect(body.usage).toEqual({ inputTokens: 2_000_000, outputTokens: 3 });
    expect(typeof body.latencyMs).toBe("number");
    expect(body.answers).toEqual({
      objection: { type: "noul", noul: 0.93 },
      stage: { type: "choice", choice: "close", probabilities: { discovery: 0.3, close: 0.7 }, confidence: 0.7 },
      mood: { type: "score", score: 0, probabilities: { "0": 0.8, "1": 0.1, "2": 0.1 }, confidence: 0.8 },
    });
  });

  it("keeps the attribution to itself: externalUserId is metered, never sent to the vendor", async () => {
    await POST(buildRequest({ body: { ...VALID_BODY, externalUserId: "usr_owner" } }));
    expect(beginUsage).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ externalUserId: "usr_owner" }));
    const [, init] = vendorFetch.mock.calls[0] as [string, RequestInit];
    expect(init.body as string).not.toContain("usr_owner");
  });

  it("meters through the real priceUsage: 2M input tokens is $0.084 and output is free", async () => {
    const { priceUsage } = await import("@/modules/llm/pricing");
    await POST(buildRequest());
    const [, , model, result] = finishUsage.mock.calls[0] as [unknown, unknown, string, { usage: Parameters<typeof priceUsage>[1] }];
    expect(priceUsage(model, result.usage)?.costMicroUsd).toBe(84_000);
  });

  it("still answers when the meter write fails", async () => {
    finishUsage.mockRejectedValue(new Error("db down"));
    const res = await POST(buildRequest());
    expect(res.status).toBe(200);
  });
});

describe("POST /api/llm/classify — upstream failures", () => {
  it("maps a TypeSafe 429 to 429 upstream_rate_limited, forwards retry-after, and never retries", async () => {
    vendorFetch.mockResolvedValue(new Response("{}", { status: 429, headers: { "retry-after": "2" } }));
    const res = await POST(buildRequest());
    expect(res.status).toBe(429);
    expect(await errorOf(res)).toBe("upstream_rate_limited");
    expect(res.headers.get("retry-after")).toBe("2");
    expect(vendorFetch).toHaveBeenCalledTimes(1);
    expect(finishUsage).toHaveBeenCalledWith({}, { id: "llu_c1" }, "jev-1.13.0", { status: "failed", errorCode: "upstream_rate_limited" });
  });

  it.each([400, 401, 500, 503])("maps a TypeSafe %i to 502 upstream_<status> and records the failure", async (status) => {
    vendorFetch.mockResolvedValue(new Response(`echo: ${TRANSCRIPT}`, { status }));
    const res = await POST(buildRequest());
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: `upstream_${status}` });
    expect(text).not.toContain("dealbreaker");
    expect(finishUsage).toHaveBeenCalledWith({}, { id: "llu_c1" }, "jev-1.13.0", { status: "failed", errorCode: `upstream_${status}` });
  });

  it("maps a malformed 200 to 502 upstream_malformed", async () => {
    vendorFetch.mockResolvedValue(new Response(JSON.stringify({ ...VENDOR_OK, answers: {} }), { status: 200 }));
    const res = await POST(buildRequest());
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toBe("upstream_malformed");
  });

  it("maps an upstream timeout to 504 upstream_timeout", async () => {
    // What AbortSignal.timeout rejects with once the 5s budget runs out.
    vendorFetch.mockRejectedValue(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    const res = await POST(buildRequest());
    expect(res.status).toBe(504);
    expect(await errorOf(res)).toBe("upstream_timeout");
    expect(finishUsage).toHaveBeenCalledWith({}, { id: "llu_c1" }, "jev-1.13.0", { status: "failed", errorCode: "upstream_timeout" });
  });

  it("maps a transport failure to 502 upstream_unreachable, never undici's text", async () => {
    vendorFetch.mockRejectedValue(new TypeError("fetch failed"));
    const res = await POST(buildRequest());
    expect(res.status).toBe(502);
    expect(await errorOf(res)).toBe("upstream_unreachable");
  });
});

describe("POST /api/llm/classify — privacy", () => {
  let warn: MockInstance;
  let error: MockInstance;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
  });

  const logged = () => [...warn.mock.calls, ...error.mock.calls].map((args) => args.map(String).join(" ")).join("\n");

  it("logs a refusal as app, code and status only", async () => {
    await POST(buildRequest({ secret: "wrong-secret-at-least-32-characters" }));
    expect(logged()).toContain("[llm-gateway] refused app=recall code=bad_signature status=401");
  });

  it("never logs the state or the questions, on any path (attack: transcript in container logs)", async () => {
    await POST(buildRequest({ body: { ...VALID_BODY, state: "x".repeat(120_001) } }));
    vendorFetch.mockResolvedValue(new Response(TRANSCRIPT, { status: 500 }));
    await POST(buildRequest({ body: { ...VALID_BODY, requestId: "r2" } }));
    finishUsage.mockRejectedValue(new Error("db down"));
    vendorFetch.mockResolvedValue(new Response(JSON.stringify(VENDOR_OK), { status: 200 }));
    await POST(buildRequest({ body: { ...VALID_BODY, requestId: "r3" } }));
    const text = logged();
    expect(text).not.toContain("dealbreaker");
    expect(text).not.toContain("Did they object");
  });

  it("stays silent on success", async () => {
    await POST(buildRequest());
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});
