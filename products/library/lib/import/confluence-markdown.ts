/**
 * Confluence's pages as markdown (design §18 phase 5): the HTML export's rendered pages, and the XML
 * export's storage format (XHTML with Confluence's `ac:` and `ri:` elements), read with parse5, the HTML
 * standard's own parser. Only markdown comes out: nothing in a page is run, fetched or followed, and the
 * text is data, never an instruction.
 *
 * - **What markdown holds is kept as itself:** headings, paragraphs, bold, italic, struck and code text,
 *   links, images, nested lists, task lists, tables (each cell's blocks joined on one line, as a table
 *   cell holds only one), code blocks with their language, quotes and rules.
 * - **Panels become callouts** (`> [!NOTE]`, which the editor draws as one): info is a note, tip a tip,
 *   note a warning, warning a caution, and a plain panel a note, each with its title first in bold. An
 *   expand is its title in bold and then what it holds; a status is its text in bold; an emoticon is its
 *   emoji (or its name); a mention is the person's name after `@`.
 * - **A macro Library cannot draw is never dropped** (a table of contents, a list of children, a page
 *   included from elsewhere, a diagram, any macro this does not know): a note in a callout names it, and
 *   whatever text it had follows inside the callout. A macro whose body is code (an HTML or a markdown
 *   macro) keeps that body as a code block, never as markup. Each one kept so is counted by name.
 * - **Links between pages are paths** the importer resolves (`lib/import/tree.ts`): the HTML export's own
 *   file names, and in storage format whatever the caller's `pageLink` and `attachment` answer.
 */
import { parseFragment, type DefaultTreeAdapterTypes as T } from "parse5";

type Node = T.Node;
type Element = T.Element;

export interface MarkdownContext {
  /** Storage format: the path a link to the page titled `title` (in the space `spaceKey`, or this one) is written to, or null to keep its text. */
  pageLink?: (title: string, spaceKey: string | null) => string | null;
  /** Storage format: the path of an attachment by its file name (on the page titled `onPage`, or this one), or null when there is none. */
  attachment?: (filename: string, onPage: string | null) => string | null;
  /** Storage format: a mentioned person's name, from what the mention names them by. */
  user?: (ref: { accountId: string | null; userKey: string | null; username: string | null }) => string | null;
  /** The HTML export: the path an `href` (or an image's `src`) is written as, or null to keep it as it is. */
  href?: (href: string) => string | null;
  /** Macros kept as text, counted by name. */
  macros: Record<string, number>;
  /** Every image source written, as written. */
  images?: Set<string>;
}

interface Run {
  ctx: MarkdownContext;
  /** Inside a table's cell: one line only. */
  cell: boolean;
}

// ---------------------------------------------------------------------------------------------
// Reading the tree

const isEl = (n: Node): n is Element => "tagName" in n;
const isText = (n: Node): n is T.TextNode => n.nodeName === "#text";
const attr = (el: Element, name: string): string | null => el.attrs.find((a) => a.name === name)?.value ?? null;
const classes = (el: Element) => (attr(el, "class") ?? "").split(/\s+/).filter(Boolean);
const hasClass = (el: Element, c: string) => classes(el).includes(c);
const kids = (el: Element) => el.childNodes.filter(isEl);
const child = (el: Element, tag: string) => kids(el).find((c) => c.tagName === tag) ?? null;

/** Every element under `el` (itself included) that `test` accepts, in document order. */
export function findAll(root: Node, test: (el: Element) => boolean): Element[] {
  const out: Element[] = [];
  const visit = (n: Node) => {
    if (isEl(n)) {
      if (test(n)) out.push(n);
      for (const c of n.childNodes) visit(c);
    } else if ("childNodes" in n) for (const c of (n as T.ParentNode).childNodes) visit(c);
    if (n.nodeName === "template") for (const c of (n as T.Template).content.childNodes) visit(c);
  };
  visit(root);
  return out;
}

/** An element's text as written (no whitespace folded), its descendants' in order. */
export function rawText(n: Node): string {
  if (isText(n)) return n.value;
  if (n.nodeName === "#comment") return "";
  return "childNodes" in n ? (n as T.ParentNode).childNodes.map(rawText).join("") : "";
}

