import { describe, expect, it } from "vitest";
import { scoreView } from "./score-view";

describe("the prospect page's score cards", () => {
  it("draws a V2 prospect's pack contributions, not the V1 bars that read 'not scored yet' beside its score", () => {
    expect(scoreView({ lastScoredAt: new Date() }, { contributions: [] })).toBe("signals");
  });
  it("says 'not scored yet' only for a prospect never scored", () => {
    expect(scoreView({ lastScoredAt: new Date() }, null)).toBe("components");
    expect(scoreView({ lastScoredAt: null }, null)).toBe("unscored");
  });
});
