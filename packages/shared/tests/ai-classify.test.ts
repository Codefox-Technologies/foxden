import { describe, expect, it, vi } from "vitest";
import { type ClassifyQuestion, type ClassifyRequest } from "../src/ai/core.js";
import { adminGatewayClassifier } from "../src/ai/backend.js";
import { signBody, signedGatewayPayload, verifySignature } from "../src/contracts/hmac.js";

const SECRET = "app-secret";

const QUESTIONS: Record<string, ClassifyQuestion> = {
  is_objection: { type: "noul", instructions: "Did the customer raise an objection?" },
  call_type: {
    type: "choice",
    instructions: "What kind of call is this?",
    criteria: { discovery: "first call", renewal: null, support: { hint: "a fix" } },
  },
  sentiment: { type: "score", instructions: "How positive is the customer?", criteria: ["bad", "ok", "good"] },
};

const GOOD_ANSWERS = {
  is_objection: { type: "noul", noul: 0.12 },
  call_type: { type: "choice", choice: "renewal", probabilities: { discovery: 0.1, renewal: 0.8, support: 0.1 }, confidence: 0.8 },
  sentiment: { type: "score", score: 2, probabilities: { "0": 0.1, "1": 0.2, "2": 0.7 }, confidence: 0.7 },
};

const request = (over: Partial<ClassifyRequest> = {}): ClassifyRequest => ({
  state: "Customer: this is too expensive.",
  questions: QUESTIONS,
  tier: "decide",
  ...over,
});

const replying = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;

const okBody = (answers: unknown = GOOD_ANSWERS) => ({
  answers,
  model: "jev-1.13.0",
  provider: "typesafe",
  latencyMs: 42,
  usage: { inputTokens: 900, outputTokens: 0 },
});

const classifier = (fetchImpl: typeof fetch, over: Record<string, unknown> = {}) =>
  adminGatewayClassifier({
    baseUrl: "https://admin.example.com/",
    app: "recall",
    signRequest: (ts, app, path, body) => signBody(signedGatewayPayload(ts, app, path, body), SECRET),
    fetchImpl,
    ...over,
  });

describe("adminGatewayClassifier", () => {
  it("posts to /api/llm/classify, signed over timestamp.app.path.rawBody (attack: a signature replayed from /complete)", async () => {
    const fetchImpl = replying(okBody());
    await classifier(fetchImpl).classify(request());

    const [url, init] = vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://admin.example.com/api/llm/classify");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-codefox-app"]).toBe("recall");
    expect(headers["content-type"]).toBe("application/json");
    const raw = init.body as string;
    const ts = headers["x-codefox-timestamp"] ?? "";
    expect(ts).toMatch(/^\d+$/);
    expect(verifySignature(signedGatewayPayload(ts, "recall", "/api/llm/classify", raw), SECRET, headers["x-codefox-signature"] ?? null)).toBe(true);
    // The same signature must NOT verify against the chat route's path.
    expect(verifySignature(signedGatewayPayload(ts, "recall", "/api/llm/complete", raw), SECRET, headers["x-codefox-signature"] ?? null)).toBe(false);
  });

  it("sends exactly { v, state, questions, tier, requestId } — no model, no timeout, no signal", async () => {
    const fetchImpl = replying(okBody());
    await classifier(fetchImpl).classify(request({ timeoutMs: 1_000 }));
    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(Object.keys(body).sort()).toEqual(["questions", "requestId", "state", "tier", "v"]);
    expect(body.v).toBe(1);
    expect(body.tier).toBe("decide");
    expect(body.state).toBe("Customer: this is too expensive.");
    expect(body.questions).toEqual(QUESTIONS);
    expect(typeof body.requestId).toBe("string");
    expect(body.requestId.length).toBeGreaterThan(0);
  });

  it("adds externalUserId only when the caller names the person", async () => {
    const fetchImpl = replying(okBody());
    await classifier(fetchImpl).classify(request({ externalUserId: "usr_owner" }));
    const body = JSON.parse((vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body.externalUserId).toBe("usr_owner");
  });

  it("uses a fresh requestId per call (the gateway treats a repeat as a replay)", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(okBody()), { status: 200 })) as unknown as typeof fetch;
    const c = classifier(fetchImpl);
    await c.classify(request());
    await c.classify(request());
    const ids = vi.mocked(fetchImpl).mock.calls.map((call) => JSON.parse((call as [string, RequestInit])[1].body as string).requestId);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("returns the normalized result", async () => {
    const out = await classifier(replying(okBody())).classify(request());
    expect(out).toEqual({
      answers: GOOD_ANSWERS,
      model: "jev-1.13.0",
      provider: "typesafe",
      latencyMs: 42,
      usage: { inputTokens: 900 },
    });
  });

  it.each([
    [503, { error: "provider_not_configured" }, "admin_503:provider_not_configured"],
    [429, { error: "upstream_rate_limited" }, "admin_429:upstream_rate_limited"],
    [403, { error: "app_disabled" }, "admin_403:app_disabled"],
  ])("maps a %i refusal to a code-shaped error", async (status, body, code) => {
    await expect(classifier(replying(body, status)).classify(request())).rejects.toThrow(new Error(code));
  });

  it("never lets a non-JSON error body into the thrown message (attack: an echoed transcript in logs)", async () => {
    const secretText = "Customer SSN 123-45-6789 said";
    const err = await classifier(replying(`<html>${secretText}</html>`, 500))
      .classify(request())
      .catch((e: Error) => e);
    expect((err as Error).message).toBe("admin_500");
    expect((err as Error).message).not.toContain("SSN");
  });

  it.each([
    ["a non-JSON 2xx body", "not json"],
    ["missing answers", { ...okBody(), answers: undefined }],
    ["a requested id missing", okBody({ is_objection: GOOD_ANSWERS.is_objection, call_type: GOOD_ANSWERS.call_type })],
    ["an id nobody asked for", okBody({ ...GOOD_ANSWERS, extra: { type: "noul", noul: 1 } })],
    ["a type that does not match the question", okBody({ ...GOOD_ANSWERS, is_objection: { type: "score", score: 1, probabilities: {}, confidence: 1 } })],
    ["missing usage", { ...okBody(), usage: undefined }],
  ])("throws admin_classify_malformed on %s", async (_label, body) => {
    await expect(classifier(replying(body)).classify(request())).rejects.toThrow(new Error("admin_classify_malformed"));
  });

  it("aborts at the per-request timeoutMs (a realtime caller must not wait on a hung gateway)", async () => {
    const hanging = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
    await expect(classifier(hanging, { timeoutMs: 60_000 }).classify(request({ timeoutMs: 25 }))).rejects.toThrow(/timeout|abort/i);
  }, 2_000);

  it("honours the caller's AbortSignal", async () => {
    const hanging = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    const controller = new AbortController();
    const pending = classifier(hanging).classify(request({ signal: controller.signal }));
    controller.abort();
    await expect(pending).rejects.toThrow(/abort/i);
  }, 2_000);
});
