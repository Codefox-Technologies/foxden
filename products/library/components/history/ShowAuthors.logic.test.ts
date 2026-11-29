import { describe, expect, it } from "vitest";
import { authorLabel as historyAuthorLabel } from "@/components/history/provenance";
import { markdownToDoc } from "@/lib/doc/codec";
import { attributeBlocks, BLOCK_TEXT_CHARS, type AuthoredVersion } from "@/lib/history/authors";
import { blocksIn } from "@/lib/history/diff";
import { authorLabel, BEFORE, blocksAt, buildKey, cardWho, facesOf, huesOf, keyLabel, matchBlocks, paintCss, paintOf, TEXT_CHARS, versionHref } from "./ShowAuthors.logic";

/** A version by these names, each a person whose id is `usr_` and their name. */
const version = (number: number, authors: string[], extra: Partial<AuthoredVersion> = {}): AuthoredVersion => ({ number, createdAt: "2026-11-20T10:00:00.000Z", authors, faces: authors.map((a) => ({ id: `usr_${a}`, image: null })), machine: null, channel: "editor", ...extra });

/** The server's blocks for these versions' texts, version 1 first (lib/history/authors.ts's own walk). */
function attributed(...texts: string[]) {
  const found = attributeBlocks(texts.map((markdown, n) => ({ number: n + 1, markdown })));
  if (found.kind !== "ok") throw new Error(found.kind);
  return found.blocks;
}

const liveTexts = (markdown: string) => blocksAt(markdownToDoc(markdown)).map((b) => b.node.textContent);

describe("Show authors' words", () => {
  it("keeps the server's and History's words", () => {
    expect(TEXT_CHARS).toBe(BLOCK_TEXT_CHARS);
    for (const author of ["Sam <sam@example.com> (imported)", "Mo", "Corwin (imported)"]) expect(authorLabel(author)).toBe(historyAuthorLabel(author));
  });

  it("says who wrote a version as History does", () => {
    expect(cardWho(version(3, ["Mo", "Corwin"]))).toEqual({ machine: null, text: "Mo and Corwin" });
    expect(cardWho(version(4, ["Mo"], { machine: "Written by Claude", channel: "mcp" }))).toEqual({ machine: "Written by Claude", text: "for Mo" });
    expect(cardWho(version(5, ["Sam <sam@example.com> (imported)"], { machine: "From git", channel: "import" }))).toEqual({ machine: "From git", text: "written by Sam" });
    expect(cardWho(version(6, ["Mo"], { machine: "Folder sync", channel: "sync" }))).toEqual({ machine: "Folder sync", text: "by Mo" });
    expect(cardWho(version(7, ["Corwin"], { channel: "restore" }))).toEqual({ machine: null, text: "Restored by Corwin" });
  });

  it("opens a version against the one before it, and the first alone", () => {
    expect(versionHref("p1", 4)).toBe("/p/p1/history/compare?from=3&to=4");
    expect(versionHref("p1", 1)).toBe("/p/p1/history/compare?from=1&to=1");
  });
});

describe("the key", () => {
  it("counts each name's parts in the order they first appear, an AI with the person it wrote for", () => {
    const versions = [version(3, ["Mo", "Corwin"]), version(2, ["Mo"], { machine: "Written by Claude", channel: "mcp" }), version(1, ["Mo"])];
    const blocks = [1, 1, 3, 2, 2, null].map((v) => ({ version: v, text: "" }));
    const key = buildKey(blocks, versions);
    expect(key.map((k, i) => keyLabel(k, i === 0, 1))).toEqual(["Mo (3 parts)", "Corwin (1)", "Claude for Mo (2)", "Before version 1 (1)"]);
    expect([...key.find((k) => k.id === "Mo")!.versions]).toEqual([1, 3]);
    expect(key.at(-1)!.id).toBe(BEFORE);
  });

  it("says one part", () => {
    const key = buildKey([{ version: 1, text: "Hi" }], [version(1, ["Mo"])]);
    expect(keyLabel(key[0]!, true, 1)).toBe("Mo (1 part)");
  });
});