/** An element's text with runs of white space read as one space, trimmed. */
export const plainText = (n: Node) => rawText(n).replace(/\s+/g, " ").trim();

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/**
 * Storage format made HTML a parser reads as Confluence meant it: a CDATA section's text escaped (HTML
 * reads CDATA as a comment), and an element written self-closing (`<ri:page …/>`, `<ac:emoticon …/>`,
 * `<time …/>`), which HTML only allows for its void elements, given its end tag.
 */
export function prepareStorage(xhtml: string): string {
  const escaped = xhtml.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, body: string) => body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"));
  return escaped.replace(/<([A-Za-z][\w:.-]*)((?:\s+[^\s/>=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/>/g, (whole, tag: string, attrs: string) =>
    VOID.has(tag.toLowerCase()) ? whole : `<${tag}${attrs}></${tag}>`,
  );
}

// ---------------------------------------------------------------------------------------------
// Writing markdown

/** Text as markdown shows it literally: the characters that would start markup escaped. */
export function escapeText(s: string): string {
  let out = s.replace(/[\\`*[\]<|~]/g, "\\$&").replace(/&(?=#?[A-Za-z0-9]+;)/g, "\\&");
  // An underscore inside a word starts nothing (CommonMark); one at a word's edge might.
  out = out.replace(/_/g, (m, at: number) => (/[\p{L}\p{N}]/u.test(out[at - 1] ?? "") && /[\p{L}\p{N}]/u.test(out[at + 1] ?? "") ? m : "\\_"));
  return out;
}

/** A block's opening that would read as markup (a heading, a quote, a list, a rule) escaped. */
export function escapeLeading(s: string): string {
  if (/^#{1,6}(\s|$)/.test(s) || /^>/.test(s) || /^[-+](\s|$)/.test(s) || /^=+\s*$/.test(s)) return `\\${s}`;
  const n = /^(\d{1,9})([.)])(\s|$)/.exec(s);
  return n ? `${n[1]}\\${s.slice(n[1]!.length)}` : s;
}

/** A link destination markdown reads whole: spaces and brackets percent-encoded. */
const destination = (href: string) => href.replace(/[ ()<>|]/g, (c) => encodeURIComponent(c));

/** Code as an inline span: fenced by more backticks than it holds. */
function codeSpan(text: string): string {
  const t = text.replace(/\s+/g, " ");
  if (!t.trim()) return "";
  const longest = Math.max(0, ...[...t.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  const pad = t.startsWith("`") || t.endsWith("`") ? " " : "";
  return `${fence}${pad}${t}${pad}${fence}`;
}

/** A fenced code block, its fence longer than any run of backticks in it. */
export function codeBlock(code: string, language: string | null): string {
  const body = code.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  const longest = Math.max(0, ...[...body.matchAll(/^`+/gm)].map((m) => m[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  const lang = (language ?? "").trim().split(/\s+/)[0]?.replace(/[^\w+#.-]/g, "") ?? "";
  return `${fence}${lang}\n${body}\n${fence}`;
}

const quote = (text: string) => text.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");

/** A callout the editor reads (`> [!NOTE]`), with a bold title first when there is one. */
export function callout(kind: "note" | "tip" | "important" | "warning" | "caution", title: string | null, body: string[]): string {
  const blocks = [...(title?.trim() ? [`**${escapeText(title.trim())}**`] : []), ...body.filter((b) => b.trim())];
  return quote([`[!${kind.toUpperCase()}]`, ...(blocks.length ? ["", blocks.join("\n\n")] : ["", "\u00a0"])].join("\n"));
}

/** The note a macro Library cannot draw leaves, with whatever text it had inside. */
function macroNote(name: string, body: string[], r: Run): string {
  r.ctx.macros[name] = (r.ctx.macros[name] ?? 0) + 1;
  const had = body.filter((b) => b.trim());
  const words = `Confluence's "${escapeText(name)}" macro could not be shown in Library.${had.length ? " Its text is below." : ""}`;
  return callout("note", null, [words, ...had]);
}

/** The inline form of that note, for a macro in the middle of a sentence. */
function inlineMacroNote(name: string, text: string, r: Run): string {
  r.ctx.macros[name] = (r.ctx.macros[name] ?? 0) + 1;
  return `${text ? `${text} ` : ""}*(Confluence's "${escapeText(name)}" macro could not be shown in Library.)*`;
}

const PANELS: Record<string, "note" | "tip" | "warning" | "caution"> = { info: "note", tip: "tip", note: "warning", warning: "caution", panel: "note" };

/** Macros whose body is ordinary content: drawn as what they hold. */
const CONTAINERS = new Set(["excerpt", "section", "column", "details", "div", "span", "center", "layout"]);

// ---------------------------------------------------------------------------------------------
// Blocks

const BLOCK_TAGS = new Set([
  "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "table", "thead", "tbody", "tfoot", "tr", "pre", "blockquote", "hr",
  "section", "article", "header", "footer", "main", "aside", "nav", "figure", "figcaption", "dl", "dt", "dd", "center", "form", "fieldset",
  "ac:layout", "ac:layout-section", "ac:layout-cell", "ac:rich-text-body", "ac:task-list", "ac:adf-extension", "ac:adf-node", "ac:adf-content", "ac:adf-fallback",
]);
const INLINE_MACROS = new Set(["status", "anchor", "jira", "emoticon"]);

function isBlock(el: Element): boolean {
  if (BLOCK_TAGS.has(el.tagName)) return true;
  if (NOT_TEXT.has(el.tagName)) return false;
  if (el.tagName === "ac:structured-macro" || el.tagName === "ac:macro") return !INLINE_MACROS.has(attr(el, "ac:name") ?? "");
  return false;
}

/** The blocks a run of nodes makes: block elements each as theirs, and the inline nodes between them as paragraphs. */
function blocks(nodes: Node[], r: Run): string[] {
  const out: string[] = [];
  let run: Node[] = [];
  const flush = () => {
    const text = paragraphText(run, r);
    if (text) out.push(escapeLeading(text));
    run = [];
  };
  for (const n of nodes) {
    if (isEl(n) && isBlock(n)) {
      flush();
      out.push(...block(n, r).filter((b) => b.trim()));
    } else run.push(n);
  }
  flush();
  return out;
}

/** A paragraph's inline markdown, without the breaks and spaces at its ends. */
function paragraphText(nodes: Node[], r: Run): string {
  return inline(nodes, r)
    .replace(/^(?:\s|\\\n)+/, "")
    .replace(/(?:\s|\\\n|\\)+$/, "")
    .trim();
}

function block(el: Element, r: Run): string[] {
  const tag = el.tagName;
  if (/^h[1-6]$/.test(tag)) {
    const text = paragraphText(el.childNodes, r);
    return text ? [`${"#".repeat(Number(tag[1]))} ${text}`] : [];
  }
  switch (tag) {
    case "p": {
      const text = paragraphText(el.childNodes, r);
      return text ? [escapeLeading(text)] : [];
    }
    case "ul":
    case "ol":
      return [list(el, r)];
    case "table":
      return [table(el, r)];
    case "pre":
      return [codeBlock(rawText(el), brush(el))];
    case "blockquote":
      return [quote(blocks(el.childNodes, r).join("\n\n"))];
    case "hr":
      return ["---"];
    case "dt":
      return [`**${paragraphText(el.childNodes, r)}**`];
    case "ac:task-list":
      return [taskList(el, r)];
    case "ac:structured-macro":
    case "ac:macro":
      return storageMacro(el, r);
    case "ac:adf-extension": {
      const fallback = findAll(el, (e) => e.tagName === "ac:adf-fallback")[0];
      return fallback ? blocks(fallback.childNodes, r) : [macroNote(attr(findAll(el, (e) => e.tagName === "ac:adf-node")[0] ?? el, "type") ?? "extension", [], r)];
    }
    case "div":
    case "span":
      return htmlDiv(el, r);
    default:
      return blocks(el.childNodes, r);
  }
}

/** A code block's language from the HTML export's highlighter settings (`brush: java; gutter: false`) or a `language-x` class. */
function brush(el: Element): string | null {
  const params = attr(el, "data-syntaxhighlighter-params");
  const m = params && /brush:\s*([\w+#.-]+)/.exec(params);
  if (m) return m[1]!;
  const cls = classes(el).find((c) => c.startsWith("language-"));
  return cls ? cls.slice("language-".length) : null;
}

/** The HTML export's rendered macros and layout, by the classes Confluence gives them. */
function htmlDiv(el: Element, r: Run): string[] {
  const name = attr(el, "data-macro-name");
  if (hasClass(el, "conf-macro") && name && !PANELS[name] && !CONTAINERS.has(name) && !["code", "noformat", "expand", "status", "anchor"].includes(name)) {
    if (name === "jira" && plainText(el)) return blocks(el.childNodes, r);
    return [macroNote(name, blocks(el.childNodes, r), r)];
  }
  if (hasClass(el, "error") && /Unknown macro/i.test(plainText(el))) {
    const m = /Unknown macro:\s*\{?\s*([\w.-]+)/i.exec(plainText(el));
    return [macroNote(m?.[1] ?? "unknown", [], r)];
  }
  if (hasClass(el, "confluence-information-macro")) {
    const kind = classes(el).find((c) => c.startsWith("confluence-information-macro-") && c !== "confluence-information-macro-body" && c !== "confluence-information-macro-icon");
    const which = { "confluence-information-macro-information": "info", "confluence-information-macro-tip": "tip", "confluence-information-macro-note": "note", "confluence-information-macro-warning": "warning" }[kind ?? ""] ?? "info";
    const title = findAll(el, (e) => e.tagName === "p" && hasClass(e, "title"))[0];
    const body = findAll(el, (e) => hasClass(e, "confluence-information-macro-body"))[0];
    return [callout(PANELS[which]!, title ? plainText(title) : null, blocks((body ?? el).childNodes, r))];
  }
  if (hasClass(el, "code") || hasClass(el, "preformatted")) {
    const pre = findAll(el, (e) => e.tagName === "pre")[0];
    if (pre) {
      const header = findAll(el, (e) => hasClass(e, "codeHeader"))[0];
      return [...(header && plainText(header) ? [`**${escapeText(plainText(header))}**`] : []), codeBlock(rawText(pre), brush(pre))];
    }
  }
  if (hasClass(el, "panel") && !hasClass(el, "code")) {
    const header = findAll(el, (e) => hasClass(e, "panelHeader"))[0];
    const content = findAll(el, (e) => hasClass(e, "panelContent"))[0];
    return [callout("note", header ? plainText(header) : null, blocks((content ?? el).childNodes, r))];
  }
  if (hasClass(el, "expand-container")) {
    const title = findAll(el, (e) => hasClass(e, "expand-control-text"))[0];
    const content = findAll(el, (e) => hasClass(e, "expand-content"))[0];
    return [...(title && plainText(title) ? [`**${escapeText(plainText(title))}**`] : []), ...blocks((content ?? el).childNodes, r)];
  }
  if (hasClass(el, "toc-macro") && !insideMacro(el)) return [macroNote("toc", blocks(el.childNodes, r), r)];
  return blocks(el.childNodes, r);
}

/** Whether an element sits inside a macro the HTML export wrapped (`.conf-macro`), which says what it is. */
function insideMacro(el: Element): boolean {
  for (let p = el.parentNode as Element | null; p && "tagName" in p; p = p.parentNode as Element | null) if (hasClass(p, "conf-macro")) return true;
  return false;
}

/** A storage-format macro by its name and parameters. */
function storageMacro(el: Element, r: Run): string[] {
  const name = (attr(el, "ac:name") ?? "unknown").toLowerCase();
  const params = new Map(kids(el).filter((c) => c.tagName === "ac:parameter").map((p) => [(attr(p, "ac:name") ?? "").toLowerCase(), plainText(p)]));
  const rich = child(el, "ac:rich-text-body");
  const plain = child(el, "ac:plain-text-body");
  const body = () => (rich ? blocks(rich.childNodes, r) : plain ? [codeBlock(rawText(plain), null)] : []);
  if (PANELS[name]) return [callout(PANELS[name]!, params.get("title") ?? null, rich ? blocks(rich.childNodes, r) : plain ? [escapeText(plainText(plain))] : [])];
  if (name === "code" || name === "noformat") return [codeBlock(plain ? rawText(plain) : rawText(rich ?? el), params.get("language") ?? null)];
  if (name === "expand") return [`**${escapeText(params.get("title") || "Expand")}**`, ...body()];
  if (CONTAINERS.has(name)) return body();
  if (INLINE_MACROS.has(name)) {
    const text = inlineMacro(el, name, params, r);
    return text ? [text] : [];
  }
  // A macro with no body keeps what it was set to, as readable text.
  const settings = [...params].filter(([k, v]) => k && v).map(([k, v]) => `- ${escapeText(k)}: ${escapeText(v)}`);
  return [macroNote(name, rich || plain ? body() : settings.length ? [settings.join("\n")] : [], r)];
}

function inlineMacro(el: Element, name: string, params: Map<string, string>, r: Run): string {
  if (name === "status") {
    const title = params.get("title") || params.get("colour") || "";
    return title ? `**${escapeText(title)}**` : "";
  }
  if (name === "anchor") return "";
  if (name === "jira") {
    const key = params.get("key");
    return key ? escapeText(key) : inlineMacroNote(name, "", r);
  }
  if (name === "emoticon") return escapeText(params.get("name") ?? "");
  void el;
  return "";
}

// ---------------------------------------------------------------------------------------------
// Lists and tables

const indent = (text: string, by: string) => text.split("\n").map((l) => (l ? by + l : l)).join("\n");

/** One list item: its first block after the marker, the rest indented under it. */
function item(marker: string, content: string[]): string {
  const pad = " ".repeat(marker.length);
  const [first = "", ...rest] = content;
  const head = marker + indent(first, pad).slice(pad.length);
  let out = head.trimEnd();
  for (const b of rest) out += (/^(?:[-+*]|\d+[.)])\s/.test(b) ? "\n" : "\n\n") + indent(b, pad);
  return out;
}

function list(el: Element, r: Run): string {
  const ordered = el.tagName === "ol";
  const tasks = hasClass(el, "inline-task-list");
  let n = Number(attr(el, "start") ?? 1) || 1;
  const lines: string[] = [];
  for (const li of kids(el)) {
    if (li.tagName !== "li") {
      if (li.tagName === "ul" || li.tagName === "ol") lines.push(indent(list(li, r), "  "));
      continue;
    }
    const marker = ordered ? `${n++}. ` : "- ";
    const box = tasks ? (hasClass(li, "checked") ? "[x] " : "[ ] ") : "";
    const content = blocks(li.childNodes, r);
    lines.push(item(marker, content.length ? [box + (content[0] ?? ""), ...content.slice(1)] : [box.trimEnd()]));
  }
  return lines.join("\n");
}

function taskList(el: Element, r: Run): string {
  const lines: string[] = [];
  for (const task of kids(el).filter((c) => c.tagName === "ac:task")) {
    const done = plainText(child(task, "ac:task-status") ?? task) === "complete";
    const body = child(task, "ac:task-body");
    const content = body ? blocks(body.childNodes, r) : [];
    lines.push(item("- ", [`[${done ? "x" : " "}] ${content[0] ?? ""}`.trimEnd(), ...content.slice(1)]));
  }
  return lines.join("\n");
}

function table(el: Element, r: Run): string {
  const rows = findAll(el, (e) => e.tagName === "tr").filter((tr) => closestTable(tr, el));
  const cellRun: Run = { ...r, cell: true };
  const matrix = rows.map((tr) => kids(tr).filter((c) => c.tagName === "td" || c.tagName === "th").map((c) => blocks(c.childNodes, cellRun).join(" ").replace(/\n+/g, " ").trim()));
  const width = Math.max(1, ...matrix.map((row) => row.length));
  const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] || " ").join(" | ")} |`;
  if (!matrix.length) return "";
  return [line(matrix[0]!), `| ${Array.from({ length: width }, () => "---").join(" | ")} |`, ...matrix.slice(1).map(line)].join("\n");
}

/** Whether `tr` belongs to `table` itself, not to a table nested in one of its cells. */
function closestTable(tr: Element, table: Element): boolean {
  let p = tr.parentNode as Element | null;
  while (p && "tagName" in p) {
    if (p.tagName === "table") return p === table;
    p = p.parentNode as Element | null;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Inline

function inline(nodes: Node[], r: Run): string {
  return nodes.map((n) => inlineNode(n, r)).join("");
}

/** Bold, italic or struck text: its spaces outside the markers, nothing when it is empty. */
function wrap(marker: string, el: Element, r: Run): string {
  const inner = inline(el.childNodes, r);
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)!;
  return m[2] ? `${m[1]}${marker}${m[2]}${marker}${m[3]}` : inner;
}

/** What a page holds that is not its text: never written out, never run. */
const NOT_TEXT = new Set(["script", "style", "noscript", "template", "object", "embed", "head", "title", "meta", "link"]);

function inlineNode(n: Node, r: Run): string {
  if (isText(n)) return escapeText(n.value.replace(/\s+/g, " "));
  if (!isEl(n) || NOT_TEXT.has(n.tagName)) return "";
  const el = n;
  switch (el.tagName) {
    case "iframe": {
      const src = attr(el, "src");
      return src && /^https?:\/\//i.test(src) ? `[${escapeText(src)}](${destination(src)})` : "";
    }
    case "br":
      return r.cell ? " " : "\\\n";
    case "strong":
    case "b":
      return wrap("**", el, r);
    case "em":
    case "i":
      return wrap("*", el, r);
    case "s":
    case "del":
    case "strike":
      return wrap("~~", el, r);
    case "code":
    case "tt":
    case "kbd":
      return codeSpan(rawText(el));
    case "a":
      return htmlLink(el, r);
    case "img":
      return htmlImage(el, r);
    case "time":
      return plainText(el) ? inline(el.childNodes, r) : escapeText(attr(el, "datetime") ?? "");
    case "span":
      return htmlSpan(el, r);
    case "ac:link":
      return storageLink(el, r);
    case "ac:image":
      return storageImage(el, r);
    case "ac:emoticon":
      return escapeText(attr(el, "ac:emoji-fallback") ?? (attr(el, "ac:name") ? `:${attr(el, "ac:name")}:` : "")) + inline(el.childNodes, r);
    case "ac:structured-macro":
    case "ac:macro": {
      const name = (attr(el, "ac:name") ?? "unknown").toLowerCase();
      const params = new Map(kids(el).filter((c) => c.tagName === "ac:parameter").map((p) => [(attr(p, "ac:name") ?? "").toLowerCase(), plainText(p)]));
      return inlineMacro(el, name, params, r);
    }
    case "ac:placeholder":
    case "ac:parameter":
    case "ac:task-id":
      return "";
    default:
      if (el.tagName.startsWith("ri:")) return inline(el.childNodes, r);
      if (isBlock(el)) return ` ${blocks(el.childNodes, { ...r, cell: true }).join(" ")} `;
      return inline(el.childNodes, r);
  }
}

function htmlSpan(el: Element, r: Run): string {
  const name = attr(el, "data-macro-name");
  if (hasClass(el, "status-macro") || name === "status") {
    const text = plainText(el);
    return text ? `**${escapeText(text)}**` : "";
  }
  if (hasClass(el, "error") && /Unknown macro/i.test(plainText(el))) {
    const m = /Unknown macro:\s*\{?\s*([\w.-]+)/i.exec(plainText(el));
    return inlineMacroNote(m?.[1] ?? "unknown", "", r);
  }
  if (hasClass(el, "conf-macro") && name && !CONTAINERS.has(name) && !["jira", "anchor", "status"].includes(name)) return inlineMacroNote(name, paragraphText(el.childNodes, r), r);
  return inline(el.childNodes, r);
}

function htmlLink(el: Element, r: Run): string {
  const text = paragraphText(el.childNodes, r);
  if (hasClass(el, "user-mention") || hasClass(el, "confluence-userlink")) return `@${text.replace(/^@/, "")}`;
  const href = attr(el, "href");
  if (!href) return text;
  const to = r.ctx.href?.(href) ?? href;
  if (/^\s*(javascript|data|vbscript):/i.test(to)) return text;
  return `[${text || escapeText(to)}](${destination(to)})`;
}

function htmlImage(el: Element, r: Run): string {
  const src = attr(el, "src") ?? "";
  // Confluence's own chrome: an emoticon is its emoji or name; any other icon is nothing.
  if (hasClass(el, "emoticon") || /(^|\/)images\/icons\//.test(src)) {
    return hasClass(el, "emoticon") || /\/emoticons\//.test(src) ? escapeText(attr(el, "data-emoji-fallback") ?? attr(el, "alt") ?? "") : "";
  }
  if (!src || /^\s*(javascript|data|vbscript):/i.test(src)) return "";
  const to = r.ctx.href?.(src) ?? src;
  r.ctx.images?.add(to);
  const alt = attr(el, "alt") ?? attr(el, "data-linked-resource-default-alias") ?? "";
  return `![${escapeText(alt)}](${destination(to)})`;
}

/** What an `ac:link` shows: its body's text, plain or rich. */
function linkBody(el: Element, r: Run): string {
  const plain = child(el, "ac:plain-text-link-body");
  if (plain) return escapeText(plainText(plain));
  const rich = child(el, "ac:link-body");
  return rich ? paragraphText(rich.childNodes, r) : "";
}

function storageLink(el: Element, r: Run): string {
  const body = linkBody(el, r);
  const page = child(el, "ri:page");
  const file = child(el, "ri:attachment");
  const user = child(el, "ri:user");
  if (user) {
    const name = body || r.ctx.user?.({ accountId: attr(user, "ri:account-id"), userKey: attr(user, "ri:userkey"), username: attr(user, "ri:username") }) || "a Confluence user";
    return `@${body ? name : escapeText(name)}`;
  }
  if (file) {
    const filename = attr(file, "ri:filename") ?? "";
    const on = child(file, "ri:page");
    const to = r.ctx.attachment?.(filename, on ? attr(on, "ri:content-title") : null) ?? null;
    const text = body || escapeText(filename);
    return to ? `[${text}](${destination(to)})` : text;
  }
  if (page) {
    const title = attr(page, "ri:content-title");
    const text = body || escapeText(title ?? "");
    if (!title) return text;
    const to = r.ctx.pageLink?.(title, attr(page, "ri:space-key")) ?? null;
    const anchor = attr(el, "ac:anchor");
    return to ? `[${text}](${destination(to)}${anchor ? `#${encodeURIComponent(anchor)}` : ""})` : text;
  }
  const url = child(el, "ri:url");
  const href = url ? attr(url, "ri:value") : null;
  return href && !/^\s*(javascript|data|vbscript):/i.test(href) ? `[${body || escapeText(href)}](${destination(href)})` : body;
}

function storageImage(el: Element, r: Run): string {
  const alt = attr(el, "ac:alt") ?? attr(el, "ac:title") ?? "";
  const file = child(el, "ri:attachment");
  if (file) {
    const filename = attr(file, "ri:filename") ?? "";
    const on = child(file, "ri:page");
    const to = r.ctx.attachment?.(filename, on ? attr(on, "ri:content-title") : null) ?? null;
    if (!to) return escapeText(alt || filename);
    r.ctx.images?.add(to);
    return `![${escapeText(alt || filename)}](${destination(to)})`;
  }
  const url = child(el, "ri:url");
  const src = url ? attr(url, "ri:value") : null;
  if (!src || /^\s*(javascript|data|vbscript):/i.test(src)) return escapeText(alt);
  r.ctx.images?.add(src);
  return `![${escapeText(alt)}](${destination(src)})`;
}

// ---------------------------------------------------------------------------------------------
// Entry points

const finish = (out: string[]) => {
  const md = out.join("\n\n").trim();
  return md ? `${md}\n` : "";
};

/** A storage-format body (the XML export's) as markdown. */
export function storageToMarkdown(xhtml: string, ctx: MarkdownContext): string {
  const frag = parseFragment(prepareStorage(xhtml));
  return finish(blocks(frag.childNodes, { ctx, cell: false }));
}

/** A rendered page's content (the HTML export's `#main-content`) as markdown. */
export function htmlToMarkdown(content: Element | string, ctx: MarkdownContext): string {
  const nodes = typeof content === "string" ? parseFragment(content).childNodes : content.childNodes;
  return finish(blocks(nodes, { ctx, cell: false }));
}
