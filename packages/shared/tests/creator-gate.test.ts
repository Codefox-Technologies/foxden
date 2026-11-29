import { describe, expect, it, vi } from "vitest";
import type { AccessDecision } from "../src/auth/grants.ts";
import {
  CREATOR_REFUSALS,
  creatorRefusalDetail,
  keyCreatorRefusal,
  type KeyCreatorGate,
} from "../src/keys/creator-gate.ts";

/**
 * The creator gate's own tests. The attack it names (AGENTS.md rule 4): a
 * person is suspended, or their grant is revoked in Codefox Admin, and the API
 * key they minted keeps acting as them. Every case below is one way that key
 * must stop, and the cases where it must not.
 */

const ALLOW: AccessDecision = { allow: true, wouldDeny: false, reason: null };
const DENY: AccessDecision = { allow: false, wouldDeny: true, reason: "grant_revoked" };
const SHADOW: AccessDecision = { allow: true, wouldDeny: true, reason: "no_grant" };

interface Creator {
  id: string;
  disabledAt: Date | null;
}

function gate(
  creators: Record<string, Creator>,
  decision: AccessDecision | null,
): KeyCreatorGate<Creator> & { asked: string[]; warnings: string[] } {
  const asked: string[] = [];
  const warnings: string[] = [];
  return {
    asked,
    warnings,
    findCreator: async (id) => creators[id] ?? null,
    isSwitchedOff: (c) => c.disabledAt !== null,
    decideAccess: decision
      ? async (id) => {
          asked.push(id);
          return decision;
        }
      : undefined,
    logger: { warn: (m) => warnings.push(m) },
  };
}

const live = { u1: { id: "u1", disabledAt: null } };
const off = { u1: { id: "u1", disabledAt: new Date(0) } };

describe("keyCreatorRefusal: a key stops with its creator", () => {
  it("passes a live creator the feed allows", async () => {
    const g = gate(live, ALLOW);
    expect(await keyCreatorRefusal("u1", g)).toBeNull();
    expect(g.asked).toEqual(["u1"]);
  });

  it("refuses a key whose creator row is gone, without asking the feed", async () => {
    const g = gate({}, ALLOW);
    expect(await keyCreatorRefusal("gone", g)).toBe("creator_removed");
    expect(g.asked).toEqual([]);
  });

  it("refuses a key whose creator the product switched off, without asking the feed", async () => {
    const g = gate(off, ALLOW);
    expect(await keyCreatorRefusal("u1", g)).toBe("creator_off");
    expect(g.asked).toEqual([]);
  });

  it("refuses a key whose creator Admin's feed denies (a revoked grant, a suspension), and logs it by id", async () => {
    const g = gate(live, DENY);
    expect(await keyCreatorRefusal("u1", g)).toBe("creator_off");
    expect(g.warnings).toEqual(["[access] denying u1: grant_revoked"]);
  });

  it("allows under shadow mode, and reports what enforce would refuse", async () => {
    const g = gate(live, SHADOW);
    expect(await keyCreatorRefusal("u1", g)).toBeNull();
    expect(g.warnings).toEqual(["[access] would deny u1: no_grant"]);
  });

  it("with no feed, the product's own switch is the whole rule", async () => {
    expect(await keyCreatorRefusal("u1", gate(live, null))).toBeNull();
    expect(await keyCreatorRefusal("u1", gate(off, null))).toBe("creator_off");
    expect(await keyCreatorRefusal("gone", gate({}, null))).toBe("creator_removed");
  });

  it("with no local switch, a creator row is enough until the feed says otherwise", async () => {
    const findCreator = vi.fn(async (id: string) => ({ id }));
    expect(await keyCreatorRefusal("u1", { findCreator })).toBeNull();
    expect(await keyCreatorRefusal("u1", { findCreator, decideAccess: async () => DENY, logger: { warn() {} } })).toBe(
      "creator_off",
    );
  });

  it("skipFeed exempts one key from the feed and never from the product's own switch", async () => {
    const allowed = gate(live, DENY);
    expect(await keyCreatorRefusal("u1", allowed, { skipFeed: true })).toBeNull();
    expect(allowed.asked).toEqual([]);
    expect(await keyCreatorRefusal("u1", gate(off, DENY), { skipFeed: true })).toBe("creator_off");
    expect(await keyCreatorRefusal("gone", gate({}, DENY), { skipFeed: true })).toBe("creator_removed");
  });

  it("asks the feed about the key's creator, never anybody else", async () => {
    const g = gate({ ...live, u2: { id: "u2", disabledAt: null } }, ALLOW);
    await keyCreatorRefusal("u2", g);
    expect(g.asked).toEqual(["u2"]);
  });
});

describe("creatorRefusalDetail: the words, once", () => {
  it("names the product and the cause, and where a replacement is minted", () => {
    expect(creatorRefusalDetail("creator_removed", "Pampas")).toContain("no longer a Pampas user");
    expect(creatorRefusalDetail("creator_off", "Corsac")).toContain("no longer has access to Corsac");
    for (const r of CREATOR_REFUSALS) {
      expect(creatorRefusalDetail(r, "Fennec")).toContain("Settings, API keys");
      expect(creatorRefusalDetail(r, "Fennec", "Settings, Keys")).toContain("Settings, Keys");
    }
  });
});
