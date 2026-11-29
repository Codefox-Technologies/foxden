import { describe, expect, it } from "vitest";
import { MAX_DIFF_BYTES } from "@/lib/mcp/diff";
import { attributeBlocks, BLOCK_TEXT_CHARS, MAX_AUTHOR_VERSIONS, type AuthorSource } from "./authors";

/** The walk over these markdown texts, version 1 first, each block as "version: text". */
function walk(...texts: string[]): string[] {
  return blocksOf(texts.map((markdown, n) => ({ number: n + 1, markdown })));
}

function blocksOf(sources: AuthorSource[]): string[] {
  const found = attributeBlocks(sources);
  if (found.kind !== "ok") throw new Error(found.kind);
  return found.blocks.map((b) => `${b.version}: ${b.text}`);
}

describe("who wrote each block", () => {
  it("gives the first version every block it has", () => {
    expect(attributeBlocks([{ number: 1, markdown: "# Plan\n\nWe ship in May.\n" }])).toEqual({
      kind: "ok",
      version: 1,
      from: 1,
      truncated: false,
      blocks: [
        { version: 1, text: "Plan" },
        { version: 1, text: "We ship in May." },
      ],
    });
  });

  it("keeps a block's version while it stays the same", () => {
    expect(walk("First.\n\nSecond.\n", "First.\n\nSecond.\n\nThird.\n", "First.\n\nSecond.\n\nThird.\n")).toEqual(["1: First.", "1: Second.", "2: Third."]);
  });

  it("moves a block whose words were edited to the version that edited it", () => {
    expect(walk("We ship in May.\n\nThe team is three.\n", "We ship in June.\n\nThe team is three.\n")).toEqual(["2: We ship in June.", "1: The team is three."]);
  });

  it("gives an added block to the version that added it, wherever it stands", () => {
    expect(walk("First.\n\nLast.\n", "Opening.\n\nFirst.\n\nMiddle.\n\nLast.\n")).toEqual(["2: Opening.", "1: First.", "2: Middle.", "1: Last."]);
  });

  it("drops a removed block and leaves the rest as they were", () => {
    expect(walk("One.\n\nTwo.\n\nThree.\n", "One.\n\nThree.\n")).toEqual(["1: One.", "1: Three."]);
  });

  it("gives a block moved elsewhere to the version that moved it, as History's comparison sees it", () => {
    expect(walk("Para A.\n\nPara B.\n\nPara C.\n", "Para C.\n\nPara A.\n\nPara B.\n")).toEqual(["2: Para C.", "1: Para A.", "1: Para B."]);
  });

  it("counts each list item and table cell as a block of its own", () => {
    const v1 = "- milk\n- eggs\n\n| Item | Qty |\n|---|---|\n| milk | 1 |\n";
    const v2 = "- milk\n- bread\n\n| Item | Qty |\n|---|---|\n| milk | 2 |\n";
    expect(walk(v1, v2)).toEqual(["1: milk", "2: bread", "1: Item", "1: Qty", "1: milk", "2: 2"]);
  });

  it("gives text restored word for word to the version that restored it", () => {
    expect(walk("Alpha.\n", "Beta.\n", "Alpha.\n")).toEqual(["3: Alpha."]);
  });

  it("skips a version with no text", () => {
    expect(blocksOf([{ number: 1, markdown: "Kept.\n" }, { number: 2, markdown: null }, { number: 3, markdown: "Kept.\n\nAdded.\n" }])).toEqual(["1: Kept.", "3: Added."]);
  });

  it("sends at most BLOCK_TEXT_CHARS of a block's text", () => {
    const [block] = blocksOf([{ number: 1, markdown: `${"word ".repeat(100)}\n` }]);
    expect(block).toBe(`1: ${"word ".repeat(100).slice(0, BLOCK_TEXT_CHARS)}`);
  });

  it("orders the versions by number whatever order they come in", () => {
    expect(blocksOf([{ number: 2, markdown: "One.\n\nTwo.\n" }, { number: 1, markdown: "One.\n" }])).toEqual(["1: One.", "2: Two."]);
  });
});

describe("where the walk stops", () => {
  it("reads only the newest MAX_AUTHOR_VERSIONS versions, and marks blocks from before them as written earlier", () => {
    const sources: AuthorSource[] = Array.from({ length: MAX_AUTHOR_VERSIONS + 5 }, (_, n) => ({ number: n + 1, markdown: n + 1 === MAX_AUTHOR_VERSIONS + 5 ? "Old.\n\nNew.\n" : "Old.\n" }));
    const found = attributeBlocks(sources);
    expect(found).toMatchObject({ kind: "ok", version: MAX_AUTHOR_VERSIONS + 5, from: 6, truncated: true });
    expect(found.kind === "ok" && found.blocks).toEqual([
      { version: null, text: "Old." },
      { version: MAX_AUTHOR_VERSIONS + 5, text: "New." },
    ]);
  });

  it("ends at a version too large to compare: blocks from before it have no version", () => {
    const found = attributeBlocks([
      { number: 1, markdown: "Ancient.\n" },
      { number: 2, markdown: null, tooLarge: true },
      { number: 3, markdown: "Kept.\n" },
      { number: 4, markdown: "Kept.\n\nAdded.\n" },
    ]);
    expect(found).toEqual({
      kind: "ok",
      version: 4,
      from: 3,
      truncated: true,
      blocks: [
        { version: null, text: "Kept." },
        { version: 4, text: "Added." },
      ],
    });
  });

  it("measures a version's size in bytes when it is not marked", () => {
    const big = `${"é".repeat(MAX_DIFF_BYTES / 2 + 1)}\n`;
    expect(attributeBlocks([{ number: 1, markdown: big }, { number: 2, markdown: "Short.\n" }])).toMatchObject({ kind: "ok", from: 2, truncated: true });
    expect(attributeBlocks([{ number: 1, markdown: "Short.\n" }, { number: 2, markdown: big }])).toEqual({ kind: "too-large" });
  });

  it("says when the latest version is too large, and when there is no version with text", () => {
    expect(attributeBlocks([{ number: 1, markdown: "Small.\n" }, { number: 2, markdown: null, tooLarge: true }])).toEqual({ kind: "too-large" });
    expect(attributeBlocks([{ number: 1, markdown: null }])).toEqual({ kind: "no-versions" });
    expect(attributeBlocks([])).toEqual({ kind: "no-versions" });
  });
});
