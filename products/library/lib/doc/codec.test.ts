import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { applyMarkdownToYDoc, docToMarkdown, markdownToDoc, markdownToYDoc, schema, YDOC_FRAGMENT, yDocToMarkdown } from "./codec";

// The interface every implementation of the codec keeps. The placeholder's own limits (no tables,
// task lists or callouts) are not tested here: the editor workstream's round-trip tests own the
// block set.
const MD = "# Proposal\n\nFirst paragraph, with *emphasis* and **strong** and a [link](https://example.com).\n\n* one\n\n* two\n\n> A quote.";

describe("the markdown codec", () => {
  it("round-trips markdown through a ProseMirror doc of its schema", () => {
    const doc = markdownToDoc(MD);
    expect(doc.type.schema).toBe(schema);
    expect(docToMarkdown(doc)).toBe(MD);
  });

  it("round-trips markdown through a Y.Doc, and through a second replica of it", () => {
    const ydoc = markdownToYDoc(MD);
    expect(yDocToMarkdown(ydoc)).toBe(MD);
    const replica = new Y.Doc();
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(ydoc));
    expect(yDocToMarkdown(replica)).toBe(MD);
  });

  it("writes into a Y.Doc it is given, on the `default` fragment", () => {
    const ydoc = new Y.Doc();
    expect(markdownToYDoc("Hello.", ydoc)).toBe(ydoc);
    expect(ydoc.getXmlFragment(YDOC_FRAGMENT).length).toBe(1);
  });

  it("applyMarkdownToYDoc changes only what changed: untouched blocks keep their Yjs identity", () => {
    const ydoc = markdownToYDoc("# Title\n\nKeep me.\n\nChange me.");
    const fragment = ydoc.getXmlFragment(YDOC_FRAGMENT);
    const [heading, kept] = fragment.toArray();

    const next = "# Title\n\nKeep me.\n\nChanged.\n\nAdded.";
    applyMarkdownToYDoc(ydoc, next);

    const after = fragment.toArray();
    expect(after[0]).toBe(heading);
    expect(after[1]).toBe(kept);
    expect(yDocToMarkdown(ydoc)).toBe(next);
  });

  it("applyMarkdownToYDoc with the text the doc already holds makes no update at all", () => {
    const ydoc = markdownToYDoc(MD);
    let updates = 0;
    ydoc.on("update", () => updates++);
    applyMarkdownToYDoc(ydoc, MD);
    expect(updates).toBe(0);
  });

  it("applyMarkdownToYDoc reaches every replica as one update", () => {
    const a = markdownToYDoc("Before.");
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const sent: Uint8Array[] = [];
    a.on("update", (u: Uint8Array) => sent.push(u));
    applyMarkdownToYDoc(a, "After.\n\nAnd more.");
    expect(sent).toHaveLength(1);
    Y.applyUpdate(b, sent[0]!);
    expect(yDocToMarkdown(b)).toBe("After.\n\nAnd more.");
  });

  it("applyMarkdownToYDoc keeps the live doc's empty paragraphs, and every unchanged block's identity around them", () => {
    const ydoc = markdownToYDoc("# H\n\nPrice: 11.\n\nScope.\n\nTerms: 15.\n");
    const fragment = ydoc.getXmlFragment(YDOC_FRAGMENT);
    const empty = () => new Y.XmlElement("paragraph");
    fragment.insert(2, [empty()]);
    fragment.insert(1, [empty(), empty()]);
    fragment.insert(0, [empty()]);
    const before = fragment.toArray();
    const price = before.find((el) => el instanceof Y.XmlElement && el.toString().includes("Price: 11."));

    applyMarkdownToYDoc(ydoc, "# H\n\nPrice: 11.\n\nScope.\n\nTerms: 45.\n");

    const after = fragment.toArray();
    expect(after).toHaveLength(before.length);
    after.forEach((el, i) => { if (!el.toString().includes("Terms")) expect(el).toBe(before[i]); });
    expect(after).toContain(price);
    expect(yDocToMarkdown(ydoc)).toBe("# H\n\nPrice: 11.\n\nScope.\n\nTerms: 45.\n");
  });

  it("applyMarkdownToYDoc keeps empty paragraphs after a block that changed, and after one that went", () => {
    const ydoc = markdownToYDoc("One.\n\nTwo.\n\nThree.\n");
    const fragment = ydoc.getXmlFragment(YDOC_FRAGMENT);
    fragment.insert(2, [new Y.XmlElement("paragraph")]);
    applyMarkdownToYDoc(ydoc, "One.\n\nTwo, changed.\n\nThree.\n");
    expect(fragment.toArray().map((el) => el.toString().replace(/<[^>]+>/g, ""))).toEqual(["One.", "Two, changed.", "", "Three."]);
    applyMarkdownToYDoc(ydoc, "One.\n\nThree.\n");
    expect(fragment.toArray().map((el) => el.toString().replace(/<[^>]+>/g, ""))).toEqual(["One.", "", "Three."]);
  });

  it("takes the doc's ending from the last block written, not from an empty paragraph after it", () => {
    const doc = markdownToDoc("No final newline.");
    const typed = doc.type.create(null, [...doc.children, schema.nodes.paragraph!.create(), schema.nodes.paragraph!.create()]);
    expect(docToMarkdown(typed)).toBe("No final newline.");
    expect(docToMarkdown(markdownToDoc("---\ntitle: x\n---"))).toBe("---\ntitle: x\n---");
  });

  it("applyMarkdownToYDoc fills a brand-new Y.Doc", () => {
    const ydoc = new Y.Doc();
    applyMarkdownToYDoc(ydoc, "# First\n\nContent.\n");
    expect(yDocToMarkdown(ydoc)).toBe("# First\n\nContent.\n");
  });

  it("reads a fresh Y.Doc, with nothing in its fragment, as the empty doc", () => {
    expect(yDocToMarkdown(new Y.Doc())).toBe("");
  });

  it("applyMarkdownToYDoc fills a Y.Doc holding only empty paragraphs, and keeps them", () => {
    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment(YDOC_FRAGMENT);
    fragment.insert(0, [new Y.XmlElement("paragraph"), new Y.XmlElement("paragraph")]);
    const [first, second] = fragment.toArray();
    applyMarkdownToYDoc(ydoc, "Content.\n");
    expect(yDocToMarkdown(ydoc)).toBe("Content.\n");
    expect(fragment.toArray()).toContain(first);
    expect(fragment.toArray()).toContain(second);
  });

  it("applyMarkdownToYDoc replaces live content that is not a valid doc", () => {
    const ydoc = new Y.Doc();
    ydoc.getXmlFragment(YDOC_FRAGMENT).insert(0, [new Y.XmlElement("frontmatter"), new Y.XmlElement("frontmatter")]);
    applyMarkdownToYDoc(ydoc, "Content.\n");
    expect(yDocToMarkdown(ydoc)).toBe("Content.\n");
  });
});
