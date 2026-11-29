import { describe, expect, it, vi } from "vitest";
import type { ClassifyQuestion } from "@codefox/shared/ai/core.ts";
import { classifyViaSystemOne, ClassifierUpstreamError, SYSTEMONE_TIMEOUT_MS } from "./systemone";

const CONFIG = { apiKey: "ts-test-key", baseUrl: "https://api.typesafe.ai/v1" };

const QUESTIONS: Record<string, ClassifyQuestion> = {
  objection: { type: "noul", instructions: "Did they object?", criteria: { true: "they pushed back" } },
  stage: { type: "choice", instructions: "Which stage?", criteria: { discovery: null, close: "asking to sign" } },
  mood: { type: "score", instructions: "How warm?", criteria: ["cold", "neutral", "warm"] },
};

const VENDOR_ANSWERS = {
  objection: { type: "noul", noul: 0.91 },
  stage: { type: "choice", choice: "close", probabilities: { discovery: 0.2, close: 0.8 }, confidence: 0.8 },
  mood: { type: "score", score: 2, legend: { "0": "cold", "1": "neutral", "2": "warm" }, probabilities: { "0": 0.1, "1": 0.2, "2": 0.7 }, confidence: 0.7 },
};

const vendorReply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers })) as unknown as typeof fetch;

const OK = { model: "jev-1.13.0", answers: VENDOR_ANSWERS, usage: { input_tokens: 1234, output_tokens: 7 } };

async function codeOf(promise: Promise<unknown>): Promise<ClassifierUpstreamError> {
  const err = await promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ClassifierUpstreamError);
  return err as ClassifierUpstreamError;
}

describe("classifyViaSystemOne", () => {
  it("POSTs { model, state, questions } to <base>/systemone with a bearer key", async () => {
    const fetchImpl = vendorReply(OK);
    await classifyViaSystemOne(CONFIG, "jev-1.13.0", { state: { transcript: ["a", "b"] }, questions: QUESTIONS }, { fetchImpl });

    const [url, init] = vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.typesafe.ai/v1/systemone");
    expect(init.method).toBe("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer ts-test-key");
    expect(headers["content-type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual({
      model: "jev-1.13.0",
      state: { transcript: ["a", "b"] },
      questions: QUESTIONS,
    });
  });

  it("normalizes answers to the shared contract and maps usage (output tokens metered but free)", async () => {
    const result = await classifyViaSystemOne(CONFIG, "jev-1.13.0", { state: "s", questions: QUESTIONS }, { fetchImpl: vendorReply(OK) });
    expect(result.answers).toEqual({
      objection: { type: "noul", noul: 0.91 },
      stage: { type: "choice", choice: "close", probabilities: { discovery: 0.2, close: 0.8 }, confidence: 0.8 },
      // `legend` is the vendor's; the contract does not carry it.
      mood: { type: "score", score: 2, probabilities: { "0": 0.1, "1": 0.2, "2": 0.7 }, confidence: 0.7 },
    });
    expect(result.usage).toEqual({ inputTokens: 1234, outputTokens: 7, cacheWriteTokens: 0, cacheReadTokens: 0 });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("defaults absent usage counters to zero rather than failing an answered call", async () => {
    const result = await classifyViaSystemOne(CONFIG, "jev-1.13.0", { state: "s", questions: QUESTIONS }, {
      fetchImpl: vendorReply({ ...OK, usage: undefined }),
    });
    expect(result.usage).toEqual({ inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 });
  });

  it("maps a 429 to upstream_rate_limited and keeps a well-formed retry-after — without retrying", async () => {
    const fetchImpl = vendorReply({ error: "slow down" }, 429, { "retry-after": "3" });
    const err = await codeOf(classifyViaSystemOne(CONFIG, "jev-1.13.0", { state: "s", questions: QUESTIONS }, { fetchImpl }));
    expect(err.message).toBe("upstream_rate_limited");
    expect(err.retryAfter).toBe("3");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("drops a retry-after that is not a small integer (attack: header injection through our response)", async () => {
    const fetchImpl = vendorReply({}, 429, { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" });
    const err = await codeOf(classifyViaSystemOne(CONFIG, "jev-1.13.0", { state: "s", questions: QUESTIONS }, { fetchImpl }));
    expect(err.retryAfter).toBeUndefined();
  });

  it.each([400, 401, 402, 413, 500, 503])("maps a %i to upstream_<status>, never the body (attack: an echoed transcript)", async (status) => {
    const fetchImpl = vendorReply(`{"error":"bad state: Customer SSN 123-45-6789"}`, status);
    const err = await codeOf(classifyViaSystemOne(CONFIG, "jev-1.13.0", { state: "s", questions: QUESTIONS }, { fetchImpl }));
    expect(err.message).toBe(`upstream_${status}`);
    expect(err.message).not.toContain("SSN");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["non-JSON", "<html>oops</html>"],
    ["no answers", { ...OK, answers: undefined }],
    ["a missing answer", { ...OK, answers: { objection: VENDOR_ANSWERS.objection, stage: VENDOR_ANSWERS.stage } }],
    ["a mistyped answer", { ...OK, answers: { ...VENDOR_ANSWERS, objection: { type: "choice", choice: "x", probabilities: {}, confidence: 1 } } }],
  ])("maps a 200 with %s to upstream_malformed", async (_label, body) => {
    const err = await codeOf(
      classifyViaSystemOne(CONFIG, "jev-1.13.0", { state: "s", questions: QUESTIONS }, { fetchImpl: vendorReply(body) }),
    );
    expect(err.message).toBe("upstream_malformed");
  });

  it("times out at the configured budget as upstream_timeout", async () => {
    const hanging = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as unknown as typeof fetch;
    const err = await codeOf(
      classifyViaSystemOne(CONFIG, "jev-1.13.0", { state: "s", questions: QUESTIONS }, { fetchImpl: hanging, timeoutMs: 20 }),
    );
    expect(err.message).toBe("upstream_timeout");
  }, 2_000);

  it("defaults to a 5s upstream budget — callers are realtime", () => {
    expect(SYSTEMONE_TIMEOUT_MS).toBe(5_000);
  });

  it("maps a transport failure to upstream_unreachable, never the thrown text", async () => {
    const failing = vi.fn(async () => {
      throw new TypeError("fetch failed: getaddrinfo ENOTFOUND api.typesafe.ai");
    }) as unknown as typeof fetch;
    const err = await codeOf(classifyViaSystemOne(CONFIG, "jev-1.13.0", { state: "s", questions: QUESTIONS }, { fetchImpl: failing }));
    expect(err.message).toBe("upstream_unreachable");
  });
});
