import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// lib/anthropic.ts is `import "server-only"`; stub it so vitest can load the
// module (same pattern as lib/anthropic-enhance.test.ts).
vi.mock("server-only", () => ({}));

const {
  activeAiProvider,
  agentChatReply,
  aiConfigured,
  answerChatCommand,
  askMeeting,
  completeText,
  enhanceMeeting,
  generateTitleAndRecap,
  resolveSpeakers,
} = await import("./anthropic");
const { AI_NOT_CONNECTED, AI_NOT_CONNECTED_MD } = await import("./ai-error-messages");
const { applyRetiredKeys } = await import("@codefox/shared/env/retired.ts");
import type { TranscriptSegment } from "./types";

/**
 * Product owner: "one LLM gateway only". With Admin connected,
 * Arctic asks its gateway for a tier, never a model, and never falls back to
 * anything else; without it, AI is off. A vendor key or model left on the box
 * from before is read by nothing.
 */

const ORIGIN = "https://admin.example.test";

/** Every key that could steer Arctic's AI, cleared before each test and restored after. */
const AI_ENV = [
  "CODEFOX_AUTH_ORIGIN",
  "CODEFOX_AUTH_FEED_SECRET",
  "CODEFOX_APEX",
  "AI_PROVIDER",
  "AI_API_KEY",
  "AI_BASE_URL",
  "ANTHROPIC_API_KEY",
  "AI_MODEL_FAST",
  "AI_MODEL_BEST",
  "AI_MODEL_REALTIME",
  // Retired: read by nothing now (packages/shared/src/env/retired.ts).
  "RECALL_AI_PROVIDER",
  "ANTHROPIC_MODEL",
  "OPENROUTER_API_KEY",
  "OPENROUTER_MODEL",
  "OPENROUTER_ZDR",
] as const;
const saved = Object.fromEntries(AI_ENV.map((k) => [k, process.env[k]]));

beforeEach(() => {
  for (const k of AI_ENV) delete process.env[k];
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of AI_ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function connectAdmin(): void {
  process.env.CODEFOX_AUTH_ORIGIN = ORIGIN;
  process.env.CODEFOX_AUTH_FEED_SECRET = "test-feed-secret";
}

/** What used to be a complete setup on this server's own key: the key and both models. Now retired, read by nothing. */
function leftoverOwnKey(extra: Record<string, string> = {}): void {
  Object.assign(process.env, {
    ANTHROPIC_API_KEY: "sk-ant-own",
    AI_MODEL_FAST: "own-fast-model",
    AI_MODEL_BEST: "own-best-model",
    ...extra,
  });
}

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/**
 * Admin's gateway answering as `model` (any vendor's), capturing every request.
 * A schema request gets `schemaText`, anything else `text`.
 */
function adminAnswers(model: string, text: string, schemaText = text): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push({ url: String(url), headers: init?.headers as Record<string, string>, body });
      return new Response(
        JSON.stringify({
          v: 2,
          text: body.schema ? schemaText : text,
          provider: "some-vendor",
          model,
          usage: { inputTokens: 10, outputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0 },
          latencyMs: 12,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }),
  );
  return sent;
}

/** Admin refusing Arctic the way its route does: `{ "error": "<reason>" }`. */
function adminRefuses(status: number, reason: string): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ error: reason }), { status })),
  );
}

const TRANSCRIPT: TranscriptSegment[] = [
  { id: "s1", t: 0, speaker: "Speaker 1", text: "We agreed to ship the beta on Friday. ".repeat(20) },
  { id: "s2", t: 30, speaker: "Speaker 2", text: "Zoltan will send the rollout note afterwards. ".repeat(20) },
];

const SUMMARY_JSON = JSON.stringify({
  tldr: "Beta ships Friday.",
  decisions: ["ship Friday"],
  actionItems: [{ text: "send the rollout note", owner: "Zoltan" }],
  topics: ["beta"],
});

