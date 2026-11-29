import { fuzzyMatch } from "./fuzzy";

/**
 * Bolds the letters the fuzzy matcher walked. Nothing is marked unless the
 * text itself matches, so a row that matched on another field gets no stray bold.
 */
export function Highlight({ text, query }: {
  /** Text to display and test against the fuzzy query. */
  text: string;
  /** Fuzzy search query; blank or unmatched queries leave the text unmarked. */
  query: string
}) {
  const marks = new Set(query.trim() ? fuzzyMatch(query, text)?.marks : undefined);
  if (!marks.size) return <>{text}</>;
  const parts: { text: string; mark: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const mark = marks.has(i);
    const last = parts.at(-1);
    if (last && last.mark === mark) last.text += text[i];
    else parts.push({ text: text[i]!, mark });
  }
  return <>{parts.map((part, i) => (part.mark ? <mark key={i}>{part.text}</mark> : part.text))}</>;
}
