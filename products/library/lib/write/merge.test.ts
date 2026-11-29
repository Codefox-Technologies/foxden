import { describe, expect, it } from "vitest";
import { blocksOf, mergeBlocks, normalise, type MergeClash } from "./merge";

const doc = (...blocks: string[]) => blocks.join("\n\n");
/** A passage's text however the codec ends it: a block taken from mid-doc may carry the newline after it. */
const passages = (clashes: MergeClash[]) => clashes.map((c) => ({ ...c, base: c.base.trimEnd(), live: c.live.trimEnd(), incoming: c.incoming.trimEnd() }));

describe("the block merge", () => {
  const base = doc("# Proposal", "Intro.", "Price: 10.", "Terms.", "Signed.");

  it("takes the write whole when nobody has typed", () => {
    const incoming = doc("# Proposal", "Intro.", "Price: 12.", "Terms.", "Signed.");
    expect(mergeBlocks(base, base, incoming)).toMatchObject({ markdown: normalise(incoming), clashes: [] });
  });

  it("keeps the live edits when the write changes nothing", () => {
    const live = doc("# Proposal", "Intro, rewritten.", "Price: 10.", "Terms.", "Signed.");
    expect(mergeBlocks(base, live, base)).toMatchObject({ markdown: normalise(live), clashes: [] });
  });

  it("merges changes to blocks apart from each other", () => {
    const live = doc("# Proposal", "Intro, rewritten.", "Price: 10.", "Terms.", "Signed.");
    const incoming = doc("# Proposal", "Intro.", "Price: 10.", "Terms.", "Signed by both.");
    const merged = mergeBlocks(base, live, incoming);
    expect(merged.clashes).toEqual([]);
    expect(merged.markdown).toBe(normalise(doc("# Proposal", "Intro, rewritten.", "Price: 10.", "Terms.", "Signed by both.")));
  });

  it("merges an insertion on one side with an edit elsewhere on the other", () => {
    const live = doc("# Proposal", "Intro.", "Price: 10.", "Terms.", "Signed.", "Appendix.");
    const incoming = doc("# Proposal", "Intro.", "Price: 12.", "Terms.", "Signed.");
    expect(mergeBlocks(base, live, incoming).markdown).toBe(normalise(doc("# Proposal", "Intro.", "Price: 12.", "Terms.", "Signed.", "Appendix.")));
  });

  it("merges the same change made on both sides once", () => {
    const both = doc("# Proposal", "Intro.", "Price: 12.", "Terms.", "Signed.");
    expect(mergeBlocks(base, both, both)).toMatchObject({ markdown: normalise(both), clashes: [] });
  });

  it("clashes on one block changed both ways, keeping the live side in the doc", () => {
    const live = doc("# Proposal", "Intro.", "Price: 11.", "Terms.", "Signed.");
    const incoming = doc("# Proposal", "Intro.", "Price: 12.", "Terms.", "Signed.");
    const merged = mergeBlocks(base, live, incoming);
    expect(merged.markdown).toBe(normalise(live));
    expect(passages(merged.clashes)).toEqual([{ from: 2, to: 3, base: "Price: 10.", live: "Price: 11.", incoming: "Price: 12." }]);
  });

  it("clashes on changes to neighbouring blocks, as diff3 does", () => {
    const live = doc("# Proposal", "Intro.", "Price: 11.", "Terms.", "Signed.");
    const incoming = doc("# Proposal", "Intro.", "Price: 10.", "Terms, revised.", "Signed.");
    const merged = mergeBlocks(base, live, incoming);
    expect(passages(merged.clashes)).toEqual([{ from: 2, to: 4, base: doc("Price: 10.", "Terms."), live: doc("Price: 11.", "Terms."), incoming: doc("Price: 10.", "Terms, revised.") }]);
  });

  it("records each clash apart, with clean changes merged between them", () => {
    const live = doc("# Proposal", "Intro, live.", "Price: 10.", "Terms.", "Signed, live.");
    const incoming = doc("# Proposal", "Intro, AI.", "Price: 10.", "Terms.", "Signed, AI.");
    const merged = mergeBlocks(base, live, incoming);
    expect(passages(merged.clashes).map((c) => [c.from, c.to, c.live, c.incoming])).toEqual([
      [1, 2, "Intro, live.", "Intro, AI."],
      [4, 5, "Signed, live.", "Signed, AI."],
    ]);
  });

  it("clashes on a block deleted on one side and changed on the other, with an empty live side", () => {
    const live = doc("# Proposal", "Intro.", "Terms.", "Signed.");
    const incoming = doc("# Proposal", "Intro.", "Price: 12.", "Terms.", "Signed.");
    const merged = mergeBlocks(base, live, incoming);
    expect(merged.markdown).toBe(normalise(live));
    expect(passages(merged.clashes)).toEqual([{ from: 2, to: 2, base: "Price: 10.", live: "", incoming: "Price: 12." }]);
  });

  it("clashes on two things written into an empty page", () => {
    const merged = mergeBlocks("", "Typed.", "Written.");
    expect(passages(merged.clashes)).toEqual([{ from: 0, to: 1, base: "", live: "Typed.", incoming: "Written." }]);
  });

  it("clashes on the whole doc, quickly, when the three are too different to diff in bounded time", () => {
    const paragraphs = (tag: string) => doc(...Array.from({ length: 2000 }, (_, i) => `${tag} ${i}.`));
    const [b, l, w] = [paragraphs("Base"), paragraphs("Live"), paragraphs("Written")];
    const started = performance.now();
    const merged = mergeBlocks(b, l, w);
    expect(performance.now() - started).toBeLessThan(5000);
    expect(merged.markdown).toBe(normalise(l));
    expect(merged.clashes).toHaveLength(1);
    expect(merged.clashes[0]).toMatchObject({ from: 0, to: 2000, base: normalise(b), live: normalise(l), incoming: normalise(w) });
  });

  it("reads an empty doc as no blocks", () => {
    expect(blocksOf("")).toEqual([]);
  });

  it("takes a block respelled on one side as that side's change", () => {
    expect(mergeBlocks("- a\n- b", "- a\n- b", "* a\n* b")).toMatchObject({ clashes: [], markdown: normalise("* a\n* b") });
  });

  it("does not count the blank lines before a block, or the doc's tail, as part of it", () => {
    // The live doc reads back with a trailing newline (as one ending in an empty paragraph does) and
    // more blank lines before a block; neither is a change to clash with.
    const plain = doc("# Notes", "One.", "Two.");
    const live = doc("# Notes", "One.", "", "Two.") + "\n";
    const merged = mergeBlocks(plain, live, doc("# Notes", "One, revised.", "Two.", "Three."));
    expect(merged.clashes).toEqual([]);
    expect(blocksOf(merged.markdown).map((b) => b.textContent)).toEqual(["Notes", "One, revised.", "Two.", "Three."]);
  });
});
