import { describe, expect, it } from "vitest";
import { meetingCapSec } from "./meetingCap.js";

describe("meetingCapSec", () => {
  const ceiling = 4 * 3600;

  it("keeps the instance's cap when the dispatch names none", () => {
    expect(meetingCapSec(undefined, ceiling)).toBe(ceiling);
  });

  it("honours a shorter cap from the app", () => {
    expect(meetingCapSec(45 * 60, ceiling)).toBe(2700);
  });

  it("never lets a dispatch extend past the instance's cap", () => {
    expect(meetingCapSec(10 * 3600, ceiling)).toBe(ceiling);
  });

  it("ignores anything that is not a positive whole number of seconds", () => {
    for (const bad of [0, -60, 1.5, "2700", null, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(meetingCapSec(bad, ceiling)).toBe(ceiling);
    }
  });
});
