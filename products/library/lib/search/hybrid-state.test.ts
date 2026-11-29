import { describe, expect, it } from "vitest";
import { HYBRID_NOT_SERVED_WORDS, HYBRID_WORDS, embedNotServed, hybridState } from "./hybrid-settings";

const ready = { on: true, vectors: true, configured: true, lastError: null };

describe("hybridState: whether search by meaning runs, in words", () => {
  it("is on when everything it needs is there", () => {
    expect(hybridState(ready)).toEqual({ state: "on", words: HYBRID_WORDS.on });
  });

  it("waits for AI when Admin has no embedding model to serve, though Library is connected", () => {
    // The newcomer test: Settings said "Words and meaning" and "0 of 33 pages can be found by meaning; the rest are on
    // their way" while every call was refused.
    expect(hybridState({ ...ready, lastError: "admin_503:embed_not_configured" })).toEqual({ state: "no-embed-model", words: HYBRID_NOT_SERVED_WORDS });
  });

  it("stays on for any other refusal, which is said on its own line", () => {
    expect(hybridState({ ...ready, lastError: "admin_429:limit_reached" }).state).toBe("on");
    expect(embedNotServed("admin_429:limit_reached")).toBe(false);
  });

  it("keeps the earlier reasons first", () => {
    expect(hybridState({ ...ready, on: false }).state).toBe("off");
    expect(hybridState({ ...ready, vectors: false }).state).toBe("no-extension");
    expect(hybridState({ ...ready, configured: false, lastError: "admin_503:embed_not_configured" })).toEqual({ state: "no-embed-model", words: HYBRID_WORDS["no-embed-model"] });
  });
});
