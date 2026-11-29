/**
 * The pure parts of rooms that decide who may come in: the domain rules.
 */
import { describe, expect, it } from "vitest";
import { isAllowed, isBlocked, normaliseDomain, parseDomains } from "./domains";

describe("domains", () => {
  it("reads a list as people write it, and refuses what is not a domain", () => {
    expect(parseDomains("Apex.co.za, @board.apex.co.za\n*.rival.test  apex.co.za")).toEqual({ ok: true, domains: ["apex.co.za", "board.apex.co.za", "rival.test"] });
    expect(parseDomains("not a domain").ok).toBe(false);
    expect(normaliseDomain("localhost")).toBeNull();
  });

  it("a domain covers its subdomains, never a lookalike; a blocked one always wins", () => {
    const room = { allowedDomains: ["apex.co.za"], blockedDomains: ["legal.apex.co.za"] };
    expect(isAllowed(room, "jo@apex.co.za")).toBe(true);
    expect(isAllowed(room, "jo@mail.apex.co.za")).toBe(true);
    expect(isAllowed(room, "jo@notapex.co.za")).toBe(false);
    expect(isBlocked(room, "jo@legal.apex.co.za")).toBe(true);
    expect(isAllowed(room, "jo@legal.apex.co.za")).toBe(false);
  });
});
