import { describe, expect, it } from "vitest";
import { consoleTurnsAway } from "./asked-for";

describe("where the console sends somebody it does not let in", () => {
  it("brings a signed-out person back to the page they asked for, its query with it", () => {
    expect(consoleTurnsAway("/people/idn_1?tab=access", false)).toBe("/signin?next=%2Fpeople%2Fidn_1%3Ftab%3Daccess");
    expect(consoleTurnsAway("/", false)).toBe("/signin");
    expect(consoleTurnsAway(null, false)).toBe("/signin");
  });

  it("refuses a page by name to somebody with no level in Admin, and gives the bare address their own profile", () => {
    expect(consoleTurnsAway("/usage", true)).toBe("/signin?refused=no_console_access&next=%2Fusage");
    expect(consoleTurnsAway("/", true)).toBe("/profile");
  });

  it("never carries an address on another site (an open redirect)", () => {
    for (const bad of ["//evil.example", "https://evil.example", "/\\evil.example"]) {
      expect(consoleTurnsAway(bad, false)).toBe("/signin");
      expect(consoleTurnsAway(bad, true)).toBe("/profile");
    }
  });
});
