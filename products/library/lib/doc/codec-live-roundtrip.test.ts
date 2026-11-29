import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { mergeBlocks } from "@/lib/write/merge";
import { applyMarkdownToYDoc, schema, yDocToMarkdown, YDOC_FRAGMENT } from "./codec";

/**
 * Durability review D5: a live doc as the editor leaves it, written to markdown and back through
 * `applyMarkdownToYDoc`, as the write path does to every live doc it merges into (lib/write/write.ts),
 * resolves a clash in (clash.ts) or opens (session.ts). Whatever changes here changes under the people
 * typing: an outside write that merged "cleanly" rewrites blocks nobody touched.
 */
type J = Record<string, unknown>;
const p = (...content: J[]): J => ({ type: "paragraph", content });
const t = (text: string, marks?: J[]): J => ({ type: "text", text, ...(marks ? { marks } : {}) });
const doc = (...content: J[]): J => ({ type: "doc", content });

function live(json: J): Y.Doc {
  const ydoc = new Y.Doc();
  prosemirrorToYXmlFragment(schema.nodeFromJSON(json), ydoc.getXmlFragment(YDOC_FRAGMENT));
  return ydoc;
}
const pm = (ydoc: Y.Doc) => yXmlFragmentToProseMirrorRootNode(ydoc.getXmlFragment(YDOC_FRAGMENT), schema).toJSON();

/** What the live doc becomes after a write that changes nothing at all: its own markdown applied back. */
function rewriteInPlace(json: J): { before: unknown; after: unknown; md: string } {
  const ydoc = live(json);
  const before = pm(ydoc);
  const md = yDocToMarkdown(ydoc);
  applyMarkdownToYDoc(ydoc, md);
  return { before, after: pm(ydoc), md };
}

const cases: Array<[string, J]> = [
  ["a paragraph ending in a space (mid-typing)", doc(p(t("hello ")))],
  ["a paragraph starting with spaces", doc(p(t("   indented")))],
  ["runs of spaces", doc(p(t("a    b")))],
  ["a tab", doc(p(t("a\tb")))],
  ["a bold run ending in a space", doc(p(t("bold ", [{ type: "bold" }]), t("plain")))],
  ["a hard break at the end of a paragraph", doc(p(t("line"), { type: "hardBreak" }))],
  ["an empty heading", doc({ type: "heading", attrs: { level: 2 } }, p(t("x")))],
  ["a paragraph that reads as a list marker", doc(p(t("1. not a list")))],
  ["a paragraph that reads as a heading", doc(p(t("# not a heading")))],
  ["an empty list item", doc({ type: "bulletList", content: [{ type: "listItem", content: [p(t("a"))] }, { type: "listItem", content: [p()] }] })],
  ["a code block ending in a blank line", doc({ type: "codeBlock", content: [t("x = 1\n")] })],
];

describe("the codec's round trip of a live doc", () => {
  for (const [name, json] of cases) {
    it(`leaves ${name} as it was`, () => {
      const { before, after, md } = rewriteInPlace(json);
      expect(after, `markdown was ${JSON.stringify(md)}`).toEqual(before);
    });
  }

  it("a clean merge of an outside write to another block leaves the block being typed as it was", () => {
    // Base: three paragraphs. Live: someone is typing at the end of the last ("Last. typing "). Incoming:
    // an agent's write that changes only the first.
    const base = "First.\n\nMiddle.\n\nLast.\n";
    const ydoc = live(doc(p(t("First.")), p(t("Middle.")), p(t("Last. typing "))));
    const merged = mergeBlocks(base, yDocToMarkdown(ydoc), "First, edited.\n\nMiddle.\n\nLast.\n");
    expect(merged.clashes).toEqual([]);
    applyMarkdownToYDoc(ydoc, merged.markdown);
    const text = (pm(ydoc) as { content: Array<{ content?: Array<{ text: string }> }> }).content.map((b) => (b.content ?? []).map((c) => c.text).join(""));
    expect(text).toEqual(["First, edited.", "Middle.", "Last. typing "]);
  });
});
