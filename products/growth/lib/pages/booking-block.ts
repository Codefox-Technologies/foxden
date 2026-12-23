import { escapeHtml } from "@codefox/shared/email/html.ts";
import type { BookingBlock } from "./document";

/**
 * The address carries nothing but the page and the block, so the same HTML serves every visitor. In the editor's
 * canvas and previews it is drawn without its link: a try from there would be counted as the page's. Client-safe.
 */

const ALIGN = { left: "", center: " gp-center", right: " gp-right" } as const;

/** Where the button goes, or null while nobody is chosen or the page has no id yet. */
export function bookingHref(b: Pick<BookingBlock, "id" | "userId">, page: { baseUrl: string; pageId: string }): string | null {
  if (!b.userId || !page.pageId) return null;
  return `${new URL(page.baseUrl).origin}/book/${page.pageId}.${b.id}`;
}

export function bookingHtml(b: BookingBlock, page: { baseUrl: string; pageId: string }, opts: { draft?: boolean; preview?: boolean } = {}): string {
  if (!b.label) return "";
  const href = opts.draft || opts.preview ? null : bookingHref(b, page);
  const words = escapeHtml(b.label);
  // Unfinished (nobody chosen) it is left out of a visitor's page, and drawn without a link where a person is working.
  if (!href && !(opts.draft || opts.preview)) return "";
  const inner = href ? `<a class="gp-button" href="${escapeHtml(href)}" rel="nofollow">${words}</a>` : `<span class="gp-button">${words}</span>`;
  return `<div class="gp-actions${ALIGN[b.align] ?? ""}">${inner}</div>`;
}
