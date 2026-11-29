import { describe, expect, it } from "vitest";
import { OPEN_JOINS_DEFAULT, OPEN_JOINS_MAX, OPEN_JOINS_MIN, openJoinsOf, parseOpenJoins } from "./open-link-limit";

describe("an open link's hourly number", () => {
  it("is 100 for a room with none of its own, and the room's own otherwise", () => {
    expect(OPEN_JOINS_DEFAULT).toBe(100);
    expect(openJoinsOf({ openJoinsHourly: null })).toBe(100);
    expect(openJoinsOf({ openJoinsHourly: 2 })).toBe(2);
  });

  it("takes a whole number from 1 to what a link holds in all, as a number or its digits", () => {
    expect([OPEN_JOINS_MIN, OPEN_JOINS_MAX]).toEqual([1, 500]);
    for (const ok of [1, 25, 100, 500, "1", " 250 ", "500"]) expect(parseOpenJoins(ok), String(ok)).toBe(Number(ok));
    for (const bad of [0, 501, -3, 2.5, "0", "501", "1e2", "ten", "", "12 3", null, undefined, true, NaN, Infinity, [25]]) expect(parseOpenJoins(bad), String(bad)).toBeNull();
  });
});
