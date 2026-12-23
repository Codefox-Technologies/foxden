import { describe, expect, it } from "vitest";
import { xLength } from "./measure";
import { renderTarget } from "../render";
import { x } from "./x";

describe("X's weighted count", () => {
  it("counts a long address as 23, with its path, query and fragment", () => {
    expect(xLength(`https://example.com/${"a".repeat(300)}?q=${"b".repeat(100)}#c`)).toBe(23);
    expect(xLength("Hi http://test.co")).toBe(26);
    expect(xLength("http://a.io")).toBe(23);
  });

  it("counts each of several addresses, and leaves the punctuation after one outside it", () => {
    expect(xLength(Array(10).fill("https://www.twitter.com/aloha").join(" "))).toBe(239);
    expect(xLength("See example.com/a, www.example.org/b. (https://en.wikipedia.org/wiki/Fox_(animal))!")).toBe("See , . ()!".length + 3 * 23);
  });

  it("reads an address without a scheme only where X does", () => {
    expect(xLength("example.com")).toBe(23);
    expect(xLength("e.g. 3.14 and file.notanending")).toBe("e.g. 3.14 and file.notanending".length);
    expect(xLength("sam@example.com")).toBe("sam@example.com".length);
    expect(xLength("sam.name@example.com")).toBe("sam.name@example.com".length);
    expect(xLength("#example.com")).toBe("#example.com".length);
  });

  it("counts every emoji as 2, joined ones included", () => {
    for (const emoji of ["😀", "👨‍👩‍👧‍👦", "🙋🏽", "👨‍🎤", "🇬🇧", "1️⃣", "❤️", "❤", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "🏳‍🌈", "©️"]) expect(xLength(emoji), emoji).toBe(2);
    expect(xLength("H🐱☺👨‍👩‍👧‍👦")).toBe(7);
    expect(xLength("©®")).toBe(2);
  });

  it("counts Chinese, Japanese and Korean as 2, and reads composed letters as one", () => {
    expect(xLength("日本語テキスト한글")).toBe(18);
    expect(xLength("cafe\u0301")).toBe(4);
    expect(xLength("‘quoted’ “words”, a–b")).toBe("‘quoted’ “words”, a–b".length);
  });

  it("counts mixed text, with an address beside other alphabets", () => {
    expect(xLength("新着 https://example.com/は 🎉")).toBe(4 + 1 + 23 + 2 + 1 + 2);
    expect(xLength("詳しくはexample.comへ")).toBe(8 + 23 + 2);
    expect(xLength("http://twitter.comは")).toBe(25);
  });

  it("holds the 280 boundary", () => {
    const max = x.limits.text.max;
    expect(x.measure("a".repeat(280))).toBe(max);
    expect(x.measure("a".repeat(281))).toBeGreaterThan(max);
    expect(x.measure("字".repeat(140))).toBe(max);
    expect(x.measure(`${"a".repeat(256)} https://example.com/${"p".repeat(200)}`)).toBe(max);
    expect(x.measure(`${"a".repeat(257)} https://example.com`)).toBe(max + 1);
  });

  it("leaves out what X leaves out: a hyphen first, an ending run on, a query with no path, a long t.co", () => {
    // Each value is what X's own `twitter-text` 3.1 answers for the same words.
    expect(xLength("-example.com")).toBe(12);
    expect(xLength("example.com+")).toBe(12);
    expect(xLength("t.co+")).toBe(5);
    expect(xLength("t.co?t.co日,?-ß%")).toBe(35);
    expect(xLength("éexample.com")).toBe(24);
    expect(xLength("a😀t.coБ")).toBe(27);
    expect(xLength("https://T.CO/abc.def")).toBe(27);
    expect(xLength(`https://t.co/${"a".repeat(41)}`)).toBe(54);
    expect(xLength("Read www.example.com/a?b=c.")).toBe(29);
    expect(xLength("http://пример.рф/путь")).toBe(23);
  });

  it("stays quick on the longest words the composer takes", () => {
    const started = Date.now();
    for (const long of ["日".repeat(64_000), "a.".repeat(32_000), "日.".repeat(32_000), "http://".repeat(9_000)]) xLength(long);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("X's count where Growth checks a post", () => {
  const draft = (text: string, comment?: string) => ({ text, versions: {}, link: null, media: [], ...(comment ? { firstComment: { text: comment } } : {}) });
  const stops = (r: ReturnType<typeof renderTarget>) => r.findings.filter((f) => f.severity === "stop").map((f) => f.code);

  it("passes a post with a long address that X takes, and stops one X refuses", () => {
    const fits = renderTarget(draft(`${"a".repeat(250)} https://example.com/${"p".repeat(400)}`), { network: "x", handle: "x" });
    expect(fits.length).toEqual({ used: 274, max: 280 });
    expect(stops(fits)).toEqual([]);
    const over = renderTarget(draft("字".repeat(141)), { network: "x", handle: "x" });
    expect(over.length).toEqual({ used: 282, max: 280 });
    expect(stops(over)).not.toEqual([]);
  });

  it("counts a first comment the same way", () => {
    const r = renderTarget(draft("Out now.", `${"🎉".repeat(130)} https://example.com/${"p".repeat(300)}`), { network: "x", handle: "x" });
    expect(r.commentLength).toEqual({ used: 284, max: 280 });
    expect(stops(r)).toContain("comment_too_long");
  });
});
