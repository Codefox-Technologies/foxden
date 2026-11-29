import { describe, expect, it } from "vitest";
import { commitCredit } from "./git";

describe("commitCredit: who a version from a commit, and the folder made for it, is credited to", () => {
  const people = new Map([["ada@acme.test", "usr_ada"]]);

  it("is the person here with the git author's address", () => {
    expect(commitCredit(people, "usr_owner", { name: "Ada", email: "ada@acme.test" })).toEqual({ authorIds: ["usr_ada"], imported: { by: "usr_owner", author: null } });
  });

  it("is the git author by name when nobody here has their address, never whoever set up the mirror", () => {
    // The Suite guide's commits: its folders were "New, by owner" on Home before.
    expect(commitCredit(people, "usr_owner", { name: "Vulpes Library", email: "suite-guide@library.invalid" })).toEqual({ authorIds: [], imported: { by: "usr_owner", author: "Vulpes Library" } });
    expect(commitCredit(people, "usr_owner", { name: " ", email: "" }).imported.author).toBe("An unknown author");
  });
});
