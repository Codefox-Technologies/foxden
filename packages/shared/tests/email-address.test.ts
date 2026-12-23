import { describe, expect, it } from "vitest";
import { isEmailAddress as browserRule } from "../../brand/react/email-input.ts";
import { isEmailAddress } from "../src/email/address.ts";

const YES = ["dana@northwind.example", "dana.o'neil+work@mail.northwind.example", "دانا@northwind.example"];
const NO = ["", "dana", "dana@northwind", "@northwind.example", "dana@", "dana@.example", "dana@northwind..example", "dana@northwind.example.", "a@b@northwind.example", "dana smith@northwind.example"];

describe("an address a person typed", () => {
  it.each(YES)("takes %s", (v) => expect([isEmailAddress(v), browserRule(v)]).toEqual([true, true]));
  it.each(NO)("refuses %j", (v) => expect([isEmailAddress(v), browserRule(v)]).toEqual([false, false]));
  it("refuses a control character", () => expect(isEmailAddress("dana\u0000@northwind.example")).toBe(false));
  it("refuses one longer than an address can be", () => {
    expect(isEmailAddress(`${"a".repeat(250)}@northwind.example`)).toBe(false);
  });
});
