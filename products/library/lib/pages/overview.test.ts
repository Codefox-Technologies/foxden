import { describe, expect, it } from "vitest";
import { firstStepSpace } from "./overview";

const at = (name: string, kind: string, changedAt: Date | null) => ({ space: { name, kind }, changedAt });

describe("firstStepSpace: where Home's first step sends a newcomer", () => {
  it("is the shared space last worked in, and says so", () => {
    const busy = at("Projects", "shared", new Date("2026-11-20"));
    expect(firstStepSpace([at("Mine", "personal", new Date("2026-11-22")), busy, at("Wiki", "shared", null)])).toEqual({ at: busy, latest: true });
  });

  it("on a fresh install, where nobody has written yet, is a space to start in, not one called the latest work", () => {
    const wiki = at("Wiki", "shared", null);
    expect(firstStepSpace([at("Suite guide", "mirrored", null), wiki, at("Templates", "shared", null)])).toEqual({ at: wiki, latest: false });
  });

  it("is nothing with no shared space", () => {
    expect(firstStepSpace([at("Mine", "personal", null)])).toBeNull();
  });
});
