import { describe, expect, it } from "vitest";
import { bucketName, foldCategories, FOLDED_ID, MAX_CATEGORIES, type ChartBucket } from "./format";

const bucket = (id: string, label: string, count: number, removed?: boolean): ChartBucket => ({ id, label, count, ...(removed ? { removed } : {}) });

describe("chart labels", () => {
  it("marks an option a later version removed", () => {
    expect(bucketName(bucket("o_bad", "Bad", 2, true))).toBe("Bad (removed)");
    expect(bucketName(bucket("o_good", "Good", 2))).toBe("Good");
  });

  it("draws up to the maximum as they are, so no label is hidden for one spare row", () => {
    const six = Array.from({ length: MAX_CATEGORIES }, (_, i) => bucket(`o${i}`, `Option ${i}`, i + 1));
    expect(foldCategories(six)).toEqual(six);
  });

  it("past the maximum, folds the smallest into one row that names them, apart from a typed-in Other", () => {
    const buckets = [
      bucket("a", "Alpha", 9), bucket("b", "Bravo", 8), bucket("c", "Charlie", 7), bucket("other:", "Other", 6),
      bucket("e", "Echo", 5), bucket("f", "Foxtrot", 2), bucket("g", "Golf", 1, true),
    ];
    const drawn = foldCategories(buckets);
    expect(drawn).toHaveLength(MAX_CATEGORIES);
    const folded = drawn.find((b) => b.id === FOLDED_ID)!;
    expect(folded.count).toBe(3);
    expect(folded.label).toBe("2 other options: Foxtrot, Golf (removed)");
    // The real Other row survives on its own: no two rows read "Other".
    expect(drawn.filter((b) => b.label === "Other")).toHaveLength(1);
    expect(drawn.map((b) => b.id)).toContain("other:");
  });
});
