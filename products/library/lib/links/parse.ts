/**
 * What a doc's markdown says about links and search (design §7.3, §13.1), read through the codec
 * (`lib/doc/codec.ts`), so a link is exactly what the editor shows as one: `[[Page]]`,
 * `[[Page|shown]]`, `[[Page#Heading]]`, `[[space-slug:Page]]`, a markdown link to a Library page's
 * URL, a markdown link to another file by its path (`[runbook](../ops/runbook.md#restore)`, which only
 * a mirrored file's page keeps: lib/links/paths.ts), and a frontmatter property whose value is a
 * link (a typed link, the property's name its type): `[[Page]]`, a markdown link to a page's URL or
 * (in a mirrored file) to another file by its path, or a page's URL alone. Code, inline or fenced,
 * holds no links: markdown-it never reads inside it.
 *
 * Pure: nothing here knows which pages exist. lib/links/write.ts resolves what this finds.
 */
import type { Mark, Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { parseSuiteTarget, type SuiteRecordRef } from "@codefox/shared/contracts/suite-graph.ts";
import { docToMarkdown, markdownToDoc } from "@/lib/doc/codec";

export interface ParsedLink {
  /** Its place among the page's links: the frontmatter's first, then the body's in reading order. */
  ordinal: number;
  /** As written: `space-slug:Page#Heading`, or a markdown link's URL. */
  target: string;
  /** The prefix before `:` (a space's slug, or a suite product's id such as `fennec`); null for none. */
  space: string | null;
  /** The page title it names; null for a URL, which names a page by id. */
  title: string | null;
  /** The heading after `#`. */
  anchor: string | null;
  /** A Library page URL's page id. */
  pageId: string | null;
  /** A link to another file by its path, as written and decoded, without its anchor: `../ops/runbook.md`. */
  path: string | null;
  /** A typed link's frontmatter property; null for a plain link. */
  type: string | null;
  /**
   * The record in another product it names by id (`[[fennec:deal/dl_…|Apex Rigging]]`, the suite graph's link form,
   * read by `parseSuiteTarget`), or null. A name typed by hand (`[[fennec:Apex Rigging]]`) names no record.
   */
  record: SuiteRecordRef | null;
  /** The sentence it sits in (a typed link: its frontmatter line), so a reader sees why before opening either page. */
  context: string;
  /** The heading it sits under, or the heading it is in. */
  heading: string | null;
}

export interface ParsedDoc {
  links: ParsedLink[];
  /** Every heading's text, in order. */
  headings: string[];
  /** The doc as plain text, a block a line: what full-text search reads. */
  body: string;
  /** Frontmatter `tags:`, lower-cased, without `#`. */
  tags: string[];
}

/** The longest context kept: a sentence past it is cut to the words around the link. */
export const MAX_CONTEXT = 300;

const PREFIX = /^([a-z0-9][a-z0-9-]{0,62}):(?!\s)(.+)$/;
const PAGE_URL = /^(?:https?:\/\/[^/?#]+)?\/p\/(pge_[0-9A-Za-z]{16})(?:[/?#]|$)/;
const WIKI = /\[\[([^[\]\n]+?)\]\]/g;

/**
 * A markdown link's href read as a path to another file beside this one, as a repository's docs link
 * to each other (`../ops/runbook.md#restore`, `deck.pdf`, `/docs/a.md` from the repository's root):
 * its path, percent-decoded, and its anchor. Null for anything else: a URL with a scheme (`https:`,
 * `mailto:`), one starting `//`, a place in this page (`#terms`) and a Library page's URL.
 */
export function filePath(href: string): { path: string; anchor: string | null } | null {
  const h = href.trim();
  if (!h || /^[a-z][a-z0-9+.-]*:/i.test(h) || h.startsWith("//") || h.startsWith("#") || PAGE_URL.test(h)) return null;
  const hash = h.indexOf("#");
  const beforeHash = hash < 0 ? h : h.slice(0, hash);
  const raw = beforeHash.split("?")[0]!;
  if (!raw) return null;
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  return { path: decode(raw), anchor: hash < 0 ? null : decode(h.slice(hash + 1)) || null };
}

/** `[space:]Title[#Heading]`, split. A colon followed by a space is part of a title ("Q3: plan"), never a prefix. */
export function parseTarget(raw: string): { space: string | null; title: string; anchor: string | null } {
  let rest = raw.trim();
  let space: string | null = null;
  const m = PREFIX.exec(rest);
  if (m) {
    space = m[1]!;
    rest = m[2]!;
  }
  const hash = rest.indexOf("#");
  return { space, title: (hash < 0 ? rest : rest.slice(0, hash)).trim(), anchor: hash < 0 ? null : rest.slice(hash + 1).trim() || null };
}

/** Whether `[[title]]` would name a page by this title: no brackets, bar, hash or line break, and not read as a prefix. */
export function linkable(title: string): boolean {
  return !!title && !/[[\]|#\n]/.test(title) && !PREFIX.test(title);
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

/** The sentence holding [start, end) of `text`, cut around the link when it is longer than `MAX_CONTEXT`. */
export function sentenceAround(text: string, start: number, end: number): string {
  let from = 0;
  let to = text.length;
  for (const s of sentences.segment(text)) {
    const sEnd = s.index + s.segment.length;
    if (s.index <= start && start < sEnd) from = s.index;
    if (s.index < end && end <= sEnd) {
      to = sEnd;
      break;
    }
  }
  const sentence = text.slice(from, to);
  const trimmed = sentence.trim();
  if (trimmed.length <= MAX_CONTEXT) return trimmed;
  const lead = sentence.length - sentence.trimStart().length;
  const a = start - from - lead;
  const b = end - from - lead;
  const room = Math.max(0, MAX_CONTEXT - (b - a));
  const cutFrom = Math.max(0, a - Math.floor(room / 2));
  const cutTo = Math.min(trimmed.length, cutFrom + Math.max(MAX_CONTEXT, b - a));
  return `${cutFrom > 0 ? "…" : ""}${trimmed.slice(cutFrom, cutTo).trim()}${cutTo < trimmed.length ? "…" : ""}`;
}

interface Span {
  start: number;
  end: number;
  /** A pageLink node's position in the doc; null for a markdown link. */
  pos: number | null;
  /** Where a markdown link's text is in the doc, and the text itself. */
  range: { from: number; to: number; text: string } | null;
  target: string;
  /** `title`: a `[[link]]`; `url`: a markdown link to a Library page; `path`: one to another file by its path. */
  kind: LinkKind;
}

type LinkKind = "title" | "url" | "path";

/** A textblock as plain text, with where each link sits in it. */
function blockText(block: Node, blockPos: number): { text: string; spans: Span[] } {
  let text = "";
  const spans: Span[] = [];
  let open: Span | null = null;
  block.forEach((child, offset) => {
    const href = child.isText ? (child.marks.find((m) => m.type.name === "link")?.attrs.href as string | undefined) : undefined;
    const from = blockPos + 1 + offset;
    const kind: LinkKind | null = href ? (PAGE_URL.test(href) ? "url" : filePath(href) ? "path" : null) : null;
    if (open && (!href || href !== open.target)) open = null;
    const start = text.length;
    switch (child.type.name) {
      case "text": text += child.text ?? ""; break;
      case "pageLink": text += (child.attrs.label as string | null) ?? (child.attrs.target as string); break;
      case "mention": text += `@${child.attrs.name as string}`; break;
      case "image": text += (child.attrs.alt as string | null) ?? ""; break;
      case "rawInline": text += child.attrs.source as string; break;
      default: text += " "; // a hard or soft break
    }
    if (child.type.name === "pageLink") spans.push({ start, end: text.length, pos: from, range: null, target: child.attrs.target as string, kind: "title" });
    else if (href && kind) {
      if (open) {
        open.end = text.length;
        open.range!.to = from + child.nodeSize;
        open.range!.text += child.text!;
      } else spans.push((open = { start, end: text.length, pos: null, range: { from, to: from + child.nodeSize, text: child.text! }, target: href, kind }));
    }
  });
  return { text, spans };
}

interface FrontmatterLink {
  /** Where the link's target sits in the frontmatter's source. */
  from: number;
  to: number;
  raw: string;
  /** `title` for `[[Page]]`; `url` for a Library page's URL; `path` for a markdown link to another file by its path. */
  kind: LinkKind;
  type: string;
  line: string;
}

const MD_LINK = /\[[^\]\n]*\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g;

/** Typed links and tags in a frontmatter block's source (YAML, read line by line, never evaluated). */
function readFrontmatter(source: string): { links: FrontmatterLink[]; tags: string[]; text: string } {
  const links: FrontmatterLink[] = [];
  const tags: string[] = [];
  const text: string[] = [];
  let key: string | null = null;
  let at = 0;
  for (const line of source.split("\n")) {
    const lineStart = at;
    at += line.length + 1;
    if (/^(---|\.\.\.)\s*$/.test(line)) continue;
    const prop = /^([A-Za-z0-9_][\w .-]*?)\s*:(?:\s+(.*))?$/.exec(line);
    let value: string;
    if (prop) {
      key = prop[1]!;
      value = prop[2] ?? "";
    } else if (key && /^\s/.test(line)) value = line.trim().replace(/^-\s*/, "");
    else {
      key = null;
      continue;
    }
    text.push(value);
    if (key.toLowerCase() === "tags") {
      for (const t of value.replace(/[[\]"']/g, " ").split(/[\s,]+/)) {
        const tag = t.replace(/^#/, "").toLowerCase();
        if (tag && !tags.includes(tag)) tags.push(tag);
      }
    }
    const found: FrontmatterLink[] = [];
    for (const m of line.matchAll(WIKI)) {
      const inner = m[1]!;
      const bar = inner.search(/\\?\|/);
      const raw = bar < 0 ? inner : inner.slice(0, bar);
      const from = lineStart + m.index! + 2;
      found.push({ from, to: from + raw.length, raw, kind: "title", type: key, line: line.trim() });
    }
    // A markdown link to a page's URL (or, in a mirrored file, to another file by its path), and a
    // page's URL standing alone as the value: a typed link as much as `[[Page]]` is.
    for (const m of line.matchAll(MD_LINK)) {
      const href = m[1]!;
      const kind: LinkKind | null = PAGE_URL.test(href) ? "url" : filePath(href) ? "path" : null;
      if (kind) found.push({ from: lineStart + m.index!, to: lineStart + m.index! + m[0].length, raw: href, kind, type: key, line: line.trim() });
    }
    const bare = value.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
    if (!found.length && PAGE_URL.test(bare) && !/\s/.test(bare)) {
      const from = lineStart + line.indexOf(bare);
      found.push({ from, to: from + bare.length, raw: bare, kind: "url", type: key, line: line.trim() });
    }
    links.push(...found.sort((a, b) => a.from - b.from));
  }
  return { links, tags, text: text.filter(Boolean).join("\n") };
}

interface Scan {
  doc: Node;
  parsed: ParsedDoc;
  /** For each link, by ordinal: where it is written, so a rename (or an import) can rewrite it. */
  sites: Array<{ frontmatter: FrontmatterLink } | { pos: number } | { range: NonNullable<Span["range"]> } | null>;
}

function scan(source: string | Node): Scan {
  const doc = typeof source === "string" ? markdownToDoc(source) : source;
  const links: ParsedLink[] = [];
  const sites: Scan["sites"] = [];
  const headings: string[] = [];
  const body: string[] = [];
  let tags: string[] = [];
  let heading: string | null = null;

  const add = (raw: string, kind: LinkKind, context: string, type: string | null, site: Scan["sites"][number]) => {
    if (kind === "url") {
      links.push({ ordinal: links.length, target: raw, space: null, title: null, anchor: null, pageId: PAGE_URL.exec(raw)![1]!, path: null, type, record: null, context, heading });
    } else if (kind === "path") {
      const f = filePath(raw)!;
      links.push({ ordinal: links.length, target: raw, space: null, title: null, anchor: f.anchor, pageId: null, path: f.path, type, record: null, context, heading });
    } else {
      const t = parseTarget(raw);
      if (!t.title) return; // `[[#Heading]]`: a place in this page, not a link to another
      links.push({ ordinal: links.length, target: raw.trim(), space: t.space, title: t.title, anchor: t.anchor, pageId: null, path: null, type, record: parseSuiteTarget(raw), context, heading });
    }
    sites.push(site);
  };

  doc.forEach((node) => {
    if (node.type.name !== "frontmatter") return;
    const fm = readFrontmatter(node.attrs.source as string);
    tags = fm.tags;
    if (fm.text) body.push(fm.text);
    for (const l of fm.links) add(l.raw, l.kind, l.line, l.type, { frontmatter: l });
  });

  doc.descendants((node, pos) => {
    if (node.type.name === "rawBlock") {
      body.push(node.attrs.source as string);
      return false;
    }
    if (!node.inlineContent) return true;
    const { text, spans } = blockText(node, pos);
    if (node.type.name === "heading") {
      heading = text.trim() || heading;
      headings.push(text.trim());
    }
    if (text.trim()) body.push(text);
    for (const s of spans) add(s.target, s.kind, sentenceAround(text, s.start, s.end), null, s.pos !== null ? { pos: s.pos } : s.range ? { range: s.range } : null);
    return false;
  });

  return { doc, parsed: { links, headings, body: body.join("\n"), tags }, sites };
}

/** A doc's links, headings, text and tags. */
export function parseDoc(markdown: string): ParsedDoc {
  return scan(markdown).parsed;
}

/** `parseDoc` for a doc already read from its markdown (`markdownToDoc`), so a caller holding one reads it once. */
export function parseDocNode(doc: Node): ParsedDoc {
  return scan(doc).parsed;
}

/**
 * `markdown` with the links `retitle` answers for pointed at a new title: the prefix, the heading and
 * the shown text kept, everything else in the doc as it was (the codec writes an unchanged block back
 * byte for byte). `retitle` sees each link and returns its new title, or null to leave it. A markdown
 * link to a page's URL names the page by id, and one to a file names it by path: neither needs it.
 * Null when nothing changed.
 */
export function rewriteLinks(markdown: string, retitle: (link: ParsedLink) => string | null): string | null {
  return retargetLinks(markdown, (link) => {
    const title = retitle(link);
    return title === null ? null : { space: link.space, title };
  });
}

/**
 * `markdown` with the `[[title]]` links `respace` answers for made to name their page in another space: `respace`
 * sees each link and returns the prefix it is to carry (a space's slug), "" for none (the page is in the linking
 * page's own space), or null to leave it. The title, the heading and the shown text are kept, and everything else in
 * the doc is as it was. A move to another space uses it (lib/links/rename.ts), so a link that named the page in the
 * space it left follows it. Null when nothing changed.
 */
export function respaceLinks(markdown: string, respace: (link: ParsedLink) => string | null): string | null {
  return retargetLinks(markdown, (link) => {
    const space = respace(link);
    return space === null || link.title === null ? null : { space: space || null, title: link.title };
  });
}

/** The two above: each `[[title]]` link `to` answers for given the space prefix and title it answers, the heading and shown text kept. */
function retargetLinks(markdown: string, to: (link: ParsedLink) => { space: string | null; title: string } | null): string | null {
  const { doc, parsed, sites } = scan(markdown);
  const tr = new Transform(doc);
  const fmEdits: Array<{ from: number; to: number; text: string }> = [];
  for (const link of parsed.links) {
    const site = sites[link.ordinal];
    const next = site && link.title !== null ? to(link) : null;
    if (!site || next === null || (next.title === link.title && next.space === link.space) || !linkable(next.title)) continue;
    const target = `${next.space ? `${next.space}:` : ""}${next.title}${link.anchor ? `#${link.anchor}` : ""}`;
    if ("pos" in site) tr.setNodeMarkup(site.pos, undefined, { ...tr.doc.nodeAt(site.pos)!.attrs, target });
    else if ("frontmatter" in site) fmEdits.push({ from: site.frontmatter.from, to: site.frontmatter.to, text: target });
  }
  if (fmEdits.length) {
    const fm = tr.doc.firstChild!;
    let source = fm.attrs.source as string;
    for (const e of fmEdits.sort((a, b) => b.from - a.from)) source = source.slice(0, e.from) + e.text + source.slice(e.to);
    tr.setNodeMarkup(0, undefined, { ...fm.attrs, source });
  }
  return tr.docChanged ? docToMarkdown(tr.doc) : null;
}

/**
 * `markdown` with links to other files by path (`[the runbook](../ops/runbook.md#restore)`) made
 * `[[target|label]]` links where `replace` answers for one: it sees each such link with its text as
 * shown and returns what goes between the brackets, or null to leave the link as written. The marks the whole text wore (bold, say) stay on
 * the link; everything else in the doc is as it was (the codec writes an unchanged block back byte
 * for byte). An import uses it (`lib/import/links.ts`); a mirror never does, keeping git's paths.
 * Null when nothing changed.
 */
export function rewritePathLinks(markdown: string, replace: (link: ParsedLink, text: string) => { target: string; label: string | null } | null): string | null {
  const { doc, parsed, sites } = scan(markdown);
  const edits: Array<{ from: number; to: number; target: string; label: string | null }> = [];
  for (const link of parsed.links) {
    const site = sites[link.ordinal];
    if (link.path === null || !site || !("range" in site)) continue;
    const to = replace(link, site.range.text);
    if (to) edits.push({ from: site.range.from, to: site.range.to, ...to });
  }
  if (!edits.length) return null;
  const tr = new Transform(doc);
  // Last first, so each edit's positions are still the doc's.
  for (const e of edits.sort((a, b) => b.from - a.from)) {
    tr.replaceWith(e.from, e.to, doc.type.schema.nodes.pageLink!.create({ target: e.target, label: e.label }, null, commonMarks(doc, e.from, e.to)));
  }
  return docToMarkdown(tr.doc);
}

/**
 * `markdown` with the `[[title]]` links `href` answers for made markdown links to that address
 * (`[[Notes|the notes]]` becomes `[the notes](/p/<id>)`), in the body and in frontmatter alike: a link
 * by address names one page whatever else is called the same. It shows the text it showed before
 * (its label, else its target as written) and keeps the marks it wore; everything else in the doc is as
 * it was. A copy of a template uses it, so links between the template's pages lead to the copies
 * (lib/templates/copy.ts). Null when nothing changed.
 */
export function retargetTitleLinks(markdown: string, href: (link: ParsedLink) => string | null): string | null {
  const { doc, parsed, sites } = scan(markdown);
  const tr = new Transform(doc);
  const body: Array<{ pos: number; href: string }> = [];
  const fmEdits: Array<{ from: number; to: number; text: string }> = [];
  for (const link of parsed.links) {
    const site = sites[link.ordinal];
    const to = site && link.title !== null ? href(link) : null;
    if (!site || !to) continue;
    if ("pos" in site) body.push({ pos: site.pos, href: to });
    else if ("frontmatter" in site) {
      // The site is the target inside the brackets; the link is `[[target]]` or `[[target|label]]`.
      const source = doc.firstChild!.attrs.source as string;
      const close = source.indexOf("]]", site.frontmatter.to);
      const inner = source.slice(site.frontmatter.from, close);
      const bar = inner.search(/\\?\|/);
      const shown = bar < 0 ? site.frontmatter.raw.trim() : inner.slice(inner.indexOf("|", bar) + 1).trim();
      fmEdits.push({ from: site.frontmatter.from - 2, to: close + 2, text: `[${shown}](${to})` });
    }
  }
  if (!body.length && !fmEdits.length) return null;
  const { schema } = doc.type;
  for (const b of body.sort((x, y) => y.pos - x.pos)) {
    const node = tr.doc.nodeAt(b.pos)!;
    const text = (node.attrs.label as string | null) ?? (node.attrs.target as string);
    tr.replaceWith(b.pos, b.pos + node.nodeSize, schema.text(text, [...node.marks, schema.marks.link!.create({ href: b.href })]));
  }
  if (fmEdits.length) {
    const fm = tr.doc.firstChild!;
    let source = fm.attrs.source as string;
    for (const e of fmEdits.sort((a, b) => b.from - a.from)) source = source.slice(0, e.from) + e.text + source.slice(e.to);
    tr.setNodeMarkup(0, undefined, { ...fm.attrs, source });
  }
  return docToMarkdown(tr.doc);
}

/**
 * `markdown` with the links `to` answers for pointed at another page, in the body and in frontmatter alike: a
 * `[[link]]` gets what `to` gives between its brackets (`Title`, `space-slug:Title#Heading`) and keeps any words it
 * showed; a markdown link to a Library page's URL (or a page's URL alone, as a typed link) gets the address `to`
 * gives (`/p/<id>`) and keeps its text and marks. A merge uses it (lib/write/merge-pages.ts): the links to the page
 * merged away lead to the page it went into. Everything else in the doc is as it was. Null when nothing changed.
 */
export function redirectLinks(markdown: string, to: (link: ParsedLink) => string | null): string | null {
  const { doc, parsed, sites } = scan(markdown);
  const tr = new Transform(doc);
  const link = doc.type.schema.marks.link!;
  const fmEdits: Array<{ from: number; to: number; text: string }> = [];
  for (const l of parsed.links) {
    const site = sites[l.ordinal];
    const next = site && l.path === null && !l.record ? to(l) : null;
    if (!site || !next || next === l.target) continue;
    if ("frontmatter" in site) {
      // The site is the target alone (`[[target]]`, a bare URL), or a whole `[text](url)`: the address is replaced in it.
      const source = doc.firstChild!.attrs.source as string;
      const span = source.slice(site.frontmatter.from, site.frontmatter.to);
      fmEdits.push({ from: site.frontmatter.from, to: site.frontmatter.to, text: span.replace(site.frontmatter.raw, next) });
    } else if ("pos" in site) tr.setNodeMarkup(site.pos, undefined, { ...tr.doc.nodeAt(site.pos)!.attrs, target: next });
    else {
      tr.removeMark(site.range.from, site.range.to, link);
      tr.addMark(site.range.from, site.range.to, link.create({ href: next }));
    }
  }
  if (fmEdits.length) {
    const fm = tr.doc.firstChild!;
    let source = fm.attrs.source as string;
    for (const e of fmEdits.sort((a, b) => b.from - a.from)) source = source.slice(0, e.from) + e.text + source.slice(e.to);
    tr.setNodeMarkup(0, undefined, { ...fm.attrs, source });
  }
  return tr.docChanged ? docToMarkdown(tr.doc) : null;
}

/** The marks besides the link that every inline node in [from, to) wears. */
function commonMarks(doc: Node, from: number, to: number): readonly Mark[] {
  let common: readonly Mark[] | null = null;
  doc.nodesBetween(from, to, (n) => {
    if (!n.isInline) return true;
    const own = n.marks.filter((m) => m.type.name !== "link");
    common = common === null ? own : common.filter((m) => m.isInSet(own));
    return false;
  });
  return common ?? [];
}

/** A typed link's property name as `addLink` writes it: a frontmatter key, never `tags`. */
export function linkTypeName(type: string): boolean {
  return /^[A-Za-z0-9_][\w.-]{0,62}$/.test(type) && type.toLowerCase() !== "tags";
}

const FRONTMATTER_EDGE = /^(---|\.\.\.)\s*$/;

/**
 * `markdown` with one more link, written as `written` (`[[Title]]`, `[[space-slug:Title]]` or
 * `[Title](/p/<id>)`). With `type`, a typed link: a frontmatter property of that name (added to the
 * values it already holds, made a list when it held one), the frontmatter made when there is none.
 * Without, a plain link: `sentence` (one line, `{link}` where the link goes) as a new last paragraph.
 * Everything else in the doc is as it was.
 */
export function addLink(markdown: string, written: string, opts: { type?: string | null; sentence?: string | null }): string {
  if (!opts.type) {
    const said = (opts.sentence ?? "See also {link}.").trim();
    const line = said.includes("{link}") ? said.replaceAll("{link}", written) : `${said} ${written}`;
    const body = markdown.replace(/\s+$/, "");
    return body ? `${body}\n\n${line}\n` : `${line}\n`;
  }
  const type = opts.type;
  const value = `"${written.replace(/"/g, '\\"')}"`;
  const lines = markdown.split("\n");
  const close = FRONTMATTER_EDGE.test(lines[0] ?? "") && lines[0]!.startsWith("---") ? lines.findIndex((l, i) => i > 0 && FRONTMATTER_EDGE.test(l)) : -1;
  if (close < 0) return `---\n${type}: ${value}\n---\n\n${markdown.replace(/^\s+/, "")}`;
  const keyLine = /^([A-Za-z0-9_][\w .-]*?)\s*:(?:\s+(.*))?$/;
  const at = lines.findIndex((l, i) => i > 0 && i < close && keyLine.exec(l)?.[1] === type);
  if (at < 0) {
    lines.splice(close, 0, `${type}: ${value}`);
    return lines.join("\n");
  }
  const held = (keyLine.exec(lines[at]!)![2] ?? "").trim();
  if (!held) {
    // A block list: the new item goes after its last.
    let last = at;
    while (last + 1 < close && /^\s/.test(lines[last + 1]!)) last++;
    lines.splice(last + 1, 0, `  - ${value}`);
  } else if (/^\[.*\]$/.test(held)) {
    lines[at] = `${type}: ${held === "[]" ? `[${value}]` : `${held.slice(0, -1).replace(/\s+$/, "")}, ${value}]`}`;
  } else {
    lines.splice(at, 1, `${type}:`, `  - ${held}`, `  - ${value}`);
  }
  return lines.join("\n");
}

/**
 * `markdown` without the links `drop` answers true for: a `[[link]]` or a markdown link in the body
 * becomes the words it showed, so its sentence still reads; a typed link leaves its property, and a
 * property left with no value goes with it. Everything else in the doc is as it was. Null when nothing
 * changed.
 */
export function removeLinks(markdown: string, drop: (link: ParsedLink) => boolean): { markdown: string; removed: number } | null {
  const { doc, parsed, sites } = scan(markdown);
  const tr = new Transform(doc);
  const { schema } = doc.type;
  const body: Array<{ pos: number } | { range: { from: number; to: number } }> = [];
  const fm: Array<{ from: number; to: number }> = [];
  for (const link of parsed.links) {
    const site = sites[link.ordinal];
    if (!site || !drop(link)) continue;
    if ("frontmatter" in site) {
      const f = site.frontmatter;
      if (f.kind === "title") {
        const source = doc.firstChild!.attrs.source as string;
        fm.push({ from: f.from - 2, to: source.indexOf("]]", f.to) + 2 });
      } else fm.push({ from: f.from, to: f.to });
    } else body.push(site);
  }
  if (!body.length && !fm.length) return null;
  const at = (s: (typeof body)[number]) => ("pos" in s ? s.pos : s.range.from);
  for (const s of body.sort((a, b) => at(b) - at(a))) {
    if ("range" in s) tr.removeMark(s.range.from, s.range.to, schema.marks.link!);
    else {
      const node = tr.doc.nodeAt(s.pos)!;
      const text = (node.attrs.label as string | null) ?? parseTarget(node.attrs.target as string).title;
      if (text) tr.replaceWith(s.pos, s.pos + node.nodeSize, schema.text(text, node.marks));
      else tr.delete(s.pos, s.pos + node.nodeSize);
    }
  }
  if (fm.length) {
    const node = tr.doc.firstChild!;
    tr.setNodeMarkup(0, undefined, { ...node.attrs, source: withoutSpans(node.attrs.source as string, fm) });
  }
  return { markdown: docToMarkdown(tr.doc), removed: body.length + fm.length };
}

/** A frontmatter source with the spans cut out (with the quotes around one), and any property or list item left empty dropped. */
function withoutSpans(source: string, spans: Array<{ from: number; to: number }>): string {
  let s = source;
  for (const { from, to } of [...spans].sort((a, b) => b.from - a.from)) {
    let a = from;
    let b = to;
    if ((s[a - 1] === '"' || s[a - 1] === "'") && s[b] === s[a - 1]) {
      a--;
      b++;
    }
    s = s.slice(0, a) + s.slice(b);
  }
  const before = source.split("\n");
  const lines = s.split("\n").map((l, i) => (l === before[i] ? l : l.replace(/\[\s*,\s*/g, "[").replace(/,\s*,/g, ",").replace(/,\s*\]/g, "]")));
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line === before[i]) {
      out.push(line);
      continue;
    }
    if (/^\s+-\s*$/.test(line)) continue;
    const prop = /^[A-Za-z0-9_][\w .-]*?\s*:\s*(\[\s*\])?\s*$/.test(line);
    if (prop && !/^\s+-\s*\S/.test(lines[i + 1] ?? "")) continue;
    out.push(line);
  }
  // A property whose list items all went: the key line was unchanged, so drop it here.
  return out.filter((l, i) => !(/^[A-Za-z0-9_][\w .-]*?\s*:\s*$/.test(l) && !/^\s/.test(out[i + 1] ?? "") && wasList(before, l))).join("\n");
}

/** Whether `keyLine` held a block list in the original source (so emptying the list empties the property). */
function wasList(before: string[], keyLine: string): boolean {
  const i = before.indexOf(keyLine);
  return i >= 0 && /^\s+-/.test(before[i + 1] ?? "");
}
