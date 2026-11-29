/**
 * One doc's text folded into another's (`merge_pages`, design §7.3, release 3): what the page merged away says,
 * placed in the page it goes into. Read through the codec's own markdown-it (lib/editor/markdown/markdown-it.ts), so
 * a heading or a front matter block is exactly what the editor shows as one: never a `#` line in code, and never a
 * heading inside a list, a quote or a callout.
 *
 * - **Its front matter** does not travel as text: each top-level property the other page lacks joins that page's
 *   front matter (made when it has none), and one both have keeps the other page's value and is named in
 *   `frontMatterLeftOut`. Read line by line and never evaluated, as the links index reads it.
 * - **A first heading that only repeats its title** (`# Pricing FAQ` on "Pricing FAQ") is left out: the title itself
 *   lives on as the other page's alias.
 * - **Without a heading** the rest is appended at the end. **With one**, it goes at the end of that heading's
 *   section when the page has a heading of those words (the first, ignoring case), or under a new `## heading` at
 *   the end; either way its own headings move down so the shallowest sits one level below it (never past 6).
 *
 * Pure: lib/write/merge-pages.ts writes what it answers through the write path.
 */
import type { Token } from "markdown-it";
import { markdownIt } from "@/lib/editor/markdown/markdown-it";

export interface Folded {
  markdown: string;
  /** Front matter properties both pages had: the other page's value was kept. */
  frontMatterLeftOut: string[];
  /** The heading the text now sits under, as written in the result (what `[[Page#Heading]]` names), or null. */
  anchor: string | null;
}

interface Heading {
  level: number;
  text: string;
  /** Its first line, and the line after it (a setext heading's underline included). */
  from: number;
  to: number;
  setext: boolean;
}

interface Read {
  lines: string[];
  /** The front matter block's lines, fences included, or null. */
  frontMatter: { to: number } | null;
  /** Top-level headings only, in order. */
  headings: Heading[];
  /** The first top-level block after the front matter, if it is a heading. */
  firstIsHeading: boolean;
}

/** A heading's words as plain text, as the links index reads them. */
function plainText(children: readonly Token[]): string {
  let s = "";
  for (const c of children) {
    if (c.type === "text" || c.type === "code_inline" || c.type === "html_inline") s += c.content;
    else if (c.type === "page_link") s += (c.meta?.label as string | null) ?? (c.meta?.target as string) ?? "";
    else if (c.type === "softbreak" || c.type === "hardbreak") s += " ";
    else if (c.children) s += plainText(c.children);
  }
  return s.replace(/\s+/g, " ").trim();
}

function read(md: string): Read {
  const lines = md.split("\n");
  const tokens = markdownIt.parse(md, {});
  let frontMatter: Read["frontMatter"] = null;
  const headings: Heading[] = [];
  let firstIsHeading = false;
  let seenBlock = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.level !== 0 || !t.map) continue;
    if (t.type === "frontmatter") {
      frontMatter = { to: t.map[1] };
      continue;
    }
    if (t.type === "heading_open") {
      if (!seenBlock) firstIsHeading = true;
      headings.push({ level: Number(t.tag.slice(1)), text: plainText(tokens[i + 1]?.children ?? []), from: t.map[0], to: t.map[1], setext: t.markup === "=" || t.markup === "-" });
    }
    seenBlock = true;
  }
  return { lines, frontMatter, headings, firstIsHeading };
}

const KEY_LINE = /^([A-Za-z0-9_][\w .-]*?)\s*:(?:\s+.*)?$/;

/** A front matter block's top-level properties, each with every line it runs over (indented lines and list items). */
function properties(inner: string[]): Array<{ key: string; lines: string[] }> {
  const out: Array<{ key: string; lines: string[] }> = [];
  for (const line of inner) {
    const key = KEY_LINE.exec(line)?.[1];
    if (key) out.push({ key, lines: [line] });
    else if (out.length && (/^\s/.test(line) || /^-\s/.test(line))) out[out.length - 1]!.lines.push(line);
  }
  return out;
}

