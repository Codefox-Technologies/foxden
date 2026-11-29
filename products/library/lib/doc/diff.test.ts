import { describe, expect, it } from "vitest";
import { diff3Merge, diffComm, DIFF_BUDGET, MAX_ITEMS, type Chunk } from "./diff";

/** A seeded generator, so a failure names the sequences that caused it and repeats. */
function random(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}
const r = random(42);
const letters = (most: number, alphabet: number) => Array.from({ length: Math.floor(r() * most) }, () => String.fromCharCode(97 + Math.floor(r() * alphabet)));
function edited(s: string[], alphabet: number): string[] {
  const out = [...s];
  for (let k = Math.floor(r() * 4); k > 0; k--) {
    const at = Math.floor(r() * (out.length + 1));
    const letter = String.fromCharCode(97 + Math.floor(r() * alphabet));
    const op = r();
    if (op < 0.33) out.splice(at, 1);
    else if (op < 0.66) out.splice(at, 0, letter);
    else out.splice(at, 1, letter);
  }
  return out;
}
/** The longest common subsequence's length, the slow sure way. */
function lcs(a: string[], b: string[]): number {
  const t = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  return t[0]![0]!;
}
const sides = (chunks: Chunk<string>[]) => ({
  a: chunks.flatMap((c) => ("common" in c ? c.common : c.buffer1)),
  b: chunks.flatMap((c) => ("common" in c ? c.common : c.buffer2)),
  common: chunks.reduce((n, c) => n + ("common" in c ? c.common.length : 0), 0),
});

describe("the sequence diff", () => {
  it("gives back both sides, keeping as many items in common as can be", () => {
    for (let t = 0; t < 4000; t++) {
      const alphabet = 2 + Math.floor(r() * 6);
      const a = letters(20, alphabet);
      const b = r() < 0.5 ? letters(20, alphabet) : edited(a, alphabet);
      const chunks = diffComm(a, b)!;
      const back = sides(chunks);
      expect(back.a, JSON.stringify({ a, b })).toEqual(a);
      expect(back.b, JSON.stringify({ a, b })).toEqual(b);
      expect(back.common, JSON.stringify({ a, b })).toBe(lcs(a, b));
      // Runs alternate, and none is empty.
      chunks.forEach((c, i) => {
        expect("common" in c ? c.common.length : c.buffer1.length + c.buffer2.length).toBeGreaterThan(0);
        if (i > 0) expect("common" in c).not.toBe("common" in chunks[i - 1]!);
      });
    }
  });

  it("answers null past its budget or its size, never slowly", () => {
    expect(diffComm(["a", "b"], ["c", "d"], 3)).toBeNull();
    expect(diffComm(Array(MAX_ITEMS).fill("x"), ["x"])).toBeNull();
    expect(diffComm(Array(MAX_ITEMS - 1).fill("x"), ["x"])).not.toBeNull();
  });

  // The cases that froze node-diff3 (security review S2), and the worst each kind of input can do
  // within MAX_ITEMS. The bound is generous for a loaded CI box; the times printed are the measure.
  const X = (n: number, s = "x") => Array<string>(n).fill(s);
  const alternating = (n: number, p: string, q: string) => Array.from({ length: n }, (_, i) => (i % 2 ? p : q));
  const doc = (n: number) => Array.from({ length: n }, (_, i) => (i % 2 ? "" : `Paragraph ${i}, as ordinary as they come.`));
  const twoLetters = (n: number) => Array.from({ length: n }, () => String(Math.floor(r() * 2)));
  const cases: Array<[string, string[], string[], "diffs" | "too large"]> = [
    ["3,000 identical lines, one added", X(3000), [...X(3000), "y"], "diffs"],
    ["3,000 identical lines, changed at both ends", ["a", ...X(3000)], [...X(3000), "b"], "diffs"],
    ["an ordinary 5,000-line doc, 100 lines changed", doc(5000), doc(5000).map((l, i) => (i % 100 === 0 ? `${l}!` : l)), "diffs"],
    ["an ordinary 40,000-line doc, 100 lines changed", doc(40_000), doc(40_000).map((l, i) => (i % 400 === 0 ? `${l}!` : l)), "diffs"],
    ["50,000 lines against 50,000 others", X(50_000), X(49_999, "y"), "too large"],
    ["two random 25,000-line texts of two letters", twoLetters(25_000), twoLetters(25_000), "too large"],
    ["50,000 alternating lines, shifted by one", alternating(49_999, "a", "b"), alternating(49_999, "b", "a"), "diffs"],
    ["a 4,000-line doc, every paragraph changed", doc(4000), doc(4000).map((l) => (l ? `${l}!` : l)), "too large"],
  ];
  for (const [name, a, b, expected] of cases) {
    it(`${name}: ${expected}, in bounded time`, () => {
      diffComm(a, b); // warm
      const started = performance.now();
      const result = diffComm(a, b);
      const ms = performance.now() - started;
      console.log(`[diff] ${name}: ${result ? "diffed" : "too large"} in ${ms.toFixed(1)} ms (budget ${DIFF_BUDGET} steps)`);
      expect(result === null ? "too large" : "diffs").toBe(expected);
      if (result) expect(sides(result)).toMatchObject({ a, b });
      expect(ms).toBeLessThan(500);
    });
  }
});

describe("the three-way merge", () => {
  const merge = (a: string, o: string, b: string) => diff3Merge([...a], [...o], [...b]);

  it("takes a change from either side, and the same change on both once", () => {
    expect(merge("aXcde", "abcde", "abcdY")).toEqual([{ ok: [..."aXcdY"] }]);
    expect(merge("aXcde", "abcde", "aXcde")).toEqual([{ ok: [..."aXcde"] }]);
    expect(merge("abcde", "abcde", "")).toEqual([]);
  });

  it("clashes on the same items changed two ways, on neighbours, and on two insertions at one point", () => {
    expect(merge("aXc", "abc", "aYc")).toEqual([{ ok: ["a"] }, { conflict: { a: ["X"], o: ["b"], b: ["Y"] } }, { ok: ["c"] }]);
    expect(merge("aXcd", "abcd", "abYd")).toEqual([{ ok: ["a"] }, { conflict: { a: ["X", "c"], o: ["b", "c"], b: ["b", "Y"] } }, { ok: ["d"] }]);
    expect(merge("aXb", "ab", "aYb")).toEqual([{ ok: ["a"] }, { conflict: { a: ["X"], o: [], b: ["Y"] } }, { ok: ["b"] }]);
  });

  it("answers null when either side is past the budget", () => {
    expect(diff3Merge(["a", "b"], ["c", "d"], ["c", "d"], 3)).toBeNull();
    expect(diff3Merge(["c", "d"], ["c", "d"], ["a", "b"], 3)).toBeNull();
  });
});
