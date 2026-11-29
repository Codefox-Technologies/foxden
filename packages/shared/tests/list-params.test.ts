import { describe, expect, it } from "vitest";
import { enumParam, hrefWith, textParam } from "../src/list/params.ts";

describe("textParam", () => {
  it("drops absent, empty and repeated values", () => {
    expect(textParam(undefined)).toBeUndefined();
    expect(textParam("")).toBeUndefined();
    expect(textParam(["a", "b"])).toBeUndefined();
  });
});

describe("enumParam", () => {
  const STATUSES = ["new", "contacted"] as const;
  it("drops an unknown value to undefined", () => expect(enumParam("won", STATUSES)).toBeUndefined());
  it("does not accept an array", () => expect(enumParam(["new"], STATUSES)).toBeUndefined());
});

describe("hrefWith", () => {
  it("keeps set params in order and encodes them", () => {
    expect(hrefWith("/api/leads/export", { status: "new", q: "a&b", page: 2 })).toBe(
      "/api/leads/export?status=new&q=a%26b&page=2",
    );
  });
});
