/**
 * A doc's front matter and headings, read through the codec's own markdown-it, so a heading is exactly
 * what the editor shows as one: never a `#` line in code, nor a heading inside a list, a quote or a
 * callout. Offsets count characters of the markdown as stored. A section runs to the next heading at its
 * level or above.
 */
import type { Token } from "markdown-it";
import { markdownIt } from "@/lib/editor/markdown/markdown-it";
import { anchorSlug, assignAnchors } from "./anchors";

export interface Section {
  /** Its anchor: what `read_page`'s section mode, `edit_page` and `[[Page#id]]` name it by. */
  id: string;
  level: number;
  text: string;
  path: string[];
  line: number;
  offset: number;
  bodyOffset: number;
  /** Where its own text ends: the next heading of any level, or the end of the doc. */
  ownEnd: number;
  /** Where it ends: the next heading at its level or above, or the end of the doc. */
  end: number;
}

export interface Outline {
  /** The front matter block, its fences included, when the doc opens with one: [0, end). */
  frontMatter: { end: number } | null;
  sections: Section[];
  length: number;
}

/** Where each line of `md` starts, a line break being `\r\n`, `\r` or `\n` as markdown-it reads them. */
function lineStarts(md: string): number[] {
  const starts = [0];
  for (let i = 0; i < md.length; i++) {
    const c = md[i];
    if (c === "\r" && md[i + 1] === "\n") i++;
    if (c === "\n" || c === "\r") starts.push(i + 1);
  }
  return starts;
}

/** A heading's words as plain text, as the links index reads them (lib/links/parse.ts' `blockText`). */
function plainText(children: readonly Token[]): string {
  let s = "";
  for (const c of children) {
    if (c.type === "text" || c.type === "code_inline" || c.type === "html_inline") s += c.content;
    else if (c.type === "page_link") s += (c.meta?.label as string | null) ?? (c.meta?.target as string) ?? "";
    else if (c.type === "softbreak" || c.type === "hardbreak") s += " ";
    else if (c.type === "image") s += plainText(c.children ?? []);
  }
  return s.replace(/\s+/g, " ").trim();
}

export function outlineOf(md: string): Outline {
  const starts = lineStarts(md);
  const at = (line: number) => (line < starts.length ? starts[line]! : md.length);
  const tokens = markdownIt.parse(md, {});
  let frontMatter: Outline["frontMatter"] = null;
  const found: Array<{ level: number; text: string; line: number; offset: number; bodyOffset: number }> = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.level !== 0 || !t.map) continue;
    if (t.type === "frontmatter") frontMatter = { end: at(t.map[1]) };
    else if (t.type === "heading_open") {
      const inline = tokens[i + 1];
      found.push({ level: Number(t.tag.slice(1)), text: plainText(inline?.children ?? []), line: t.map[0] + 1, offset: at(t.map[0]), bodyOffset: at(t.map[1]) });
    }
  }
  const ids = assignAnchors(found.map((h) => h.text));
  const stack: Array<{ level: number; text: string }> = [];
  const sections = found.map((h, i): Section => {
    while (stack.length && stack[stack.length - 1]!.level >= h.level) stack.pop();
    const path = [...stack.map((s) => s.text), h.text];
    stack.push(h);
    const next = found.findIndex((o, j) => j > i && o.level <= h.level);
    return { id: ids[i]!, level: h.level, text: h.text, path, line: h.line, offset: h.offset, bodyOffset: h.bodyOffset, ownEnd: found[i + 1]?.offset ?? md.length, end: next < 0 ? md.length : found[next]!.offset };
  });
  return { frontMatter, sections, length: md.length };
}

export type SectionFound = { ok: true; section: Section } | { ok: false; reason: "no-section" | "several-sections"; candidates: Section[] };

/** Whether `wanted` (an anchor, or a heading's words as a link writes them) names this heading. */
const names = (s: Section, wanted: string) => s.id === wanted || anchorSlug(s.text) === anchorSlug(wanted);

/**
 * `ref` is an anchor id, the heading's words, or a path of headings joined by `>`, where a heading above
 * may be left out. Words are compared as anchors are made, so case and punctuation do not count.
 */
export function findSection(outline: Outline, ref: string): SectionFound {
  const wanted = ref.trim().replace(/^#/, "").trim();
  const all = outline.sections;
  const byId = all.find((s) => s.id === wanted);
  if (byId) return { ok: true, section: byId };
  const parts = wanted.split(/\s*>\s*/).filter(Boolean);
  const tries = parts.length > 1 ? [parts, [wanted]] : [[wanted]];
  for (const path of tries) {
    const last = path[path.length - 1]!;
    const above = path.slice(0, -1);
    const hits = all.filter((s) => {
      if (!names(s, last)) return false;
      // The headings named above it, in order, among its own (any it skips may be left out).
      let i = 0;
      for (const heading of s.path.slice(0, -1)) if (i < above.length && anchorSlug(heading) === anchorSlug(above[i]!)) i++;
      return i === above.length;
    });
    if (hits.length === 1) return { ok: true, section: hits[0]! };
    if (hits.length > 1) return { ok: false, reason: "several-sections", candidates: hits };
  }
  return { ok: false, reason: "no-section", candidates: [] };
}

export function sectionSummary(s: Section) {
  return { id: s.id, level: s.level, heading: s.text, path: s.path, line: s.line, offset: s.offset, chars: s.end - s.offset };
}
