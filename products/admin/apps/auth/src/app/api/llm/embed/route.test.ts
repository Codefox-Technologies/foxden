import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signBody, signedGatewayPayload, verifySignature } from "@codefox/shared/contracts/hmac.ts";
import { AI_EMBED_CONTRACT_VERSION } from "@codefox/shared/ai/core.ts";
import { DEFAULT_LIMITS } from "@/modules/llm/limits";

const PATH = "/api/llm/embed";
const SECRET = "library-secret-at-least-32-chars-long";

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
vi.mock("@/modules/llm/keys", () => ({ loadStoredProviderKeys: async () => new Map() }));

const usageEnforcementSnapshot = vi.fn();
vi.mock("@/modules/llm/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/queries")>();
  return { ...actual, usageEnforcementSnapshot: (...args: unknown[]) => usageEnforcementSnapshot(...args) };
});

// The DB read only: `evaluateLimits` stays real.
const resolveAppLimits = vi.fn();
vi.mock("@/modules/llm/limits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/limits")>();
  return { ...actual, resolveAppLimits: (...args: unknown[]) => resolveAppLimits(...args) };
});

const beginUsage = vi.fn();
const finishUsage = vi.fn();
vi.mock("@/modules/llm/usage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/usage")>();
  return { ...actual, beginUsage: (...args: unknown[]) => beginUsage(...args), finishUsage: (...args: unknown[]) => finishUsage(...args) };
});

// The DB read only: the default and the allowlist stay real.
const resolveAudioRouting = vi.fn();
vi.mock("@/modules/llm/audio-routing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/llm/audio-routing")>();
  return { ...actual, resolveAudioRouting: (...args: unknown[]) => resolveAudioRouting(...args) };
});

// The real shared backend runs; only the network under it is a double.
const vendorFetch = vi.fn<typeof fetch>();

const { POST } = await import("./route");

const BODY = { v: AI_EMBED_CONTRACT_VERSION, input: ["Northwind pricing", "Acme renewal notes"], inputType: "document", dimensions: 1024, requestId: "req-e1" };