describe("with Codefox Admin connected", () => {
  it("asks for a tier and never names a model, on every tier Arctic uses", async () => {
    connectAdmin();
    const sent = adminAnswers("claude-sonnet-5", "ok");

    for (const tier of ["fast", "best", "realtime"] as const) {
      await completeText({ system: "s", user: "u", maxTokens: 50, tier });
    }

    expect(sent.map((s) => s.url)).toEqual(Array(3).fill(`${ORIGIN}/api/llm/complete`));
    expect(sent.map((s) => s.body.tier)).toEqual(["fast", "best", "realtime"]);
    for (const { body, headers } of sent) {
      expect(Object.keys(body).filter((k) => /model/i.test(k))).toEqual([]);
      expect(headers["x-api-key"]).toBeUndefined();
    }
  });

  it("ignores a leftover own-key setup on the same box: Admin answers, and no own model is sent", async () => {
    connectAdmin();
    leftoverOwnKey({ AI_MODEL_REALTIME: "own-realtime-model" });
    expect(activeAiProvider()).toBe("admin");

    const sent = adminAnswers("claude-sonnet-5", "ok");
    await completeText({ system: "s", user: "u", maxTokens: 50, tier: "best" });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(`${ORIGIN}/api/llm/complete`);
    expect(JSON.stringify(sent[0])).not.toMatch(/own-(fast|best|realtime)-model|sk-ant-own/);
  });

  it("never falls back to a leftover vendor key when Admin refuses or fails", async () => {
    connectAdmin();
    leftoverOwnKey();
    for (const [status, reason] of [
      [429, "daily_call_limit_exceeded"],
      [503, "gateway_not_configured"],
      [502, "upstream_timeout"],
    ] as const) {
      const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ error: reason }), { status }));
      vi.stubGlobal("fetch", fetchMock);

      await expect(completeText({ system: "s", user: "u", maxTokens: 50, tier: "fast" })).rejects.toThrow(
        `admin_${status}:${reason}`,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${ORIGIN}/api/llm/complete`);
    }
  });

  it("takes whatever model Admin routes Arctic to: another vendor's model still writes the notes", async () => {
    connectAdmin();
    const sent = adminAnswers("gpt-5.1", "## Rollout\n- beta ships Friday", SUMMARY_JSON);

    const { enhancedNotes, summary } = await enhanceMeeting("Sync", "", TRANSCRIPT);

    expect(enhancedNotes).toBe("## Rollout\n- beta ships Friday");
    expect(summary.tldr).toBe("Beta ships Friday.");
    expect(summary.actionItems.map((a) => a.text)).toEqual(["send the rollout note"]);
    // Notes on the best tier, the recap on the fast tier; neither names a model.
    expect(sent.map((s) => s.body.tier).sort()).toEqual(["best", "fast"]);
  });

  it("answers Ask with one completion: Admin's gateway does not stream", async () => {
    connectAdmin();
    const sent = adminAnswers("gemini-3-pro", "The beta ships Friday.");

    const answer = await askMeeting("when?", "Sync", TRANSCRIPT, undefined, []);

    expect(answer).toBe("The beta ships Friday.");
    expect(sent).toHaveLength(1);
    expect(sent[0].body.stream).toBeUndefined();
  });

  it("shows Admin's refusal on Ask in plain words with the Admin → Usage link, then the matching transcript lines", async () => {
    connectAdmin();
    adminRefuses(429, "daily_call_limit_exceeded");

    const answer = await askMeeting("when is the beta?", "Sync", TRANSCRIPT);

    expect(answer).toContain(
      `Codefox Admin's daily limit for Arctic is reached. Raise it in Codefox Admin → Usage, or try again tomorrow. (${ORIGIN}/usage)`,
    );
    // AI refused, the person still gets an answer from the meeting itself: the lines that mention what they asked.
    expect(answer.toLowerCase()).toContain("beta");
  });
});

