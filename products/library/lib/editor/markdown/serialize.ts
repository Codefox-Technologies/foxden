/**
 * A ProseMirror doc of the editor's schema to markdown. A block written the canonical way needs no
 * attributes; one that remembers its source (extensions.ts) is written that way again as long as
 * the source still says what the block now holds, which is checked, never assumed. Everything else
 * is written canonically: `-` bullets, `1.` lists, ATX headings, ``` fences, `**` and `*`, one
 * blank line between blocks, `| a | b |` tables, and one newline at the end.
 *
 * Canonical inline markdown is checked too: it is parsed back and must give the same content, or it
 * is written again escaping every punctuation character. The only content changed on the way is
 * what markdown cannot hold and the editor never needs: whitespace at the edges of a line or a
 * mark, an empty paragraph, a line break at the edge of a block, and two breaks in a row.
 */
import blockNames from "markdown-it/lib/common/html_blocks.mjs";
import { imageSizeMarkdown } from "../image-size";
import { Fragment, type Mark, type Node } from "@tiptap/pm/model";
import { holdableName, mentionHref } from "../mention";
import { markdownIt } from "./markdown-it";
import { parseInline } from "./parse";

// ---------------------------------------------------------------------------------------------
// Blank lines between blocks

/** Where a sequence of blocks sits: what the canonical number of blank lines between them is. */
export type GapContext = "doc" | "blockquote" | "callout" | "list" | "item";

export function canonicalGap(context: GapContext, prev: Node | null, _node: Node, loose: boolean): number {
  if (!prev) return 0;
  return context === "list" || context === "item" ? (loose ? 1 : 0) : 1;
}

const isQuote = (n: Node) => n.type.name === "blockquote" || n.type.name === "callout";

/** Whether `node` would be read as a block of its own written on the line after `prev` (markdown-it's rules). */
function canFollowDirectly(prev: Node, node: Node): boolean {
  // Quote lines continue the quote above, and table rows the table above.
  if ((isQuote(prev) && isQuote(node)) || (prev.type.name === "table" && node.type.name === "table")) return false;
  const open = openEnd(prev);
  if (open === null) return true;
  if (open === "html") return false;
  const direct = open === "direct";
  switch (node.type.name) {
    case "heading": return node.attrs.setext == null;
    case "codeBlock": return node.attrs.fence !== "";
    case "blockquote":
    case "callout": return true;
    case "horizontalRule": return !direct || !(node.attrs.markup ?? "---").trimStart().startsWith("-");
    case "bulletList":
    case "orderedList": return !isEmptyParagraph(node.firstChild!.firstChild!) && (node.type.name === "bulletList" || node.attrs.start === 1);
    case "rawBlock": return HTML_INTERRUPTS.test(node.attrs.source);
    case "table": return direct;
    default: return false;
  }
}

