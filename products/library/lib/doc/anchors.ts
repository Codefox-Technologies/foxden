/**
 * The id a doc's heading goes by, derived from its words and never stored, so it survives every edit
 * elsewhere in the page. A repeated heading takes `-2`, `-3` in the doc's order. Renaming a heading
 * changes its id. No imports: the browser (components/pages/ReadingAside.tsx) spells ids the same way.
 */

/** `"Risks & costs (2026)"` is `risks-costs-2026`. */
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
