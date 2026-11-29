import { describe, expect, it } from "vitest";
import { rowsInFile } from "./csv-import";

describe("an import's result", () => {
  it("counts the duplicates whose blanks were filled once, inside the duplicates", () => {
    // Four rows: three already here (two of them filled in), one missing its details.
    const counts = [
      { label: "New leads", value: 0 },
      { label: "Already in your CRM", value: 3 },
      { label: "Already here, blanks filled", value: 2, within: true },
      { label: "Missing or invalid details", value: 1 },
    ];
    expect(rowsInFile(counts)).toBe(4);
  });
});
