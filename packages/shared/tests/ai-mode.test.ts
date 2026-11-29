import { describe, expect, it } from "vitest";
import {
  adminConnectionGaps,
  AI_OFF_WORDS,
  describeAiState,
  ignoredAiKeysWarning,
  isAdminConnected,
  leftoverAiKeys,
  resolveAiMode,
  RETIRED_AI_KEYS,
} from "../src/ai/mode.ts";
import * as ai from "../src/ai/index.ts";
import { RETIRED_ENV_KEYS } from "../src/env/retired.ts";

/**
 * The suite's one AI rule (product owner: "one LLM gateway only"): AI goes through Codefox Admin's
 * gateway, or it is off. No product reads a vendor key or a model, and one left in a `.env` is named, never used.
 */
const KEY = "sk-ant-test-not-a-real-key";

describe("resolveAiMode", () => {
  it("is the gateway whenever Admin is connected, and off otherwise, whatever keys are set", () => {
    expect(resolveAiMode({}, { connected: true })).toEqual({ mode: "gateway", ignoredKeys: [] });
    expect(resolveAiMode({}, { connected: false })).toEqual({ mode: "off", ignoredKeys: [] });
    // A whole old standalone setup no longer turns AI on (attack: a vendor key routing around Admin's limits and meter).
    const old = { AI_API_KEY: KEY, AI_MODEL_FAST: "m-fast", AI_MODEL_BEST: "m-best" };
    expect(resolveAiMode(old, { connected: false }).mode).toBe("off");
    expect(resolveAiMode(old, { connected: true }).mode).toBe("gateway");
  });

  it("names every retired AI key still set, by name only, connected or not", () => {
    const env = { ANTHROPIC_API_KEY: KEY, AI_MODEL_BEST: "claude-sonnet-5", AI_EMBED_MODEL: "voyage-3.5", AI_TRANSCRIBE_API_KEY: " " };
    for (const connected of [true, false]) {
      const { ignoredKeys } = resolveAiMode(env, { connected });
      expect(ignoredKeys).toEqual(["ANTHROPIC_API_KEY", "AI_MODEL_BEST", "AI_EMBED_MODEL"]);
      expect(JSON.stringify(ignoredKeys)).not.toContain(KEY);
    }
  });

  it("never throws, even on what the old rule refused (a key without its model)", () => {
    expect(() => resolveAiMode({ AI_API_KEY: KEY }, { connected: false })).not.toThrow();
  });
});

describe("describeAiState", () => {
  it("says the gateway or off in one wording per service, and names leftovers once", () => {
    const states = describeAiState({ AI_API_KEY: KEY }, { connected: true, services: [{ service: "chat" }, { service: "transcribe" }] });
    expect(states.map((s) => s.mode)).toEqual(["gateway", "gateway"]);
    expect(states[0]!.words).toBe(`Chat: through Codefox Admin's gateway, which chooses the model. ${ignoredAiKeysWarning(["AI_API_KEY"])}`);
    expect(states[1]!.words).toBe("Transcription: through Codefox Admin's gateway, which chooses the model");
    for (const s of states) expect(s.words).not.toContain(KEY);
    const [off] = describeAiState({}, { connected: false, services: [{ service: "embed" }] });
    expect(off).toEqual({ service: "embed", mode: "off", words: `Embeddings: off. ${AI_OFF_WORDS}`, ignoredKeys: [] });
  });

  it("tells the operator to remove a leftover, in one sentence that names keys and never values", () => {
    expect(ignoredAiKeysWarning(["AI_API_KEY"])).toBe("AI goes only through Codefox Admin's gateway: AI_API_KEY is no longer read. Remove it from .env");
    expect(ignoredAiKeysWarning(["AI_API_KEY", "AI_MODEL_BEST"])).toContain("are no longer read. Remove them");
  });
});

describe("the retired keys", () => {
  it("are every product's dead rows in the suite's retired table, and never Admin's own vendor keys", () => {
    for (const key of RETIRED_AI_KEYS) {
      const row = RETIRED_ENV_KEYS.find((r) => r.key === key && r.fate === "dead" && r.since === "2026-11-10");
      expect(row, key).toBeDefined();
      expect(row!.products).not.toContain("management");
    }
    expect(leftoverAiKeys({ OPENAI_API_KEY: "sk-proj-x", XAI_API_KEY: "xai-x" })).toEqual([]);
  });

  it("leaves no way to build a vendor backend from a product's environment in the package's AI surface", () => {
    for (const gone of ["directChatBackend", "standaloneEmbedder", "standaloneAudioEndpoint", "standaloneChatProvider", "standaloneAiProblem", "StandaloneAiConfigError"]) {
      expect(gone in ai, gone).toBe(false);
    }
  });
});

describe("isAdminConnected / adminConnectionGaps, the one 'Admin connected' reading", () => {
  const gate = ["CODEFOX_AUTH_FEED_SECRET"];
  it("needs each gate key and Admin's origin, set directly or resolved from the apex", () => {
    expect(adminConnectionGaps({}, gate)).toEqual(["CODEFOX_AUTH_FEED_SECRET", "CODEFOX_AUTH_ORIGIN"]);
    expect(isAdminConnected({ CODEFOX_AUTH_FEED_SECRET: "s", CODEFOX_AUTH_ORIGIN: "https://admin.example.com" }, gate)).toBe(true);
    expect(isAdminConnected({ CODEFOX_AUTH_FEED_SECRET: "s", CODEFOX_APEX: "example.com" }, gate)).toBe(true);
    expect(isAdminConnected({ CODEFOX_AUTH_FEED_SECRET: " ", CODEFOX_APEX: "example.com" }, gate)).toBe(false);
  });
  it("reads a parsed schema (numbers, undefined) the way it reads raw strings", () => {
    expect(isAdminConnected({ CODEFOX_AUTH_FEED_SECRET: "s", CODEFOX_AUTH_ORIGIN: undefined, PORT: 3000 }, gate)).toBe(false);
  });
});