// markdown-it's HTML block kinds 1 to 6, the ones that may interrupt a paragraph; 6 and 7 run to a blank line.
const HTML_CLOSED = /^ {0,3}(<(script|pre|style|textarea)(\s|>|$)|<!--|<\?|<![A-Za-z]|<!\[CDATA\[)/i;
const HTML_INTERRUPTS = new RegExp(HTML_CLOSED.source + "|^ {0,3}</?(" + blockNames.join("|") + ")(\\s|/?>|$)", "i");
// Link reference definitions, kept as a raw block: closed at their own end.
const DEFINITION = /^ {0,3}\[/;

/** How `node` ends: in a paragraph (directly, or lazily inside a container), in an HTML block, or closed. */
function openEnd(node: Node): "direct" | "lazy" | "html" | null {
  switch (node.type.name) {
    case "paragraph": return isEmptyParagraph(node) ? null : "direct";
    case "table": return "direct";
    case "rawBlock": return HTML_CLOSED.test(node.attrs.source) || DEFINITION.test(node.attrs.source) ? null : "html";
    case "bulletList":
    case "orderedList":
    case "blockquote":
    case "callout": {
      let last: Node | null = node.lastChild;
      if (last && (node.type.name === "bulletList" || node.type.name === "orderedList")) last = last.lastChild;
      return last && openEnd(last) ? "lazy" : null;
    }
    default: return null;
  }
}

/** A paragraph markdown cannot hold: nothing in it but whitespace and line breaks. It is not written. */
export function isEmptyParagraph(node: Node): boolean {
  if (node.type.name !== "paragraph") return false;
  let empty = true;
  // Spaces and tabs only, as markdown counts blank: a no-break space is content.
  node.forEach((n) => { if (empty && !(n.isText ? /^[ \t]*$/.test(n.text!) : n.type.name === "softBreak" || n.type.name === "hardBreak")) empty = false; });
  return empty;
}

// ---------------------------------------------------------------------------------------------
// Blocks

// The doc's link reference definitions, for checking a textblock that uses one: set while a doc is written.
let env: object = {};

export function serializeDoc(doc: Node): string {
  env = {};
  doc.descendants((n) => { if (n.type.name === "rawBlock" && DEFINITION.test(n.attrs.source)) markdownIt.parse(n.attrs.source, env); });
  const lines = sequence(doc, "doc", false);
  if (lines.length === 0) return "";
  // A doc opening with a `---` rule and holding another `---` line would be read as frontmatter.
  if (doc.firstChild!.type.name !== "frontmatter" && lines[0]!.trimEnd() === "---" && lines.slice(1).some((l) => /^(---|\.\.\.)$/.test(l.trimEnd())))
    lines[0] = "***";
  // The ending is the last written block's: an empty paragraph after it (Enter pressed at the end) changes nothing.
  let last = doc.lastChild!;
  for (let i = doc.childCount - 1; i >= 0 && isEmptyParagraph(last); i--) last = doc.child(i);
  return lines.map((l) => (l.startsWith(WHOLE) ? l.slice(1) : l)).join("\n") + (last.attrs.end ?? "\n");
}

/** Marks a line written whole, prefixes and all, that no container may prefix again. */
const WHOLE = "\u0000";

/** Prefixes each line a container owns; blank lines take `blank`. */
function prefixed(lines: string[], prefix: string, blank = ""): string[] {
  return lines.map((l) => (l.startsWith(WHOLE) ? l : l === "" ? blank : prefix + l));
}

/** A container's children as lines, blank lines between them. `lead` is a line the first child follows. */
function sequence(parent: Node, context: GapContext, loose: boolean, lead: Node | null = null): string[] {
  const out: string[] = [];
  let prev: Node | null = null;
  let prevMarker: string | null = null;
  parent.forEach((node) => {
    if (isEmptyParagraph(node)) return;
    let gap = node.attrs.gap ?? canonicalGap(context, prev, node, loose);
    const before = prev ?? lead;
    if (before && gap === 0 && context !== "list" && !canFollowDirectly(before, node)) gap = 1;
    for (let i = 0; i < gap; i++) out.push("");
    // Two lists of one kind in a row would be read as one list: the second takes the other marker.
    let marker: string | null = null;
    if (node.type.name === "bulletList" || node.type.name === "orderedList") {
      const own: string = node.attrs.marker ?? (node.type.name === "bulletList" ? "-" : ".");
      marker = prev?.type === node.type && prevMarker === own ? OTHER_MARKER[own]! : own;
    }
    let lines = blockLines(node, marker, prev);
    const indent: number | null = node.attrs.indent;
    if (indent) {
      const pad = " ".repeat(indent);
      lines = node.type.name === "paragraph" ? [pad + lines[0], ...lines.slice(1)] : prefixed(lines, pad);
    }
    out.push(...lines);
    prev = node;
    prevMarker = marker;
  });
  return out;
}

const OTHER_MARKER: Record<string, string> = { "-": "*", "*": "-", "+": "-", ".": ")", ")": "." };

function blockLines(node: Node, marker: string | null, prev: Node | null): string[] {
  switch (node.type.name) {
    case "paragraph": {
      const lines = inlineMarkdown(node).split("\n");
      // Lazy lines stand only while the text does: inlineMarkdown returned the source exactly then.
      if (node.attrs.lazy && node.attrs.md === lines.join("\n"))
        for (const [i, whole] of node.attrs.lazy as [number, string][]) lines[i] = WHOLE + whole;
      return lines;
    }
    case "heading": return headingLines(node);
    case "blockquote": return quoted(sequence(node, "blockquote", false));
    case "callout": {
      const head = node.attrs.marker ?? `[!${node.attrs.kind}]`;
      return quoted([head, ...sequence(node, "callout", false, node.type.schema.nodes.paragraph!.create())]);
    }
    case "bulletList":
    case "orderedList": return listLines(node, marker!);
    case "codeBlock": return codeLines(node, prev);
    case "horizontalRule": return [node.attrs.markup ?? "---"];
    case "table": return tableLines(node);
    case "rawBlock":
    case "frontmatter": return node.attrs.source.split("\n");
    default: throw new Error(`markdown: cannot write a ${node.type.name}`);
  }
}

function quoted(lines: string[]): string[] {
  return prefixed(lines.length ? lines : [""], "> ", ">");
}

function headingLines(node: Node): string[] {
  const level: number = node.attrs.level;
  const setext: string | null = node.attrs.setext;
  const text = inlineMarkdown(node);
  if (setext && text && level === (setext.trimStart()[0] === "=" ? 1 : 2)) return [...text.split("\n"), setext];
  return ["#".repeat(level) + (text ? " " + text : "")];
}

function codeLines(node: Node, prev: Node | null): string[] {
  const text = node.textContent;
  const lines = text ? text.split("\n") : [];
  // Indented code goes on indenting a list or indented code above it, at any distance: fence it there.
  const absorbs = prev && (prev.type.name === "bulletList" || prev.type.name === "orderedList" || (prev.type.name === "codeBlock" && prev.attrs.fence === ""));
  if (node.attrs.fence === "" && text.trim() && !absorbs) return lines.map((l) => (l ? "    " + l : ""));
  const language: string = node.attrs.language ?? "";
  // The fence must be longer than any run of its character that starts a line of the code.
  const raw: string | null = node.attrs.fence || null;
  const char = raw?.trimStart()[0] === "~" ? "~" : "`";
  let length = Math.max(3, raw ? /^ *([`~]+)/.exec(raw)![1]!.length : 3);
  for (const line of lines) {
    const run = new RegExp(`^ {0,3}(\\${char}+)\\s*$`).exec(line)?.[1]?.length ?? 0;
    if (run >= length) length = run + 1;
  }
  const fence = char.repeat(length);
  const open = raw && /^ *([`~]+)/.exec(raw)![1] === fence && raw.slice(raw.indexOf(fence) + fence.length).trim() === language ? raw : fence + language;
  const rawClose: string | null = node.attrs.close;
  const close = rawClose != null && rawClose.trim().startsWith(fence) && new RegExp(`^ *\\${char}+ *$`).test(rawClose) ? rawClose : fence;
  return [open, ...lines, close];
}

function listLines(list: Node, marker: string): string[] {
  const ordered = list.type.name === "orderedList";
  const loose = !!list.attrs.loose;
  const out: string[] = [];
  list.forEach((item, _offset, index) => {
    const gap = index === 0 ? 0 : item.attrs.gap ?? (loose ? 1 : 0);
    for (let i = 0; i < gap; i++) out.push("");
    let bullet = marker;
    if (ordered) {
      const num: string | null = item.attrs.num;
      const start: number = list.attrs.start;
      bullet = (num != null && (index > 0 || Number(num) === start) ? num : String(start + index)) + marker;
    }
    const lines = itemLines(item, bullet, loose);
    out.push(...(item.attrs.indent ? prefixed(lines, " ".repeat(item.attrs.indent)) : lines));
  });
  return out;
}

function itemLines(item: Node, bullet: string, loose: boolean): string[] {
  const pad = " ".repeat(item.attrs.pad ?? 1);
  const indent = " ".repeat(bullet.length + pad.length);
  const task = item.type.name === "taskItem" ? `[${item.attrs.checked ? "x" : " "}]` : null;
  const body = sequence(item, "item", loose);
  const rest = (lines: string[]) => prefixed(lines, indent);
  // A to-do whose first line is empty keeps its box alone on the marker line.
  if (task && (isEmptyParagraph(item.firstChild!) || body.length === 0)) return [bullet + pad + task, ...rest(body)];
  if (body.length === 0 || body[0] === "") return [bullet, ...rest(body.slice(1))];
  return [bullet + pad + (task ? task + " " : "") + body[0], ...rest(body.slice(1))];
}

// ---------------------------------------------------------------------------------------------
// Tables

export function cellAlign(style: string | null): "left" | "center" | "right" | null {
  const m = /text-align:\s*(left|center|right)/.exec(style ?? "");
  return (m?.[1] as "left" | "center" | "right" | undefined) ?? null;
}

export function tableDelimiter(aligns: readonly (string | null)[]): string {
  const cell = (a: string | null) => (a === "left" ? ":---" : a === "right" ? "---:" : a === "center" ? ":---:" : "---");
  return "| " + aligns.map(cell).join(" | ") + " |";
}

/** markdown-it's split of a table line into cells: unescaped pipes, `\|` unescaped, edge pipes dropped. */
function splitRow(line: string): string[] {
  const cells: string[] = [];
  let current = "", last = 0, escaped = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "|") {
      if (!escaped) { cells.push(current + line.slice(last, i)); current = ""; last = i + 1; }
      else { current += line.slice(last, i - 1); last = i; }
    }
    escaped = line[i] === "\\";
  }
  cells.push(current + line.slice(last));
  if (cells.length && cells[0]!.trim() === "") cells.shift();
  if (cells.length && cells[cells.length - 1]!.trim() === "") cells.pop();
  return cells.map((c) => c.trim());
}

function delimiterAligns(line: string): (string | null)[] | null {
  const aligns: (string | null)[] = [];
  for (const cell of splitRow(line.trim())) {
    if (!/^:?-+:?$/.test(cell)) return null;
    aligns.push(cell.startsWith(":") ? (cell.endsWith(":") ? "center" : "left") : cell.endsWith(":") ? "right" : null);
  }
  return aligns;
}

function tableLines(table: Node): string[] {
  const header = table.firstChild!;
  const aligns: (string | null)[] = [];
  header.forEach((cell) => aligns.push(cell.attrs.align ?? null));
  const raw: string | null = table.attrs.delim;
  const rawAligns = raw ? delimiterAligns(raw) : null;
  const delimiter = rawAligns && rawAligns.join() === aligns.join() ? raw! : tableDelimiter(aligns);
  const lines: string[] = [];
  table.forEach((row, _offset, index) => {
    lines.push(rowLine(row));
    if (index === 0) lines.push(delimiter);
  });
  return lines;
}

function rowLine(row: Node): string {
  const raw: string | null = row.attrs.md;
  if (raw != null) {
    const cells = splitRow(raw.trim());
    let same = true;
    row.forEach((cell, _offset, i) => { if (same) same = sameInline(parseInline(cell.type.schema, cells[i] ?? "", env), cell.content); });
    if (same) return raw;
  }
  const cells: string[] = [];
  row.forEach((cell) => cells.push(canonicalInline(cell, true)));
  return "| " + cells.join(" | ") + " |";
}

/** The canonical line for a row as parsed, unchecked: what a source row is compared with. */
export function serializeTableRow(row: Node): string {
  const cells: string[] = [];
  row.forEach((cell) => cells.push(writeInline(nodesOf(cell.content), { table: true, all: false })));
  return "| " + cells.join(" | ") + " |";
}

// ---------------------------------------------------------------------------------------------
// Inline content

interface InlineOptions { table: boolean; all: boolean }

/** The canonical inline markdown for a textblock's content as parsed, unchecked. */
export function serializeInline(node: Node): string {
  return writeInline(nodesOf(node.content), { table: false, all: false });
}

// Nodes are immutable and an edit shares every untouched one, so a block once written is not checked again.
const written = new WeakMap<Node, string>();

/** A textblock's inline markdown: its source when that still holds, else the canonical form, checked. */
function inlineMarkdown(node: Node): string {
  const cacheable = Object.keys(env).length === 0;
  const cached = cacheable ? written.get(node) : undefined;
  if (cached !== undefined) return cached;
  const raw: string | null = node.attrs.md;
  const md = raw != null && sameInline(parseInline(node.type.schema, raw, env), node.content) ? raw : canonicalInline(node, false);
  if (cacheable) written.set(node, md);
  return md;
}

function canonicalInline(node: Node, table: boolean): string {
  const atx = node.type.name === "heading" && !node.attrs.setext;
  const content = Fragment.fromArray(normalizeInline(node, atx));
  const reparse = (md: string) => parseInline(node.type.schema, table ? md.replace(/\\\|/g, "|") : md, env);
  const plain = writeInline(nodesOf(content), { table, all: false });
  if (sameInline(reparse(plain), content)) return plain;
  const escaped = writeInline(nodesOf(content), { table, all: true });
  return sameInline(reparse(escaped), content) ? escaped : plain;
}

function sameInline(nodes: Node[], content: Fragment): boolean {
  return Fragment.fromArray(nodes).eq(content);
}

function nodesOf(fragment: Fragment): Node[] {
  const nodes: Node[] = [];
  fragment.forEach((n) => nodes.push(n));
  return nodes;
}

const isBreak = (n: Node | undefined) => n?.type.name === "softBreak" || n?.type.name === "hardBreak";
const isCode = (n: Node) => n.marks.some((m) => m.type.name === "code");
const EXPELLED = new Set(["bold", "italic", "strike"]);

/** The content as markdown can hold it (see the header): what the canonical form is checked against. */
function normalizeInline(node: Node, atx: boolean): Node[] {
  const schema = node.type.schema;
  let nodes = nodesOf(node.content).map((n) => {
    if (atx && n.type.name === "softBreak") return schema.text(" ", n.marks);
    if (n.type.name === "image" && n.attrs.src) return n.type.create({ ...n.attrs, src: markdownIt.normalizeLink(n.attrs.src) }, null, n.marks);
    // A mention is a link already: it cannot sit in another, code cannot hold it, and its name holds no bracket.
    if (n.type.name === "mention") {
      const email = markdownIt.normalizeLink(mentionHref(n.attrs.email)).slice(mentionHref("").length);
      const name = holdableName(n.attrs.name) || email.slice(0, 120);
      return n.type.create({ name, email }, null, n.marks.filter((m) => m.type.name !== "link" && m.type.name !== "code"));
    }
    const link = n.marks.find((m) => m.type.name === "link");
    if (link?.attrs.href) return n.mark(link.type.create({ ...link.attrs, href: markdownIt.normalizeLink(link.attrs.href) }).addToSet(n.marks));
    return n;
  });
  for (let changed = true; changed;) {
    changed = false;
    const next: Node[] = [];
    nodes.forEach((n, i) => {
      if (n.isText && !isCode(n)) {
        let text = n.text!;
        if (i === 0 || isBreak(nodes[i - 1])) text = text.replace(/^[ \t]+/, "");
        if (i === nodes.length - 1 || isBreak(nodes[i + 1])) text = text.replace(/[ \t]+$/, "");
        if (text !== n.text) changed = true;
        if (text) next.push(schema.text(text, n.marks));
        return;
      }
      if (isBreak(n)) {
        const last = next[next.length - 1];
        if (!last) { changed = true; return; }
        if (isBreak(last)) {
          changed = true;
          if (n.type.name === "hardBreak") next[next.length - 1] = n;
          return;
        }
      }
      next.push(n);
    });
    while (next.length && isBreak(next[next.length - 1])) { next.pop(); changed = true; }
    nodes = next;
  }
  // Whitespace just inside an emphasis or strike would stop it opening or closing: move it outside.
  const out: Node[] = [];
  nodes.forEach((n, i) => {
    if (!n.isText || isCode(n)) { out.push(n); return; }
    const opening = n.marks.filter((m) => EXPELLED.has(m.type.name) && !(i > 0 && m.isInSet(nodes[i - 1]!.marks)));
    const closing = n.marks.filter((m) => EXPELLED.has(m.type.name) && !(i < nodes.length - 1 && m.isInSet(nodes[i + 1]!.marks)));
    const [, lead, body, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(n.text!)!;
    const without = (gone: Mark[]) => n.marks.filter((m) => !gone.includes(m));
    if (lead && opening.length) out.push(schema.text(lead, without(opening)));
    else if (lead) out.push(schema.text(lead, n.marks));
    if (body) out.push(schema.text(body!, n.marks));
    if (trail && closing.length) out.push(schema.text(trail, without(closing)));
    else if (trail) out.push(schema.text(trail, n.marks));
  });
  return nodesOf(Fragment.fromArray(out));
}

const PUNCTUATION = /[!-/:-@[-`{-~]/;
const isSpace = (c: string) => c === "" || /\s/.test(c);
const isWord = (c: string) => /[\p{L}\p{N}]/u.test(c);

/** Writes inline nodes as markdown; `all` escapes every punctuation character in text. */
function writeInline(nodes: Node[], o: InlineOptions): string {
  let out = "";
  const open: Mark[] = [];
  const closeTo = (keep: number) => {
    while (open.length > keep) {
      const mark = open.pop()!;
      out += mark.type.name === "link" ? linkClose(mark) : DELIMITERS[mark.type.name]!;
    }
  };
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    const marks = node.marks.filter((m) => m.type.name !== "code");
    let keep = 0;
    while (keep < open.length && open[keep]!.isInSet(marks)) keep++;
    closeTo(keep);
    let bareLink = false;
    for (const mark of marks) {
      if (mark.isInSet(open)) continue;
      if (mark.type.name === "link") {
        bareLink = isBareLink(nodes, i, mark);
        out += bareLink ? "" : "[";
      } else out += DELIMITERS[mark.type.name]!;
      open.push(bareLink && mark.type.name === "link" ? mark.type.create({ ...mark.attrs, title: BARE }) : mark);
    }
    if (node.isText) {
      if (isCode(node)) out += codeSpan(node.text!, o.table);
      else if (open.some((m) => m.attrs.title === BARE)) out += node.text!;
      else out += escapeText(node.text!, out, o, i === nodes.length - 1);
    } else {
      switch (node.type.name) {
        case "softBreak": out += "\n"; break;
        case "hardBreak": out += "\\\n"; break;
        case "image": {
          const alt = escapeText(node.attrs.alt ?? "", out + "![", o);
          out += `![${alt}](${destination(node.attrs.src ?? "")}${title(node.attrs.title)})${imageSizeMarkdown(node.attrs.size)}`;
          break;
        }
        case "pageLink": out += `[[${node.attrs.target}${node.attrs.label != null ? (o.table ? "\\|" : "|") + node.attrs.label : ""}]]`; break;
        case "mention": out += `[${escapeText(`@${node.attrs.name}`, out + "[", o)}](${destination(mentionHref(node.attrs.email))})`; break;
        case "rawInline": out += node.attrs.source; break;
        default: throw new Error(`markdown: cannot write an inline ${node.type.name}`);
      }
    }
  }
  closeTo(0);
  return out;
}

const DELIMITERS: Record<string, string> = { bold: "**", italic: "*", strike: "~~" };
const BARE = "\u0000bare";

function linkClose(mark: Mark): string {
  if (mark.attrs.title === BARE) return "";
  return `](${destination(mark.attrs.href ?? "")}${title(mark.attrs.title)})`;
}

/** A link written as its own URL (GFM's autolink): one text node whose text is the address. */
function isBareLink(nodes: Node[], i: number, mark: Mark): boolean {
  const node = nodes[i]!;
  if (!node.isText || isCode(node) || (nodes[i + 1] && mark.isInSet(nodes[i + 1]!.marks))) return false;
  const text = node.text!;
  const href: string = mark.attrs.href ?? "";
  if (!(text === href || "mailto:" + text === href) || mark.attrs.title) return false;
  return /^(https?:\/\/|mailto:)[^\s<>]*[^\s<>?!.,:;*_~'")]$/.test(href);
}

function destination(url: string): string {
  return url === "" || /[\s<>()\\]/.test(url) ? "<" + url.replace(/[<>\\]/g, "\\$&") + ">" : url;
}

function title(t: string | null): string {
  return t ? ` "${t.replace(/["\\]/g, "\\$&")}"` : "";
}

