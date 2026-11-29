/**
 * Section anchors (design §12, release 3): the id a doc's heading goes by, so an agent can cite, link and edit one
 * section of a page (`read_page`'s outline, its `section` mode, `edit_page`, `[[Page#anchor]]`).
 *
 * Derived from the heading's words, never stored: lower case, every run of anything but letters and digits one
 * hyphen, as GitHub and most markdown tools spell them. So an id survives every edit elsewhere in the page and reads
 * as what it names. A heading whose id an earlier heading already has takes `-2`, `-3` and so on, in the doc's order.
 * Renaming a heading changes its id: the old one then finds nothing, and the answer gives the page's outline, so
 * whoever followed it finds the section again in one call. A link written with the heading's own words
 * (`[[Page#Risks and costs]]`) and one with its id (`[[Page#risks-and-costs]]`) name the same section.
 *
 * No imports: the reading view (components/pages/ReadingAside.tsx) spells ids the same way in the browser.
 */

/** A heading's words as an anchor: `"Risks & costs (2026)"` is `risks-costs-2026`. */
export function anchorSlug(text: string): string {
  const slug = text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "section";
}

/** Each heading's anchor, in the doc's order: its slug, or the slug and `-2`, `-3` when an earlier heading has it. */
export function assignAnchors(texts: readonly string[]): string[] {
  const used = new Set<string>();
  return texts.map((text) => {
    const base = anchorSlug(text);
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return id;
  });
}