/** Lines without the blank ones at either end. */
function trimBlank(lines: string[]): string[] {
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a]!.trim()) a++;
  while (b > a && !lines[b - 1]!.trim()) b--;
  return lines.slice(a, b);
}

/** `lines` (a whole doc's) with every top-level heading moved down `by` levels, a setext one written as `#`s. */
function shiftHeadings(lines: string[], headings: Heading[], by: number): string[] {
  if (by <= 0) return lines;
  const out = [...lines];
  for (const h of [...headings].reverse()) {
    const level = Math.min(6, h.level + by);
    if (h.setext) out.splice(h.from, h.to - h.from, `${"#".repeat(level)} ${h.text}`);
    else out[h.from] = out[h.from]!.replace(/^(\s{0,3})#{1,6}/, `$1${"#".repeat(level)}`);
  }
  return out;
}

const sameWords = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

export function foldText(input: { into: string; from: string; fromTitle: string; heading?: string | null }): Folded {
  const into = read(input.into);
  const from = read(input.from);

  // The text that travels: everything after its front matter, less a first heading that only says its title.
  let start = from.frontMatter?.to ?? 0;
  const first = from.headings[0];
  if (from.firstIsHeading && first && first.level === 1 && sameWords(first.text, input.fromTitle)) start = first.to;
  const travellingLines = from.lines.slice(start);
  const travelling = from.headings.filter((h) => h.from >= start).map((h) => ({ ...h, from: h.from - start, to: h.to - start }));

  // Its properties the other page lacks join that page's front matter.
  const intoInner = into.frontMatter ? into.lines.slice(1, into.frontMatter.to - 1) : [];
  const fromInner = from.frontMatter ? from.lines.slice(1, from.frontMatter.to - 1) : [];
  const held = new Set(properties(intoInner).map((p) => p.key.toLowerCase()));
  const joining = properties(fromInner).filter((p) => !held.has(p.key.toLowerCase()));
  const frontMatterLeftOut = properties(fromInner).filter((p) => held.has(p.key.toLowerCase())).map((p) => p.key);
  const intoBody = into.lines.slice(into.frontMatter?.to ?? 0);
  const frontMatter = into.frontMatter || joining.length ? ["---", ...intoInner, ...joining.flatMap((p) => p.lines), "---"] : [];

  const heading = input.heading?.replace(/^\s*#+\s*/, "").replace(/\s+/g, " ").trim() || null;
  let body: string[];
  let anchor: string | null = null;
  if (!heading) {
    const moved = trimBlank(travellingLines);
    body = [...trimBlank(intoBody), ...(moved.length ? ["", ...moved] : [])];
  } else {
    const offset = into.frontMatter?.to ?? 0;
    const at = into.headings.findIndex((h) => sameWords(h.text, heading));
    const level = at >= 0 ? into.headings[at]!.level : 2;
    const shallowest = travelling.length ? Math.min(...travelling.map((h) => h.level)) : level + 1;
    const moved = trimBlank(shiftHeadings(travellingLines, travelling, level + 1 - shallowest));
    if (at >= 0) {
      const h = into.headings[at]!;
      anchor = h.text;
      const next = into.headings.slice(at + 1).find((n) => n.level <= h.level);
      const end = (next ? next.from : into.lines.length) - offset;
      const section = trimBlank(intoBody.slice(0, end));
      const after = trimBlank(intoBody.slice(end));
      body = [...section, ...(moved.length ? ["", ...moved] : []), ...(after.length ? ["", ...after] : [])];
    } else {
      anchor = heading;
      const existing = trimBlank(intoBody);
      body = [...existing, ...(existing.length ? [""] : []), `${"#".repeat(level)} ${heading}`, ...(moved.length ? ["", ...moved] : [])];
    }
  }
  const markdown = [...frontMatter, ...(frontMatter.length && body.length ? [""] : []), ...body].join("\n");
  return { markdown: markdown ? `${markdown}\n` : "", frontMatterLeftOut, anchor };
}
