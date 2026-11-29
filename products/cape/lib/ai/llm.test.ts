import { describe, expect, it } from "vitest";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { parseEnv } from "@/lib/config/env";
import { summaryClient } from "./llm";
import { aiStateLines, ignoredKeysWarning } from "./mode";

/**
 * Summaries by the suite's one AI rule (product owner: "one LLM gateway only"): through the Codefox Admin
 * AI gateway whenever Admin is connected (a tier, never a model, and whatever model Admin's routing chose comes back
 * named); otherwise no client at all. A vendor key left in `.env` is read by nothing.
 */
const SECRET = "s".repeat(40), ORIGIN = "http://admin.test", KEY = "sk-ant-own-key-not-real";
const GATEWAY = { CODEFOX_AUTH_ORIGIN: ORIGIN, CODEFOX_AUTH_FEED_SECRET: SECRET };
const OWN = { ANTHROPIC_API_KEY: KEY, AI_MODEL_BEST: "claude-sonnet-5" };
const request = { system: "sys", user: "the transcript", maxTokens: 4000, tier: "best" as const, effort: "low" as const,
  schema: { name: "call_summary", schema: { type: "object" } } };

function recorder(answer: (url: string) => Response) {
  const seen: { url: string; headers: Headers; body: string }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), headers: new Headers(init.headers), body: String(init.body) });
    return answer(String(url));
  }) as unknown as typeof fetch;
  return { seen, fetchImpl };
}
const gatewayAnswer = (model: string) => new Response(JSON.stringify({ v: 2, text: JSON.stringify({ summary: ["ok"] }), provider: "admin", model,
  usage: { inputTokens: 1800, outputTokens: 240, cacheWriteTokens: 0, cacheReadTokens: 0 }, latencyMs: 900 }), { status: 200 });
const anthropicAnswer = (model: string) => new Response(JSON.stringify({ model, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ summary: ["ok"] }) }],
  usage: { input_tokens: 1700, output_tokens: 200 } }), { status: 200 });

describe("the summary client: Codefox Admin's gateway, by tier", () => {
  it("asks Admin's /api/llm/complete as app `cape`, signed with the feed secret, on the best tier — naming no model anywhere", async () => {
    const { seen, fetchImpl } = recorder(() => gatewayAnswer("claude-sonnet-5"));
    const answer = await summaryClient(GATEWAY, { fetchImpl })!.completeDetailed(request);
    expect(seen.map(s => s.url)).toEqual([`${ORIGIN}/api/llm/complete`]);
    const [s] = seen, body = JSON.parse(s.body) as Record<string, unknown>;
    expect(s.headers.get("x-codefox-app")).toBe("cape");
    expect(s.headers.get("x-api-key")).toBeNull();
    expect(s.headers.get("x-codefox-signature")).toBe(signBody(signedGatewayPayload(s.headers.get("x-codefox-timestamp")!, "cape", "/api/llm/complete", s.body), SECRET));
    expect(body).toMatchObject({ tier: "best", effort: "low", system: "sys", user: "the transcript", maxTokens: 4000 });
    // No model in the request: not as a key, and no model id in any value either.
    expect(body).not.toHaveProperty("model");
    expect(s.body).not.toMatch(/claude-|"model"/);
    // The gateway says which model its routing sent the request to; Cape records it (`./analyze.ts`).
    expect(answer).toMatchObject({ model: "claude-sonnet-5", usage: { inputTokens: 1800, outputTokens: 240 } });
  });

  it("whatever model Admin routes to answers, and is named — Cape holds no expectation of which", async () => {
    for (const model of ["claude-opus-5-5", "claude-haiku-4-5", "gemini-2.5-pro"]) {
      const { fetchImpl } = recorder(() => gatewayAnswer(model));
      expect((await summaryClient(GATEWAY, { fetchImpl })!.completeDetailed(request)).model).toBe(model);
    }
  });

  it("Codefox Admin connected is the feed pair, as in Fennec; without it no client, and CAPE_LLM_GATEWAY left behind is read by nothing", () => {
    expect(summaryClient(GATEWAY)).not.toBeNull();
    expect(summaryClient({})).toBeNull();
    expect(summaryClient({ CODEFOX_AUTH_ORIGIN: ORIGIN })).toBeNull(); // half the pair: nothing to sign with
    expect(summaryClient({ CAPE_LLM_GATEWAY: "on" } as never)).toBeNull(); // retired: the pair is the switch
  });

  it("connected, a leftover vendor key and model never route around Admin's gateway: only Admin is asked, and never Anthropic", async () => {
    const { seen, fetchImpl } = recorder(url => url.startsWith(ORIGIN) ? gatewayAnswer("claude-opus-5-5") : anthropicAnswer("claude-sonnet-5"));
    await summaryClient({ ...GATEWAY, ...OWN } as never, { fetchImpl })!.completeDetailed(request);
    expect(seen.map(s => s.url)).toEqual([`${ORIGIN}/api/llm/complete`]);
    expect(seen[0].headers.get("x-api-key")).toBeNull();
    expect(seen[0].body).not.toContain(KEY);
    expect(seen[0].body).not.toContain("claude-sonnet-5");
  });

  it("a leftover vendor key: the engine's boot warning names it, connected or not, never its value", () => {
    const warning = ignoredKeysWarning({ ...GATEWAY, ...OWN })!;
    expect(warning).toBe("AI goes only through Codefox Admin's gateway: ANTHROPIC_API_KEY, AI_MODEL_BEST are no longer read. Remove them from .env");
    expect(warning).not.toContain(KEY);
    expect(ignoredKeysWarning(OWN)).toBe(warning);
    expect(ignoredKeysWarning(GATEWAY)).toBeNull();
  });
});

