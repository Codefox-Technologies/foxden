/**
 * Whether a page's text opens by saying its own title again. A page drawn under its title (the member's page, a
 * room's item, the preview panel) would then show the title twice, so where the page is only read its first heading
 * is hidden; the heading stays in the document, and whoever edits the page sees and edits it as written.
 *
 * The comparison is of words, not of marks: case, the spaces around and inside, and a closing full stop or colon
 * are not differences. A heading that says more than the title, or anything else first, is left alone.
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
