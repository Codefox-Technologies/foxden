import { describe, expect, it } from "vitest";
import { COMPACT_TOOLS, GATEWAY_TOOLS } from "./gateway-tools";

/**
 * What a connection costs a model before its first question. A compact connection (the default) is the
 * whole suite's way in, so its listing is a budget, not a by-product: about 2,600 tokens
 * (10,253 characters, once files and prompts joined and the compact form was trimmed to fit), held here with some room. Raising a budget is a decision for review, made by
 * editing the number with the reason beside it, never by drift; a description that needs more words
 * belongs in the tool's answer, which costs nothing until the tool is called.
 */
const COMPACT_LISTING_MAX_CHARS = 11_000;
const DESCRIPTION_MAX_CHARS = 800;

const size = (value: unknown) => JSON.stringify(value).length;

describe("what the gateway's own tools cost a model", () => {
  it("keeps a compact connection's whole listing within its budget", () => {
    expect(size(COMPACT_TOOLS)).toBeLessThanOrEqual(COMPACT_LISTING_MAX_CHARS);
  });

  it("keeps every gateway tool's description short enough to read at a glance", () => {
    for (const tool of new Set([...COMPACT_TOOLS, ...GATEWAY_TOOLS])) {
      expect((tool.description ?? "").length, tool.name).toBeLessThanOrEqual(DESCRIPTION_MAX_CHARS);
    }
  });
});