describe("the summary client without Admin: off", () => {
  it("a vendor key and model of Cape's own never make a client: no request leaves the box", async () => {
    const { seen, fetchImpl } = recorder(() => anthropicAnswer("claude-sonnet-5"));
    expect(summaryClient(OWN as never, { fetchImpl })).toBeNull();
    expect(summaryClient({})).toBeNull();
    expect(seen).toEqual([]);
  });

  it("the env boots with a leftover key, connected or not, and keeps none of it", () => {
    const base = { DATABASE_URL: "postgres://cape:cape@localhost:5432/cape", APP_SECRET: "a".repeat(40), BASE_URL: "https://calls.example.com", ORG_NAME: "Example" };
    expect(() => parseEnv(base)).not.toThrow();
    for (const extra of [{ ANTHROPIC_API_KEY: KEY }, { AI_MODEL_BEST: "claude-sonnet-5" }, { AI_API_KEY: "sk-proj-x", AI_TRANSCRIBE_MODEL: "whisper-large-v3" },
      { CODEFOX_AUTH_ORIGIN: ORIGIN, CODEFOX_AUTH_FEED_SECRET: SECRET, ANTHROPIC_API_KEY: KEY }]) {
      const parsed = parseEnv({ ...base, ...extra }) as Record<string, unknown>;
      for (const key of ["ANTHROPIC_API_KEY", "AI_API_KEY", "AI_MODEL_BEST", "AI_TRANSCRIBE_MODEL"]) expect(parsed).not.toHaveProperty(key);
    }
  });

  it("the boot log says each service's state in the suite's words: through Admin, or off", () => {
    expect(aiStateLines(GATEWAY)).toEqual(["Chat: through Codefox Admin's gateway, which chooses the model",
      "Transcription: through Codefox Admin's gateway, which chooses the model", "Voice: through Codefox Admin's gateway, which chooses the model"]);
    expect(aiStateLines({})).toEqual(["Chat", "Transcription", "Voice"].map(n => `${n}: off. AI runs through Codefox Admin: connect this product to Admin to turn it on`));
  });
});
