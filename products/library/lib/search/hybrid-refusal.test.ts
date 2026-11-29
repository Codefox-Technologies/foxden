import { describe, expect, it } from "vitest";
import { HYBRID_NOT_SERVED_WORDS } from "./hybrid-settings";
import { refusalNote } from "./hybrid";

describe("refusalNote: what a search says when the embedder refused it", () => {
  const notServed = new Error("admin_503:embed_not_configured");

  it("says nothing unasked when Admin has no embedding model, so a fresh install shows no warning", () => {
    expect(refusalNote(notServed, false)).toBeNull();
  });

  it("says the server waits for AI when meaning was asked for", () => {
    expect(refusalNote(notServed, true)).toBe(HYBRID_NOT_SERVED_WORDS);
  });

  it("still says it is not answering for any other refusal", () => {
    expect(refusalNote(new Error("admin_429:limit_reached"), false)).toMatch(/not answering/);
    expect(refusalNote("timeout", true)).toMatch(/not answering/);
  });
});
