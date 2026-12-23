import { describe, expect, it } from "vitest";
import { railGroups } from "./rail";

describe("the rail", () => {
  it("keeps Settings in view at the foot, and nothing else", () => {
    expect(railGroups("/").flatMap((g) => (g.foot ? g.items.map((i) => i.href) : []))).toEqual(["/settings/sending"]);
  });
});
