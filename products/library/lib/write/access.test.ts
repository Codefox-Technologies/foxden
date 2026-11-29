import { describe, expect, it } from "vitest";
import { aiReachIn, aiReadOnlyWords, aiWriteRefused, aiWritesDirectlyIn, type AiWriteSpace } from "./access";

/**
 * What an MCP write may do in a space (§8.3; 0049, ruling D3): the space type's word, with each space's own "AI edits
 * save at once" counting only where the type says suggest, and the actor's own personal space always taking it.
 */
const space = (over: Partial<AiWriteSpace> = {}): AiWriteSpace => ({ kind: "shared", ownerId: null, aiWritesDirectly: false, agents: "suggest", typePlural: "Clients", ...over });
const PROPOSALS_ONLY = { ok: false, reason: "proposals-only", message: "Proposals only." } as const;

describe("aiReachIn", () => {
  it("is the type's word, the switch adding direct writes only where the type says suggest", () => {
    expect(aiReachIn(space({ agents: "write" }), "usr_a")).toBe("write");
    expect(aiReachIn(space({ agents: "suggest" }), "usr_a")).toBe("suggest");
    expect(aiReachIn(space({ agents: "suggest", aiWritesDirectly: true }), "usr_a")).toBe("write");
    expect(aiReachIn(space({ agents: "read", aiWritesDirectly: true }), "usr_a")).toBe("read");
    expect(aiReachIn(space({ agents: "write", aiWritesDirectly: false }), "usr_a")).toBe("write");
  });

  it("always lets the owner's own AI save in their personal space, and nobody else's", () => {
    const own = space({ kind: "personal", ownerId: "usr_a", agents: "suggest", typePlural: null });
    expect(aiReachIn(own, "usr_a")).toBe("write");
    expect(aiReachIn(own, "usr_b")).toBe("suggest");
  });

  it("never lands a write in a mirrored space", () => {
    expect(aiWritesDirectlyIn(space({ kind: "mirrored", agents: "write" }), "usr_a")).toBe(false);
  });
});

describe("aiWriteRefused", () => {
  it("answers nothing where AI writes, the caller's own refusal where it suggests, and forbidden where it only reads", () => {
    expect(aiWriteRefused(space({ agents: "write" }), "usr_a", PROPOSALS_ONLY)).toBeNull();
    expect(aiWriteRefused(space({ agents: "suggest" }), "usr_a", PROPOSALS_ONLY)).toBe(PROPOSALS_ONLY);
    const read = aiWriteRefused(space({ agents: "read" }), "usr_a", PROPOSALS_ONLY);
    // `who`: an admin changes it, which MCP's refusal names (release 2, lib/mcp/refusals.ts).
    expect(read).toEqual({ ok: false, reason: "forbidden", message: aiReadOnlyWords({ typePlural: "Clients" }), who: "admins" });
  });

  it("says, where AI only reads, what stops it and who can change that, in the type's own name", () => {
    const words = aiReadOnlyWords({ typePlural: "Matters" });
    expect(words).toMatch(/^AI only reads in Matters/);
    expect(words).toMatch(/A manager decides .* under Settings, Space types/);
    expect(words).not.toMatch(/[–—]/);
  });
});
