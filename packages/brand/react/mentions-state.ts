/** Culpeo's caret boundary with Vulpes' punctuation guard. Mentions remain plain text. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  if (caret < 0 || caret > text.length) return null;
  const match = /(?:^|\s)@([^\s@[\]()]{0,40})$/.exec(text.slice(0, caret));
  return match ? { start: caret - match[1]!.length - 1, query: match[1]! } : null;
}
export function insertMention(text: string, caret: number, name: string): { text: string; caret: number } | null {
  const at = mentionAt(text, caret);
  if (!at) return null;
  const suffix = text.slice(caret);
  const token = `@${name}${suffix.startsWith(' ') ? '' : ' '}`;
  return { text: text.slice(0, at.start) + token + suffix, caret: at.start + token.length + (suffix.startsWith(' ') ? 1 : 0) };
}
