import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS } from "./limits";
import { APP_AI_TIERS, assessReadiness } from "./readiness";

describe("APP_AI_TIERS", () => {
  it("lists Library's Ask on fast and best, and its hybrid search on embed (FL-25)", () => {
    expect(APP_AI_TIERS.library.map((u) => [u.tier, Boolean(u.optional)])).toEqual([["fast", false], ["best", false], ["embed", true]]);
  });

  it("blocks Library when no vendor serves its Ask, and only asks for attention on search", () => {
    const { status, checks } = assessReadiness({
      app: "library",
      tiers: APP_AI_TIERS.library,
      resolved: (tier) => (tier === "embed" ? "text-embedding-3-small" : tier === "fast" ? "claude-haiku-4-5" : "claude-sonnet-5"),
      configured: [],
      limits: DEFAULT_LIMITS,
      usage: { dailyCalls: 0, monthlySpendMicroUsd: 0 },
      evaluated: () => false,
    });
    expect(status).toBe("blocked");
    expect(checks.filter((c) => c.severity === "blocked").map((c) => c.tier)).toEqual(["fast", "best"]);
    expect(checks.find((c) => c.tier === "embed")?.severity).toBe("attention");
  });
});
