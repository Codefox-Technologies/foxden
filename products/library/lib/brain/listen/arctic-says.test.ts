import { describe, expect, it } from "vitest";
import { arcticSaysAnything } from "./file";

const summary = { tldr: "", decisions: [], actionItems: [], topics: [] };

describe("arcticSaysAnything: a meeting is filed only when Arctic wrote something about it", () => {
  it("is false with AI off in Arctic: no summary, or an empty one, and no notes", () => {
    expect(arcticSaysAnything({ summary: null, notes: null })).toBe(false);
    expect(arcticSaysAnything({ summary, notes: "  \n" })).toBe(false);
  });

  it("is true for any one of the summary's parts or written notes", () => {
    expect(arcticSaysAnything({ summary: { ...summary, tldr: "We agreed." }, notes: null })).toBe(true);
    expect(arcticSaysAnything({ summary: { ...summary, decisions: ["Ship"] }, notes: null })).toBe(true);
    expect(arcticSaysAnything({ summary: { ...summary, actionItems: [{ text: "Send", owner: null }] }, notes: null })).toBe(true);
    expect(arcticSaysAnything({ summary: { ...summary, topics: ["Pricing"] }, notes: null })).toBe(true);
    expect(arcticSaysAnything({ summary: null, notes: "## Notes\nText" })).toBe(true);
  });
});
