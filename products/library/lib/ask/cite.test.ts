import { describe, expect, it } from "vitest";
import { findAnchor } from "@/lib/comments/quote";
import { checkClaims, citationHref, locate, readClaims, type RawClaim } from "./cite";
import type { Passage } from "./context";

/**
 * An answer checked against what it was sent (design §13.2): a quote stands only when it is in its passage whole,
 * and a claim stands only when every quote it gives does. Forged quotes, partial ones, passages never sent and
 * claims citing nothing are dropped.
 */

const page = (id: string, kind: "doc" | "file" = "doc") => ({ id, title: `Page ${id}`, kind, space: { id: "spc_1", slug: "handbook", name: "Handbook" } });
const passages: Passage[] = [
  { n: 1, page: page("pge_a"), versionId: "ver_a", version: 3, text: "Refunds\nEnterprise customers may ask for a refund within ninety days.\nOthers within thirty." },
  { n: 2, page: page("pge_b", "file"), versionId: "ver_b", version: 1, text: "The refund desk is open on weekdays." },
];
const claim = (text: string, ...citations: Array<[number, string]>): RawClaim => ({ text, citations: citations.map(([passage, quote]) => ({ passage, quote })) });

describe("checkClaims", () => {
  it("keeps a claim whose every quote is in its passage, as the passage's own characters", () => {
    const [kept] = checkClaims([claim("Enterprise gets ninety days.", [1, "may ask for a refund within ninety days"])], passages);
    expect(kept!.citations).toEqual([
      { n: 1, page: passages[0]!.page, versionId: "ver_a", version: 3, quote: "may ask for a refund within ninety days", href: expect.stringMatching(/^\/p\/pge_a\/cited\?v=3&quote=/), savedFromAsk: false },
    ]);
  });

  it("reads a quote reflowed across lines as the passage has it, so the page finds it again", () => {
    const [kept] = checkClaims([claim("Both rules.", [1, "within ninety days. Others  within"])], passages);
    expect(kept!.citations[0]!.quote).toBe("within ninety days.\nOthers within");
    expect(findAnchor(passages[0]!.text, kept!.citations[0]!.quote)).toMatchObject({ found: "one" });
  });

  it("drops a forged quote, and the claim with it", () => {
    expect(checkClaims([claim("Everyone gets a year.", [1, "a refund within a year"])], passages)).toEqual([]);
  });

  it("drops a partial quote: only some of it there, or two pieces joined", () => {
    expect(checkClaims([claim("Ninety days, and more.", [1, "within ninety days, or one hundred for partners"])], passages)).toEqual([]);
    expect(checkClaims([claim("Joined.", [1, "Enterprise customers ... ninety days"])], passages)).toEqual([]);
    expect(checkClaims([claim("Joined.", [1, "Enterprise customers ninety days"])], passages)).toEqual([]);
  });

  it("drops a claim when any one of its quotes fails, a claim citing nothing, and a passage never sent", () => {
    const raw = [
      claim("Half true.", [1, "ninety days"], [2, "open every day"]),
      claim("Uncited."),
      claim("Passage nine.", [9, "ninety days"]),
      claim("Too short.", [1, "a"]),
      claim("The desk.", [2, "open on weekdays"]),
    ];
    expect(checkClaims(raw, passages).map((c) => c.text)).toEqual(["The desk."]);
  });

  it("a file's citation opens the file at that version", () => {
    const [kept] = checkClaims([claim("The desk.", [2, "open on weekdays"])], passages);
    expect(kept!.citations[0]!.href).toBe("/p/pge_b?v=1");
  });
});

describe("readClaims", () => {
  it("reads the schema's shape, and nothing else as an answer", () => {
    expect(readClaims(JSON.stringify({ claims: [{ text: "x", citations: [{ passage: 1, quote: "abc" }] }] }))).toHaveLength(1);
    expect(readClaims("not json")).toBeNull();
    expect(readClaims(JSON.stringify({ answer: "ninety days" }))).toBeNull();
    expect(readClaims(JSON.stringify({ claims: [{ text: "x", citations: [{ passage: "one", quote: "abc" }] }] }))).toBeNull();
  });
});

describe("locate and citationHref", () => {
  it("never finds a quote of fewer than three characters, or one not there", () => {
    expect(locate("abc def", "ab")).toBeNull();
    expect(locate("abc def", "abc  def")).toBe("abc def");
    expect(locate("abc def", "abd")).toBeNull();
  });

  it("carries at most 500 characters of the quote in a doc citation's address", () => {
    const href = citationHref({ id: "pge_a", kind: "doc" }, 2, "x".repeat(900));
    expect(new URL(href, "http://h").searchParams.get("quote")).toHaveLength(500);
  });
});
