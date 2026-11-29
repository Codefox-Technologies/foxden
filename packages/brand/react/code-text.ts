/** One run of a sentence: prose, or a command, key or id drawn in the mono register. */
export interface CodeSpan {
  code: boolean;
  text: string;
}

/**
 * A sentence with its `code spans` marked by backticks, as the suite writes a setup fix
 * ("run `foxden email set`") in `packages/shared/src/contracts/config-state.ts`, split into runs.
 * An unpaired backtick stays text, so a stray one never swallows the rest of the sentence, and an
 * empty pair (two backticks with nothing between) is dropped rather than drawn as an empty chip.
 */
export function codeSpans(text: string): CodeSpan[] {
  const parts = text.split('`');
  if (parts.length % 2 === 0) {
    const last = parts.pop() ?? '';
    parts[parts.length - 1] += `\`${last}`;
  }
  const spans: CodeSpan[] = [];
  parts.forEach((part, i) => {
    const code = i % 2 === 1;
    if (!part) return;
    const previous = spans[spans.length - 1];
    if (previous && !previous.code && !code) previous.text += part;
    else spans.push({ code, text: part });
  });
  return spans;
}
