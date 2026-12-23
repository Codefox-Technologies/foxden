/**
 * `words` as they stand in `text`, whitespace runs read as one space; null when they are not there whole or are
 * shorter than `min` non-space characters. It proves a model's quote is in its passage: the answer is cut from the
 * passage, never from the model's reply.
 */
export function locate(text: string, words: string, min: number): string | null {
  const wanted = words.trim().replace(/\s+/g, " ");
  if (wanted.replace(/\s/g, "").length < min) return null;
  // The text with each whitespace run as one space, and where each of its characters came from.
  let flat = "";
  const from: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i]!)) {
      if (flat.endsWith(" ")) continue;
      flat += " ";
    } else flat += text[i]!;
    from.push(i);
  }
  const at = flat.indexOf(wanted);
  if (at === -1) return null;
  return text.slice(from[at]!, from[at + wanted.length - 1]! + 1);
}
