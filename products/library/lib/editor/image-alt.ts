/**
 * The image's own `alt` in the page's Markdown. One line, at most `ALT_MAX` characters; nothing typed is
 * `null`, which is how an image that only decorates is written.
 */
export const ALT_MAX = 300;

export function altFrom(typed: string): string | null {
  const alt = typed.replace(/\s+/g, " ").trim().slice(0, ALT_MAX).trim();
  return alt || null;
}
