/** About where a search result cuts a title and a description, in characters. */
export const SEARCH_CUT = { title: 60, description: 160 } as const;

/**
 * Words cut where a search result would cut them: whole as they are when they fit, else at the last space before
 * `max` (or at `max` when one word runs past it), with an ellipsis. Runs of white space read as one space.
 */
export function cutWords(text: string, max: number): string {
  const words = text.replace(/\s+/g, ' ').trim();
  if (words.length <= max) return words;
  const head = words.slice(0, max);
  const space = head.lastIndexOf(' ');
  const cut = space >= max * 0.6 ? head.slice(0, space) : head;
  return `${cut.replace(/[\s.,;:!?-]+$/, '')}…`;
}

/**
 * An address as a search result shows it: its host, then each part of its path, without the scheme, the query or
 * the fragment. An address that cannot be read is shown as it was given.
 */
export function searchTrail(url: string): { host: string; path: string[] } {
  try {
    const at = new URL(url);
    const path = at.pathname.split('/').filter(Boolean).map((part) => {
      try { return decodeURIComponent(part); } catch { return part; }
    });
    return { host: at.host, path };
  } catch {
    return { host: url.trim(), path: [] };
  }
}