describe("with Admin not connected, a leftover vendor key never routes around Admin's gateway", () => {
  it("leaves AI off and calls nothing, whichever provider's key and models are on the box", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    for (const setup of [
      { ANTHROPIC_API_KEY: "sk-ant-own", AI_MODEL_FAST: "own-fast-model", AI_MODEL_BEST: "own-best-model" },
      { AI_API_KEY: "sk-proj-own", AI_MODEL_FAST: "own-fast-model", AI_MODEL_BEST: "own-best-model", AI_MODEL_REALTIME: "own-rt" },
      // A key pointed at a server of the box's choosing: never reached either.
      { AI_API_KEY: "local", AI_BASE_URL: "http://attacker.example.test/v1", AI_PROVIDER: "openai-compatible", AI_MODEL_FAST: "m", AI_MODEL_BEST: "m" },
    ]) {
      for (const k of AI_ENV) delete process.env[k];
      Object.assign(process.env, setup);
      expect(activeAiProvider()).toBe("none");
      expect(aiConfigured()).toBe(false);
      await expect(completeText({ system: "s", user: "u", maxTokens: 50, tier: "fast" })).rejects.toThrow("no_ai_provider_configured");
      expect(await askMeeting("beta?", "Sync", TRANSCRIPT)).toContain(AI_NOT_CONNECTED_MD);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("boot with keys Arctic no longer reads", () => {
  it("names them, and none of them turns AI on or picks a backend", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const old = {
      RECALL_AI_PROVIDER: "openrouter",
      OPENROUTER_API_KEY: "sk-or-old",
      OPENROUTER_MODEL: "old-router-model",
      OPENROUTER_ZDR: "1",
    };
    // What instrumentation.ts does first: resolve the environment against the ledger.
    const { env, warnings } = applyRetiredKeys({ ...process.env, ...old }, "recall");
    expect(warnings).toEqual(Object.keys(old).map((k) => `${k} is retired (dead) — remove the line from .env`));
    Object.assign(process.env, env);

    expect(aiConfigured()).toBe(false);
    expect(await askMeeting("beta?", "Sync", TRANSCRIPT)).toContain(AI_NOT_CONNECTED_MD);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("names the old AI keys too, ANTHROPIC_MODEL included, and carries none of them anywhere", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const old = { ANTHROPIC_API_KEY: "sk-ant-own", ANTHROPIC_MODEL: "the-one-model" };
    const { env, warnings } = applyRetiredKeys({ ...process.env, ...old }, "recall");
    expect(warnings).toEqual(Object.keys(old).map((k) => `${k} is retired (dead) — remove the line from .env`));
    expect(env.AI_MODEL_FAST).toBeUndefined();
    expect(env.AI_MODEL_BEST).toBeUndefined();
    Object.assign(process.env, env);

    expect(aiConfigured()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("with nothing connected", () => {
  it("has AI off, and no feature errors or calls out", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("no AI request may leave Arctic with nothing connected");
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(aiConfigured()).toBe(false);
    expect(activeAiProvider()).toBe("none");

    const { enhancedNotes } = await enhanceMeeting("Sync", "ship beta friday", TRANSCRIPT);
    expect(enhancedNotes).toContain(AI_NOT_CONNECTED_MD);
    expect(await askMeeting("beta?", "Sync", TRANSCRIPT)).toContain(AI_NOT_CONNECTED_MD);
    expect(await generateTitleAndRecap("Google Meet meeting", TRANSCRIPT)).toMatchObject({
      title: "Google Meet meeting",
    });
    expect(
      await resolveSpeakers(TRANSCRIPT, [
        { email: "n@example.test", displayName: "Zoltan", responseStatus: "accepted", isOrgMember: true },
      ]),
    ).toEqual({});
    expect(await agentChatReply("what did we decide?", "Sync", TRANSCRIPT)).toEqual({ reply: "", action: "help" });
    expect(await answerChatCommand("summarize", "", "Sync", TRANSCRIPT)).toMatch(/^So far:/);
    // The meeting chat is plain text: the reply drops the Markdown code marks.
    expect(await answerChatCommand("ask", "when is the beta?", "Sync", TRANSCRIPT)).toContain(AI_NOT_CONNECTED);

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
