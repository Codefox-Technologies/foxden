import { describe, expect, it } from "vitest";
import { guessDealMapping } from "./csv";

describe("a deals file's headings", () => {
  it("are matched to the contact's fields under their own names", () => {
    expect(guessDealMapping(["Contact first name", "Contact last name", "Contact email", "Contact phone", "Contact name", "Contact"])).toEqual([
      "firstName",
      "lastName",
      "email",
      "phone",
      "fullName",
      "fullName",
    ]);
  });
});
