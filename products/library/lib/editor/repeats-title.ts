/**
 * Where a page is only read, a first heading that repeats its title is hidden; the heading stays in the
 * document. Case, spacing, and a closing full stop or colon are not differences. A heading that says more
 * than the title is left alone.
 */
const said = (text: string) => text.replace(/\s+/g, " ").trim().replace(/[.:]$/, "").trim().toLowerCase();

/** Whether `heading` (a first heading's text) says one of `titles` again. */
export function saysTitleAgain(heading: string | null | undefined, titles: readonly (string | null | undefined)[]): boolean {
  const first = said(heading ?? "");
  return !!first && titles.some((t) => !!t && said(t) === first);
}

/** The text of a doc's first block when it is a heading (the codec's JSON, as `lib/outsiders/render.ts` delivers it), else null. */
export function firstHeadingOf(doc: unknown): string | null {
  const first = (doc as { content?: Array<{ type?: string; content?: Array<{ text?: string }> }> } | null)?.content?.[0];
  return first?.type === "heading" ? (first.content ?? []).map((n) => n.text ?? "").join("") : null;
}
