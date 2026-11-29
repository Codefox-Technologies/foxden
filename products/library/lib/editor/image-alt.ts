/**
 * An image's alt text, as its editor types it: what the image shows, for someone who cannot see it. It is the image's
 * own `alt` in the page's Markdown (`![what it shows](address)`), so an export carries it, a room's page reads it out,
 * and a screen reader says it wherever the page is drawn. One line, at most `ALT_MAX` characters; nothing typed is no
 * alt text (`null`), which is how an image that only decorates is written.
 */
export const ALT_MAX = 300;

export function altFrom(typed: string): string | null {
  const alt = typed.replace(/\s+/g, " ").trim().slice(0, ALT_MAX).trim();
  return alt || null;
}