describe("faces and colours", () => {
  const versions = [version(3, ["Mo", "Corwin"]), version(2, ["Mo"], { machine: "Written by Claude", channel: "mcp" }), version(1, ["Mo"], { faces: [{ id: "usr_Mo", image: "https://admin.example/p/mo.png" }] })];
  const blocks = [1, 1, 3, 2, null].map((v) => ({ version: v, text: "" }));
  const key = buildKey(blocks, versions);
  const hues = huesOf(key);

  it("gives each name in the key its person's face, an AI's write the person it wrote for", () => {
    expect(key.map((k) => [k.id, k.face?.id ?? null, k.ai])).toEqual([
      ["Mo", "usr_Mo", null],
      ["Corwin", "usr_Corwin", null],
      ["Claude for Mo", "usr_Mo", "Claude"],
      [BEFORE, null, null],
    ]);
    expect(key[0]!.face).toEqual({ id: "usr_Mo", image: "https://admin.example/p/mo.png", name: "Mo" });
  });

  it("gives every person one colour, no two people the same, and an AI's write its person's", () => {
    expect(hues.size).toBe(2);
    expect(hues.get("usr_Mo")).not.toBe(hues.get("usr_Corwin"));
    const byId = new Map(versions.map((v) => [v.number, v]));
    expect(paintOf(byId.get(1), hues)).toEqual({ hues: [hues.get("usr_Mo")], ai: false });
    expect(paintOf(byId.get(2), hues)).toEqual({ hues: [hues.get("usr_Mo")], ai: true });
    expect(paintOf(byId.get(3), hues)).toEqual({ hues: [hues.get("usr_Mo"), hues.get("usr_Corwin")], ai: false });
    expect(paintOf(undefined, hues)).toEqual({ hues: [], ai: false });
  });

  it("paints one person's colour, a part written together as each writer's in turn, and no one known as nothing", () => {
    expect(paintCss(["azure"])).toBe("var(--fx-person-azure-mark)");
    expect(paintCss(["azure", "rose"])).toBe("linear-gradient(to bottom, var(--fx-person-azure-mark) 0% 50%, var(--fx-person-rose-mark) 50% 100%)");
    expect(paintCss([])).toBeUndefined();
  });

  it("names a version's faces as a reader sees them", () => {
    const imported = version(5, ["Sam <sam@example.com> (imported)"], { faces: [{ id: "imported:sam <sam@example.com>", image: null }] });
    expect(facesOf(imported)).toEqual([{ id: "imported:sam <sam@example.com>", image: null, name: "Sam" }]);
  });
});

describe("matching blocks to the live page", () => {
  const page = "# Plan\n\nWe ship in May.\n\n- one\n- two\n\n| a | b |\n| - | - |\n| c | d |\n\n---\n\n```\ncode\n```\n";

  it("walks blocks in blocksIn's order", () => {
    const doc = markdownToDoc(page);
    expect(blocksAt(doc).map((b) => b.node)).toEqual(blocksIn(doc));
    for (const { node, pos } of blocksAt(doc)) expect(doc.nodeAt(pos)).toBe(node);
  });

  it("marks every block of a page as it was saved", () => {
    const blocks = attributed("# Plan\n\nWe ship in May.\n", page);
    const { at, stale } = matchBlocks(blocks.map((b) => b.text), liveTexts(page));
    expect(stale).toBe(false);
    expect(at).toEqual(blocks.map((_, i) => i));
  });

  it("leaves a block typed since the version unmarked, and says the page has moved on", () => {
    const blocks = attributed(page);
    const live = liveTexts(page.replace("We ship in May.", "We ship in June."));
    const { at, stale } = matchBlocks(blocks.map((b) => b.text), live);
    expect(stale).toBe(true);
    expect(at[1]).toBeNull();
    expect(at[0]).toBe(0);
    expect(at.filter((n) => n !== null)).toHaveLength(blocks.length - 1);
  });

  it("keeps marking past a block added since", () => {
    const blocks = attributed(page);
    const live = liveTexts(page.replace("We ship in May.\n", "We ship in May.\n\nA new line.\n"));
    const { at, stale } = matchBlocks(blocks.map((b) => b.text), live);
    expect(stale).toBe(true);
    expect(at).toEqual([0, 1, null, ...blocks.slice(2).map((_, i) => i + 2)]);
  });

  it("does not call an empty paragraph a change", () => {
    const { at, stale } = matchBlocks(["Hello"], ["Hello", ""]);
    expect(stale).toBe(false);
    expect(at).toEqual([0, null]);
  });

  it("compares a long block by the part the server sends", () => {
    const long = "word ".repeat(60).trim();
    const { at, stale } = matchBlocks([long.slice(0, TEXT_CHARS)], [long]);
    expect({ at, stale }).toEqual({ at: [0], stale: false });
  });

  it("matches withheld text by place, only while the counts agree", () => {
    expect(matchBlocks(["", ""], ["a", "b"])).toEqual({ at: [0, 1], stale: false });
    expect(matchBlocks(["", ""], ["a", "b", "c"])).toEqual({ at: [null, null, null], stale: true });
  });
});
