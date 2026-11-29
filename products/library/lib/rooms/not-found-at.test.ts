import { describe, expect, it } from "vitest";
import { frontPageOf } from "./not-found-at";

const T43 = "A".repeat(43);
const T22 = "b".repeat(22);

describe("a room's not-found page", () => {
  it("gives a page address the way to its room's front page", () => {
    expect(frontPageOf(`/r/${T43}/doc/pricing`)).toBe(`/r/${T43}/`);
    expect(frontPageOf(`/r/${T22}/doc/no-such-page/`)).toBe(`/r/${T22}/`);
  });

  it("gives none to any other address, so those say the link is not active", () => {
    for (const path of [`/r/${T43}/`, `/r/${T43}`, `/r/${T43}/doc/`, `/r/${T43}/doc/a/b`, `/r/short/doc/pricing`, `/r/${T43}/file/abc`, "/p/pge_1", "", null, undefined]) expect(frontPageOf(path), String(path)).toBeNull();
  });

  it("answers from the address alone: the same for a room that exists and one that does not", () => {
    expect(frontPageOf(`/r/${"Z".repeat(43)}/doc/pricing`)).toBe(`/r/${"Z".repeat(43)}/`);
  });
});