function buildRequest(opts: { app?: string; body?: unknown; secret?: string; path?: string; headers?: Record<string, string> } = {}): Request {
  const raw = JSON.stringify(opts.body ?? BODY);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const app = opts.app ?? "library";
  const signature = signBody(signedGatewayPayload(timestamp, app, opts.path ?? PATH, raw), opts.secret ?? SECRET);
  return new Request(`https://admin.example.com${PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-codefox-app": app, "x-codefox-timestamp": timestamp, "x-codefox-signature": signature, ...opts.headers },
    body: raw,
  });
}

const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;
const vendorBody = () => JSON.parse(String(vendorFetch.mock.calls[0]![1]!.body)) as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vendorFetch);
  feedSecretFor.mockImplementation((app) => (app === "library" ? SECRET : null));
  providerCredentials.mockImplementation((id) => (id === "openai" ? { apiKey: "sk-admin-not-real", baseUrl: "https://api.openai.com/v1" } : null));
  usageEnforcementSnapshot.mockResolvedValue({ dailyCalls: 0, monthlySpendMicroUsd: 0 });
  resolveAppLimits.mockResolvedValue(DEFAULT_LIMITS);
  beginUsage.mockResolvedValue({ id: "llu_e1" });
  finishUsage.mockResolvedValue(undefined);
  resolveAudioRouting.mockResolvedValue({ model: "text-embedding-3-small" });
  vendorFetch.mockImplementation(async (_url, init) => {
    const input = (JSON.parse(String(init!.body)) as { input: string[] }).input;
    const data = input.map((_, index) => ({ index, embedding: [index + 1, 0.5, 0.25] }));
    return new Response(JSON.stringify({ data, model: "text-embedding-3-small", usage: { prompt_tokens: 9, total_tokens: 9 } }), { status: 200 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/llm/embed: the gateway's gate", () => {
  it("refuses an unknown app, a wrong secret and a signature minted for another route, before any vendor call", async () => {
    expect(await errorOf(await POST(buildRequest({ app: "not-an-app" })))).toBe("unknown_app");
    expect((await POST(buildRequest({ secret: "some-other-secret-at-least-32-chars" }))).status).toBe(401);
    expect(await errorOf(await POST(buildRequest({ path: "/api/llm/complete" })))).toBe("bad_signature");
    expect(vendorFetch).not.toHaveBeenCalled();
  });

  it.each(["x-api-key", "authorization"])("refuses a provider-shaped %s header (attack: smuggling a second credential)", async (header) => {
    const res = await POST(buildRequest({ headers: { [header]: "Bearer smuggled" } }));
    expect(await errorOf(res)).toBe("provider_header_forbidden");
  });
});

describe("POST /api/llm/embed: the request", () => {
  it.each([
    ["a model named by the product (attack: choosing its own spend)", { ...BODY, model: "text-embedding-3-large" }, "bad_body"],
    ["no texts", { ...BODY, input: [] }, "bad_body"],
    ["an empty text", { ...BODY, input: [""] }, "bad_body"],
    ["an unknown input type", { ...BODY, inputType: "passage" }, "bad_body"],
    ["another version", { ...BODY, v: 99 }, "contract_version_mismatch"],
  ])("refuses %s, before the meter and the vendor", async (_what, body, code) => {
    const res = await POST(buildRequest({ body }));
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe(code);
    expect(beginUsage).not.toHaveBeenCalled();
    expect(vendorFetch).not.toHaveBeenCalled();
  });

  it("answers 503 embed_not_configured, in words an operator can act on, when Admin holds no key for the routed model's vendor", async () => {
    providerCredentials.mockReturnValue(null);
    const res = await POST(buildRequest());
    expect(res.status).toBe(503);
    expect(await errorOf(res)).toBe("embed_not_configured");
    expect(beginUsage).not.toHaveBeenCalled();
  });

  it("applies the app's limits before the meter row", async () => {
    resolveAppLimits.mockResolvedValue({ ...DEFAULT_LIMITS, enabled: false });
    expect(await errorOf(await POST(buildRequest()))).toBe("app_disabled");
    expect(beginUsage).not.toHaveBeenCalled();
  });

  it("never routes to a model that is not an embedding model, even from a row written by hand", async () => {
    resolveAudioRouting.mockResolvedValue({ model: "claude-haiku-4-5" });
    expect(await errorOf(await POST(buildRequest()))).toBe("model_not_allowed");
    expect(vendorFetch).not.toHaveBeenCalled();
  });
});

describe("POST /api/llm/embed: the answer", () => {
  it("embeds with the routed model and Admin's key, meters input tokens on tier embed, and names the model", async () => {
    const res = await POST(buildRequest());
    expect(res.status).toBe(200);
    const answer = (await res.json()) as { v: number; vectors: number[][]; model: string; provider: string; usage: { inputTokens: number } };
    expect(answer).toMatchObject({ v: 1, model: "text-embedding-3-small", provider: "openai", usage: { inputTokens: 9 } });
    expect(answer.vectors).toEqual([[1, 0.5, 0.25], [2, 0.5, 0.25]]);
    expect(String(vendorFetch.mock.calls[0]![0])).toBe("https://api.openai.com/v1/embeddings");
    expect(vendorBody()).toMatchObject({ model: "text-embedding-3-small", input: BODY.input, dimensions: 1024 });
    expect(beginUsage).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ app: "library", tier: "embed", model: "text-embedding-3-small", requestId: "req-e1" }));
    expect(finishUsage).toHaveBeenCalledWith(expect.anything(), { id: "llu_e1" }, "text-embedding-3-small", { status: "succeeded", embedTokens: 9 });
  });

  it("keeps the attribution to itself: externalUserId is metered, never sent to the vendor", async () => {
    await POST(buildRequest({ body: { ...BODY, externalUserId: "usr_northwind" } }));
    expect(beginUsage).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ externalUserId: "usr_northwind" }));
    expect(JSON.stringify(vendorBody())).not.toContain("usr_northwind");
  });

  it("a vendor's refusal is a code, metered as failed, with no vendor words and no key", async () => {
    vendorFetch.mockResolvedValue(new Response(JSON.stringify({ error: { message: "Northwind's text and sk-admin-not-real", code: "rate_limit_exceeded" } }), { status: 429 }));
    const res = await POST(buildRequest());
    expect(res.status).toBe(429);
    const code = await errorOf(res);
    expect(code).toBe("openai_429:rate_limit_exceeded");
    expect(finishUsage).toHaveBeenCalledWith(expect.anything(), { id: "llu_e1" }, "text-embedding-3-small", { status: "failed", errorCode: code });
  });
});
