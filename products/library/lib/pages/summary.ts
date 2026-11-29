import { frontmatterRows } from "@/lib/editor/extensions";

/**
 * A page's one line for a space's index (build phase release 5, item 2), with no AI: its `description` (or `summary`)
 * property where it has one, else the first sentence of its text. Headings, the frontmatter, code, tables, images and
 * HTML are passed over; a link reads as the words it shows. Pure, so the index and its tests read it the same way.
 */

/** The longest line kept: past it, the words are cut at a space and end in an ellipsis. */
export const MAX_SUMMARY = 200;

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/;

/** Markdown inline marks as the words a reader sees. */
function plain(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\[([^[\]|]+)\|([^[\]]+)\]\]/g, "$2")
    .replace(/\[\[([^[\]]+)\]\]/g, (_, t: string) => t.replace(/^[a-z0-9-]+:/, "").replace(/#.*$/, ""))
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function clip(text: string): string {
  if (text.length <= MAX_SUMMARY) return text;
  const cut = text.slice(0, MAX_SUMMARY - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > MAX_SUMMARY / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

/** The first sentence of a run of text: up to its first full stop, question or exclamation mark that ends a word. */
export function firstSentence(text: string): string | null {
  const words = plain(text);
  if (!words) return null;
  const end = /[.!?](?=\s|$)/.exec(words);
  return clip(end ? words.slice(0, end.index + 1) : words);
}

/** A doc's line: its description property, else the first sentence of its first paragraph; null for a page with no words. */
export function docSummary(markdown: string): string | null {
  const head = FRONTMATTER.exec(markdown);
  if (head) {
    const said = frontmatterRows(head[0]).find((r) => /^(description|summary)$/i.test(r.key) && r.value.trim());
    if (said) return clip(plain(said.value));
  }
  const body = head ? markdown.slice(head[0].length) : markdown;
  let fenced = false;
  for (const block of body.split(/\r?\n\s*\r?\n/)) {
    const lines = block.split(/\r?\n/);
    // A fence opened in an earlier block runs until one closes it.
    if (fenced) {
      if (lines.some((l) => /^\s*(```|~~~)/.test(l))) fenced = false;
      continue;
    }
    const first = lines[0]!.trim();
    if (/^(```|~~~)/.test(first)) {
      fenced = lines.filter((l) => /^\s*(```|~~~)/.test(l)).length % 2 === 1;
      continue;
    }
    if (!first || /^(#{1,6}\s|\||<|---|\*\*\*|!\[|>\s*\[!)/.test(first)) {
      // A heading sits on its own line; the paragraph under it may share the block.
      if (/^#{1,6}\s/.test(first) && lines.length > 1) {
        const rest = firstSentence(lines.slice(1).join(" ").replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, ""));
        if (rest) return rest;
      }
      continue;
    }
    const sentence = firstSentence(lines.map((l) => l.replace(/^\s*(?:[-*+]|\d+[.)]|>)\s+/, "")).join(" "));
    if (sentence) return sentence;
  }
  return null;
}
