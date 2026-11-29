/**
 * A page's subtitle, from its markdown's frontmatter (`subtitle:` in the `---` block the editor's
 * Properties hold), for the head of its screen. A plain scalar, quoted or not; anything else is none.
 */
export function subtitleOf(markdown: string | null | undefined): string | null {
  const block = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown ?? "")?.[1];
  if (!block) return null;
  const line = /^subtitle:[ \t]*(.*)$/m.exec(block)?.[1]?.trim();
  if (!line) return null;
  const quoted = /^(["'])(.*)\1$/.exec(line);
  const value = (quoted ? quoted[2]! : line).trim();
  return value && !/^[|>[{]/.test(value) ? value : null;
}
