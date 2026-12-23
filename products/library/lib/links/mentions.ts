/**
 * The known pages a doc names as plain words, found and, when asked, linked in the same save.
 * mention-targets.ts says which pages the caller may be told of.
 * - Certain only (`certainMatches`): a name written whole, in one run of ordinary text. Never in a
 * heading, code, raw markdown, the front matter or between inline HTML tags, never in a word that is an
 * address, a path or markup, and never where the words hold a character a link label cannot carry. Of
 * overlapping names the longer wins. A one-word name with a capital must be written with one.
 * - Only the blocks this write changed, so an agent appending a line is never told to relink a person's
 * paragraph.
 * - The first mention of each page in each section, and none in a section that links it already.
 * - A `|` in a link in a table cell is written `\|`, where a bare one ends the cell.
 * - A name with `choices` is listed, never linked.
 * - A linked block is re-serialised, so its markup may be spelled the codec's way; every other block is
 * byte for byte. A doc the codec would not write back exactly as sent (`rewritable`) is never linked, only
 * listed.
 */
import type { Mark, Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { docToMarkdown, markdownToDoc } from "@/lib/doc/codec";
import { linkable, parseTarget, sentenceAround } from "./parse";

export interface MentionTarget {
  id: string;
  title: string;
  /** Every name it goes by that is worth linking here (its title among them, unless the title is not). */
  names: string[];
  /** Its space's slug when it is in another space than the page written, so the link names the space; else null. */
  spaceSlug: string | null;
  /** A name two or more pages answer to: the pages it could mean, and `id` is the name's, never a page's. Never linked here. */
  choices?: MentionChoice[];
}

/** A page an unsure name could mean. */
interface MentionChoice {
  id: string;
  title: string;
  spaceSlug: string | null;
  /** Whether its title (with its space) leads to it; else only its address does. */
  byTitle: boolean;
}

export interface FoundMention {
  target: MentionTarget;
  text: string;
  sentence: string;
  /** What to write in its place; for an unsure name, empty: each of `choices` carries its own. */
  link: string;
  /** For an unsure name, each page it could mean with the link that leads there. */
  choices?: Array<{ id: string; title: string; spaceSlug: string | null; link: string }>;
}

export interface WriteText {
  markdown: string;
  doc: Node;
  held: Set<string>;
}

/** Blocks never scanned, nor descended into. */
const SKIP = new Set(["heading", "codeBlock", "rawBlock", "frontmatter", "markdownSource"]);
const CELLS = new Set(["tableCell", "tableHeader"]);
const PAGE_URL = /\/p\/(pge_[0-9A-Za-z]{16})(?:[/?#]|$)/;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const fold = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const inCell = (node: Node, parent: Node | null) => CELLS.has(node.type.name) || (!!parent && CELLS.has(parent.type.name));

/** A letter, a combining mark, a digit or `_`: what a name must not run on into. */
const WORD = /[\p{L}\p{M}\p{N}_]/u;
/** In a word that is an address, a path, a footnote or escaped markup, a name is no mention. */
const NOT_PROSE = /[@/\\[\]]/;
/** No link label carries these. */
const NOT_A_LABEL = /[[\]\r\n]/;
/** Inline HTML: an opening tag (not self-closing, not void) and a closing one, between which nothing is scanned. */
const OPEN_TAG = /^<([A-Za-z][\w-]*)\b[^>]*>$/;
const CLOSE_TAG = /^<\/[A-Za-z][\w-]*\s*>$/;
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

const patterns = new Map<string, RegExp>();
const patternOf = (name: string): RegExp => {
  const key = name.trim();
  let re = patterns.get(key);
  if (!re) {
    re = new RegExp(escape(key).replace(/\s+/g, "\\s+"), "giu");
    if (patterns.size > 5000) patterns.clear();
    patterns.set(key, re);
  }
  return re;
};

/** A textblock's text as a reader sees it, and where each plain run of text (no link, no code, no inline HTML around it) starts in it. */
function readBlock(block: Node): { text: string; runs: Array<{ node: Node; offset: number; at: number }> } {
  let text = "";
  let html = 0;
  const runs: Array<{ node: Node; offset: number; at: number }> = [];
  block.forEach((child, offset) => {
    const at = text.length;
    if (child.isText) {
      text += child.text ?? "";
      if (html === 0 && !child.marks.some((m) => m.type.name === "code" || m.type.name === "link")) runs.push({ node: child, offset, at });
      return;
    }
    if (child.type.name === "pageLink") text += (child.attrs.label as string | null) ?? (child.attrs.target as string);
    else if (child.type.name === "mention") text += `@${child.attrs.name as string}`;
    else text += " ";
    if (child.type.name === "rawInline") {
      const source = String(child.attrs.source ?? "").trim();
      const open = OPEN_TAG.exec(source);
      if (CLOSE_TAG.test(source)) html = Math.max(0, html - 1);
      else if (open && !source.endsWith("/>") && !VOID_TAGS.has(open[1]!.toLowerCase())) html++;
    }
  });
  return { text, runs };
}

/** Whether a match at [start, end) of a block's text runs on into a word, or sits in a word that is no prose. */
function uncertain(text: string, start: number, end: number): boolean {
  // The code point either side (two units, as a surrogate pair is).
  const before = [...text.slice(Math.max(0, start - 2), start)].pop() ?? "";
  const after = [...text.slice(end, end + 2)][0] ?? "";
  if (WORD.test(before) || WORD.test(after)) return true;
  let a = start;
  while (a > 0 && !/\s/.test(text[a - 1]!)) a--;
  let b = end;
  while (b < text.length && !/\s/.test(text[b]!)) b++;
  const words = text.slice(a, b);
  return NOT_PROSE.test(words) || words.split(/\s+/).some((w) => /^www\./i.test(w));
}

/** A one-word title written in lower case is the word, not the page: "two calls" is no mention of a page called Calls. */
const plainWord = (name: string, written: string) => /^\p{Lu}\S*$/u.test(name.trim()) && !/^\p{Lu}/u.test(written);

export interface BlockMatch<K> {
  key: K;
  from: number;
  to: number;
  text: string;
  start: number;
  /** The run of text it is in, whose marks a link keeps. */
  node: Node;
}

/** In reading order, none overlapping: where two overlap the longer is kept. */
function certainMatches<K>(block: Node, names: ReadonlyArray<{ key: K; name: string }>, read = readBlock(block), cell = CELLS.has(block.type.name)): BlockMatch<K>[] {
  const { text, runs } = read;
  const found: BlockMatch<K>[] = [];
  for (const run of runs) {
    const runText = run.node.text ?? "";
    for (const { key, name } of names) {
      if (!name.trim()) continue;
      const re = patternOf(name);
      re.lastIndex = 0;
      for (let m = re.exec(runText); m; m = re.exec(runText)) {
        const start = run.at + m.index;
        if (NOT_A_LABEL.test(m[0]) || (cell && m[0].includes("|")) || plainWord(name, m[0]) || uncertain(text, start, start + m[0].length)) {
          re.lastIndex = m.index + 1;
          continue;
        }
        found.push({ key, from: run.offset + m.index, to: run.offset + m.index + m[0].length, text: m[0], start, node: run.node });
      }
    }
  }
  const kept: BlockMatch<K>[] = [];
  for (const f of found.sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from)) {
    if (!kept.some((k) => f.from < k.to && k.from < f.to)) kept.push(f);
  }
  return kept.sort((a, b) => a.from - b.from);
}

/** What goes between the brackets for `target`, written as `text`; `cell` where it sits in a table cell. */
export function linkFor(target: Pick<MentionTarget, "title" | "spaceSlug">, text: string, cell = false): string {
  const to = target.spaceSlug ? `${target.spaceSlug}:${target.title}` : target.title;
  return `[[${to}${target.spaceSlug || text !== target.title ? `${cell ? "\\|" : "|"}${text}` : ""}]]`;
}

/** `markdown` and the version before it (null or "" for a new page), each read once. */
export function readWrite(markdown: string, before: string | null): WriteText {
  const held = new Set<string>();
  if (before) {
    markdownToDoc(before).descendants((node) => {
      if (SKIP.has(node.type.name)) return false;
      if (!node.isTextblock) return true;
      held.add(fold(readBlock(node).text));
      return false;
    });
  }
  return { markdown, doc: markdownToDoc(markdown), held };
}

function names(t: MentionTarget, link: { target: string } | { href: string }): boolean {
  if (t.choices) return t.choices.some((c) => names({ id: c.id, title: c.title, names: t.names, spaceSlug: c.spaceSlug }, link));
  if ("href" in link) return PAGE_URL.exec(link.href)?.[1] === t.id;
  const { space, title } = parseTarget(link.target);
  if (space !== null && space !== t.spaceSlug) return false;
  if (space === null && t.spaceSlug !== null) return false;
  const wanted = fold(title);
  return [t.title, ...t.names].some((n) => fold(n) === wanted);
}

interface Hit {
  target: MentionTarget;
  from: number;
  to: number;
  text: string;
  sentence: string;
  node: Node;
  cell: boolean;
}

/** The blocks this write changed, each with its text read once, in reading order. */
function changedBlocks(w: WriteText, each: (block: Node, pos: number, read: ReturnType<typeof readBlock>, cell: boolean) => void, onHeading?: () => void) {
  w.doc.descendants((node, pos, parent) => {
    if (node.type.name === "heading") {
      onHeading?.();
      return false;
    }
    if (SKIP.has(node.type.name)) return false;
    if (!node.isTextblock) return true;
    const read = readBlock(node);
    if (!w.held.has(fold(read.text))) each(node, pos, read, inCell(node, parent));
    return false;
  });
}

function scan(w: WriteText, targets: MentionTarget[]): Hit[] {
  const wanted = targets.filter((t) => linkable(t.title)).flatMap((t) => t.names.filter((n) => n.trim()).map((name) => ({ key: t, name })));
  const hits: Hit[] = [];
  if (!wanted.length) return hits;

  // What each section links, by its blocks, so a page it links already is never its mention.
  const linkedBySection: Array<Set<string>> = [new Set()];
  w.doc.descendants((node) => {
    if (node.type.name === "heading") {
      linkedBySection.push(new Set());
      return false;
    }
    if (SKIP.has(node.type.name)) return false;
    const linked = linkedBySection.at(-1)!;
    if (node.type.name === "pageLink") for (const { key } of wanted) if (names(key, { target: node.attrs.target as string })) linked.add(key.id);
    const href = node.isText ? (node.marks.find((m) => m.type.name === "link")?.attrs.href as string | undefined) : undefined;
    if (href) for (const { key } of wanted) if (names(key, { href })) linked.add(key.id);
    return true;
  });

  let section = 0;
  let done = new Set(linkedBySection[0]);
  changedBlocks(
    w,
    (block, pos, read, cell) => {
      for (const m of certainMatches(block, wanted, read, cell)) {
        if (done.has(m.key.id)) continue;
        done.add(m.key.id);
        hits.push({ target: m.key, from: pos + 1 + m.from, to: pos + 1 + m.to, text: m.text, node: m.node, cell, sentence: sentenceAround(read.text, m.start, m.start + m.text.length) });
      }
    },
    () => {
      section++;
      done = new Set(linkedBySection[section]);
    },
  );
  return hits;
}

const once = (hits: Hit[]): FoundMention[] => {
  const seen = new Set<string>();
  const out: FoundMention[] = [];
  for (const h of hits) {
    if (seen.has(h.target.id)) continue;
    seen.add(h.target.id);
    const choices = h.target.choices?.map((c) => ({ id: c.id, title: c.title, spaceSlug: c.spaceSlug, link: c.byTitle ? linkFor(c, h.text, h.cell) : `[${h.text}](/p/${c.id})` }));
    out.push({ target: h.target, text: h.text, sentence: h.sentence, link: choices ? "" : linkFor(h.target, h.text, h.cell), ...(choices ? { choices } : {}) });
  }
  return out;
};

/** One entry per target, at its first mention, in reading order, with the link to write. */
export function findMentions(w: WriteText, targets: MentionTarget[]): FoundMention[] {
  return once(scan(w, targets));
}

/** How a doc ends its lines: "\n", "\r\n" throughout, or a mix no rewrite could keep. */
function lineEnds(markdown: string): "lf" | "crlf" | "mixed" {
  if (!markdown.includes("\r")) return "lf";
  return /\r(?!\n)|(?<!\r)\n/.test(markdown) ? "mixed" : "crlf";
}

/** Whether linking may rewrite the doc: the codec writes it back exactly as sent, so a block it does not link keeps every byte. */
export function rewritable(w: { markdown: string; doc: Node }): boolean {
  const ends = lineEnds(w.markdown);
  if (ends === "mixed") return false;
  return docToMarkdown(w.doc) === (ends === "crlf" ? w.markdown.replace(/\r\n/g, "\n") : w.markdown);
}

/**
 * Two docs that differ only in how a block was written (lib/editor/extensions.ts' `sourceAttr`) hold the
 * same.
 */
const SOURCE_ATTRS = new Set(["gap", "end", "indent", "md", "lazy", "marker", "loose", "pad", "num", "setext", "fence", "close", "markup", "delim"]);

const contentOf = (n: Node): unknown => ({
  t: n.type.name,
  a: Object.fromEntries(Object.entries(n.attrs).filter(([k]) => !SOURCE_ATTRS.has(k))),
  m: n.marks.map((m: Mark) => [m.type.name, m.attrs]),
  ...(n.isText ? { x: n.text } : { c: n.content.content.map(contentOf) }),
});

/** Whether two docs hold the same blocks, marks, text and links, however each was written. */
function sameContent(a: Node, b: Node): boolean {
  return JSON.stringify(contentOf(a)) === JSON.stringify(contentOf(b));
}

/**
 * In `source`'s line endings; null unless what is written reads back as `doc`, so a link the serializer
 * would write wrongly leaves the doc as it was rather than corrupting it.
 */
function writeBack(source: string, doc: Node): string | null {
  const written = docToMarkdown(doc);
  if (!sameContent(markdownToDoc(written), doc)) return null;
  return lineEnds(source) === "crlf" ? written.replace(/\n/g, "\r\n") : written;
}

/**
 * Null when it linked none, or when what it would write would not read back as the linked doc
 * (`writeBack`). Only for a write that is `rewritable`.
 */
export function linkFoundMentions(w: WriteText, targets: MentionTarget[]): { markdown: string; doc: Node; linked: FoundMention[] } | null {
  // An unsure name is scanned with the rest, so a shorter name inside it is no mention, and is never linked.
  const hits = scan(w, targets).filter((h) => !h.target.choices);
  if (!hits.length) return null;
  const tr = new Transform(w.doc);
  const pageLink = w.doc.type.schema.nodes.pageLink!;
  for (const h of [...hits].sort((a, b) => b.from - a.from)) {
    const target = h.target.spaceSlug ? `${h.target.spaceSlug}:${h.target.title}` : h.target.title;
    const label = h.target.spaceSlug || h.text !== h.target.title ? h.text : null;
    tr.replaceWith(h.from, h.to, pageLink.create({ target, label }, null, h.node.marks));
  }
  const written = writeBack(w.markdown, tr.doc);
  return written === null ? null : { markdown: written, doc: tr.doc, linked: once(hits) };
}

export function mentionText(w: WriteText): string {
  const parts: string[] = [];
  changedBlocks(w, (_block, _pos, read) => {
    for (const r of read.runs) parts.push(r.node.text ?? "");
  });
  return parts.join("\n");
}