function codeSpan(text: string, table: boolean): string {
  const runs = new Set((text.match(/`+/g) ?? []).map((r) => r.length));
  let n = 1;
  while (runs.has(n)) n++;
  const fence = "`".repeat(n);
  const pad = /^`|`$/.test(text) || (/^ /.test(text) && / $/.test(text) && /[^ ]/.test(text)) ? " " : "";
  const body = pad + text + pad;
  return fence + (table ? body.replace(/\|/g, "\\|") : body) + fence;
}

const LINE_START: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^#{1,6}(?=[ \t]|$)/, (m) => "\\" + m[0]],
  [/^>/, () => "\\>"],
  [/^(?:[-*_][ \t]*){3,}$/, (m) => "\\" + m[0]],
  [/^[-+*](?=[ \t]|$)/, (m) => "\\" + m[0]],
  [/^(\d{1,9})([.)])(?=[ \t]|$)/, (m) => m[1] + "\\" + m[2]],
  [/^=+[ \t]*$/, (m) => "\\" + m[0]],
  [/^(?:`{3,}|~{3,})/, (m) => "\\" + m[0]],
];

/** `last`: nothing follows this text in the block, so what an unknown next character might start cannot happen. */
function escapeText(text: string, before: string, o: InlineOptions, last = false): string {
  if (o.all) return text.replace(/[!-/:-@[-`{-~]/g, (c) => (c === "|" && !o.table ? c : "\\" + c)).replace(/^\\?\|/, (c) => c);
  let prefix = "";
  let rest = text;
  if (before === "" || before.endsWith("\n")) {
    for (const [re, write] of LINE_START) {
      const m = re.exec(rest);
      if (m) { prefix = write(m); rest = rest.slice(m[0].length); break; }
    }
  }
  const prior = (before + prefix).slice(-1);
  let out = "";
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i]!;
    const prev = i === 0 ? prior : rest[i - 1]!;
    const next = rest[i + 1] ?? "";
    const end = next === "" && last;
    const after = rest.slice(i + 1);
    let escape = false;
    switch (c) {
      case "\\": escape = (next === "" && !last) || PUNCTUATION.test(next); break;
      case "`": escape = true; break;
      case "*": escape = !(isSpace(prev) && next !== "" && isSpace(next)); break;
      case "_": escape = !((isWord(prev) && isWord(next)) || (isSpace(prev) && next !== "" && isSpace(next))); break;
      case "~": escape = prev === "~" || next === "~" || (next === "" && !end); break;
      case "[": escape = next === "[" || (next === "" && !end) || /^[^\]]*\](?:[([:]|$)/.test(after); break;
      case "!": escape = next === "[" || (next === "" && !end); break;
      case "<": escape = (next === "" && !end) || /[A-Za-z/!?]/.test(next); break;
      case "&": escape = /^&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[A-Za-z][A-Za-z\d]{1,31});/.test(rest.slice(i)); break;
      case "|": escape = o.table; break;
      case "#": escape = /^#*[ \t]*$/.test(after) && isSpace(prev); break;
    }
    out += escape ? "\\" + c : c;
  }
  return prefix + out;
}
