import { describe, expect, it } from "vitest";
import { applyAccepted, changesBetween, conflictsOf } from "./changes";

/** A suggestion's changes (docs/proposals.md): what a reviewer decides one by one. */

const doc = (...blocks: string[]) => `${blocks.join("\n\n")}\n`;
const BASE = doc("# Plan", "Price: 10 per seat.", "Scope: two sites.", "Support: email only.");

describe("a suggestion's changes", () => {
  it("makes edits inside neighbouring paragraphs two changes, each decided on its own", () => {
    const diffed = changesBetween(BASE, doc("# Plan", "Price: 12 per seat.", "Scope: three sites.", "Support: email only."));
    expect(diffed.changes.map((c) => [c.number, c.baseFrom, c.baseTo, c.proposedMarkdown.trim()])).toEqual([
      [1, 1, 2, "Price: 12 per seat."],
      [2, 2, 3, "Scope: three sites."],
    ]);
    expect(applyAccepted(diffed, BASE, [{ number: 2 }])).toEqual({ ok: true, markdown: doc("# Plan", "Price: 10 per seat.", "Scope: three sites.", "Support: email only.") });
    expect(applyAccepted(diffed, BASE, [{ number: 1 }, { number: 2 }])).toEqual({ ok: true, markdown: doc("# Plan", "Price: 12 per seat.", "Scope: three sites.", "Support: email only.") });
  });

  describe("after one change of the suggestion is accepted", () => {
    const PROPOSED = doc("# Plan", "Price: 12 per seat.", "Scope: three sites.", "Support: email only.");
    const afterOne = doc("# Plan", "Price: 12 per seat.", "Scope: two sites.", "Support: email only.");

    it("leaves its other change acceptable, not in conflict", () => {
      const diffed = changesBetween(BASE, PROPOSED);
      expect([...conflictsOf(diffed, afterOne, [2], [1]).keys()]).toEqual([]);
      expect(applyAccepted(diffed, afterOne, [{ number: 2 }], [1])).toEqual({ ok: true, markdown: PROPOSED });
      // Without knowing change 1 was this suggestion's own, the page's edit beside change 2 reads as a conflict.
      expect([...conflictsOf(diffed, afterOne, [2]).keys()]).toEqual([2]);
    });

    it("still conflicts when someone else changed that change's own paragraph", () => {
      const diffed = changesBetween(BASE, PROPOSED);
      const edited = doc("# Plan", "Price: 12 per seat.", "Scope: four sites.", "Support: email only.");
      expect([...conflictsOf(diffed, edited, [2], [1]).keys()]).toEqual([2]);
      expect(applyAccepted(diffed, edited, [{ number: 2 }], [1]).ok).toBe(false);
    });

    it("still conflicts when someone else edited the paragraph beside it", () => {
      const diffed = changesBetween(BASE, PROPOSED);
      const edited = doc("# Plan", "Price: 12 per seat.", "Scope: two sites.", "Support: phone and email.");
      expect([...conflictsOf(diffed, edited, [2], [1]).keys()]).toEqual([2]);
    });

    it("counts a foreign edit to change 1's own paragraph as foreign", () => {
      const diffed = changesBetween(BASE, PROPOSED);
      const edited = doc("# Plan", "Price: 15 per seat.", "Scope: two sites.", "Support: email only.");
      expect([...conflictsOf(diffed, edited, [2], [1]).keys()]).toEqual([2]);
    });
  });

  it("keeps a run that adds or removes blocks as one change", () => {
    const diffed = changesBetween(BASE, doc("# Plan", "Price: 12 per seat.", "Scope: three sites.", "A new line.", "Support: email only."));
    expect(diffed.changes).toHaveLength(1);
    expect(diffed.changes[0]).toMatchObject({ baseFrom: 1, baseTo: 3 });
  });
});

// The Inbox read "Changes “onebullet” to “one SECOND-SUGGbullet”": a list's items ran together in the preview.
describe("a change's preview", () => {
  it("keeps a list's items apart", () => {
    const [change] = changesBetween(doc("- one", "- bullet").replace("\n\n", "\n"), doc("- one", "- SECOND-SUGG", "- bullet").replace(/\n\n/g, "\n")).changes;
    const added = change!.preview.filter((o) => o.op === "added").map((o) => o.text).join("");
    const text = change!.preview.map((o) => o.text).join("");
    expect(added.trim()).toBe("SECOND-SUGG");
    expect(text).not.toMatch(/onebullet|SECOND-SUGGbullet/);
  });
});

