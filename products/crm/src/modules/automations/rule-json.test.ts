import { describe, expect, it } from "vitest";
import { ruleJson } from "./service";

describe("a rule's JSON boxes", () => {
  it("reads good JSON and an empty box", () => {
    expect(ruleJson('[{"type":"notify"}]', "[]", "actions")).toEqual([{ type: "notify" }]);
    expect(ruleJson("", "{}", "conditions")).toEqual({});
  });

  it("names the box that is broken", () => {
    expect(() => ruleJson('[{"type": "notify", ', "[]", "actions")).toThrow(/^The actions are not valid JSON: .+Check the commas, brackets and double quotes\.$/);
    expect(() => ruleJson("{oops}", "{}", "conditions")).toThrow(/^The conditions are not valid JSON/);
  });
});
