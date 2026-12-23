/**
 * The assistant's answer as something safe to draw. The words come from a model that has read mail, forms and
 * pages other people wrote, so this makes a small tree of plain values and nothing else: no HTML (a tag is text),
 * no image (its address is never fetched), and a link only to a page of this suite, rebuilt from its parts so
 * nothing can ride along in it.
 */
import type { AppId } from "../../shared/src/contracts/events.ts";
import { recordAt, recordPath } from "../../shared/src/apps/records.ts";
import { SUITE_PAGES } from "../../shared/src/apps/pages.ts";
import { safeHref } from "./palette-text.ts";

export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong" | "em"; children: Inline[] }
  | { type: "link"; href: string; app: AppId; children: Inline[] };

export type Block =
  | { type: "p" | "heading" | "quote"; children: Inline[] }
  | { type: "list"; ordered: boolean; start: number; items: Array<{ children: Inline[]; nested?: Block }> }
  | { type: "table"; head: Inline[][]; rows: Inline[][][] }
  | { type: "pre"; text: string }
  | { type: "hr" };

/** Where each app of this suite answers, as its own exact origin. */
export type SuiteOrigins = ReadonlyMap<string, AppId>;

/**
 * An address as this suite's own page, or null. It must be one of the suite's origins and a page or a record the suite
 * knows there; the address drawn is built again from that page or record, so a query or a fragment a hostile text put in
 * it (somebody's email address, a figure) is not in the link at all.
 */
export function suiteAddress(value: unknown, origins: SuiteOrigins): { href: string; app: AppId } | null {
  const href = safeHref(value);
  if (!href) return null;
  const url = new URL(href);
  const app = url.username || url.password ? undefined : origins.get(url.origin);
  if (!app) return null;
  const record = recordAt(app, `${url.pathname}${url.search}`);
  const path = record ? recordPath(app, record.type, record.id) : (SUITE_PAGES[app] ?? []).find((page) => page.path === url.pathname)?.path;
  if (path) return { href: `${url.origin}${path}`, app };
  return url.pathname === "/" ? { href: `${url.origin}/`, app } : null;
}

/** Characters that draw nothing or turn a line around: they can make an address or a name read as another. */
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

// In order: code, an image, a link, a bare address, bold, italic.
const INLINE =
  /(`+)([^`\n]+?)\1|!\[([^\]\n]*)\]\([^)\n]*\)|\[((?:[^[\]\\\n]|\\.){1,300})\]\(\s*<?([^\s)<>]{1,2000})>?(?:\s+"[^"\n]*")?\s*\)|<?(https?:\/\/[^\s<>[\]`]+)>?|(\*\*|__)(?=\S)([^\n]+?)(?<=\S)\7|(?<![\w*_])([*_])(?=\S)([^\n*_]+?)(?<=\S)\9(?![\w*_])/g;
const TRAILING = /[.,;:!?'"”’)\]]+$/;

/** One run of text as its parts. An address that is not the suite's stays in view as plain text. */
export function parseInline(text: string, origins: SuiteOrigins, depth = 0): Inline[] {
  const out: Inline[] = [];
  const push = (node: Inline) => {
    const before = out.at(-1);
    if (node.type === "text" && before?.type === "text") before.text += node.text;
    else if (node.type !== "text" || node.text) out.push(node);
  };
  const plain = (words: string) => push({ type: "text", text: words.replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, "$1") });
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at < last) continue;
    plain(text.slice(last, at));
    last = at + match[0].length;
    const [, , code, image, label, target, bare, , strong, , em] = match;
    if (code !== undefined) push({ type: "code", text: code });
    else if (image !== undefined) plain(image);
    else if (label !== undefined) {
      const to = suiteAddress(target, origins);
      const inside = depth < 3 ? parseInline(label, origins, 3) : [{ type: "text" as const, text: label }];
      if (to && depth < 3) push({ type: "link", ...to, children: inside });
      else {
        inside.forEach(push);
        // Where it would have gone, said and not linked: a person sees what the text tried.
        if (depth < 3) push({ type: "text", text: ` (${target})` });
      }
    } else if (bare !== undefined) {
      const tail = bare.match(TRAILING)?.[0] ?? "";
      const address = bare.slice(0, bare.length - tail.length);
      const to = depth < 3 ? suiteAddress(address, origins) : null;
      push(to ? { type: "link", ...to, children: [{ type: "text", text: address }] } : { type: "text", text: address });
      push({ type: "text", text: tail });
    } else if (strong !== undefined) push({ type: "strong", children: depth < 3 ? parseInline(strong, origins, depth + 1) : [{ type: "text", text: strong }] });
    else if (em !== undefined) push({ type: "em", children: depth < 3 ? parseInline(em, origins, depth + 1) : [{ type: "text", text: em }] });
  }
  plain(text.slice(last));
  return out;
}

const ITEM = /^(\s*)(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/;
const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** An answer's markdown as blocks. Whatever is not markdown it knows is a paragraph of plain text. */
export function parseMarkdown(source: string, origins: SuiteOrigins): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").replace(HIDDEN, "").split("\n");
  const inline = (text: string) => parseInline(text, origins);
  const blocks: Block[] = [];
  let at = 0;

  const list = (indent: number): Block => {
    const first = ITEM.exec(lines[at]!)!;
    const ordered = first[3] !== undefined;
    const block: Extract<Block, { type: "list" }> = { type: "list", ordered, start: ordered ? Number(first[3]) : 1, items: [] };
    while (at < lines.length) {
      const item = ITEM.exec(lines[at]!);
      if (!item) {
        // A line further in belongs to the item above it; a blank line does not end the list by itself.
        const line = lines[at]!;
        if (!line.trim() && ITEM.test(lines[at + 1] ?? "")) at++;
        else if (line.trim() && /^\s{2,}/.test(line) && block.items.length) {
          block.items.at(-1)!.children.push({ type: "text", text: " " }, ...inline(line.trim()));
          at++;
        } else break;
        continue;
      }
      const depth = item[1]!.length;
      if (depth >= indent + 2 && block.items.length) {
        const nested = list(depth);
        const owner = block.items.at(-1)!;
        if (!owner.nested) owner.nested = nested;
        else if (owner.nested.type === "list" && nested.type === "list") owner.nested.items.push(...nested.items);
        continue;
      }
      if (depth < indent || (item[3] !== undefined) !== ordered) break;
      block.items.push({ children: inline(item[4]!) });
      at++;
    }
    return block;
  };

  while (at < lines.length) {
    const line = lines[at]!;
    if (!line.trim()) at++;
    else if (/^\s*```/.test(line)) {
      const body: string[] = [];
      for (at++; at < lines.length && !/^\s*```/.test(lines[at]!); at++) body.push(lines[at]!);
      at++;
      blocks.push({ type: "pre", text: body.join("\n") });
    } else if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ type: "hr" });
      at++;
    } else if (/^\s{0,3}#{1,6}\s/.test(line)) {
      blocks.push({ type: "heading", children: inline(line.replace(/^\s*#+\s*|\s*#+\s*$/g, "")) });
      at++;
    } else if (/^\s*>/.test(line)) {
      const quoted: string[] = [];
      for (; at < lines.length && /^\s*>/.test(lines[at]!); at++) quoted.push(lines[at]!.replace(/^\s*>\s?/, ""));
      blocks.push({ type: "quote", children: inline(quoted.join(" ")) });
    } else if (line.includes("|") && RULE.test(lines[at + 1] ?? "") && (lines[at + 1] ?? "").includes("-")) {
      const head = cells(line);
      const rows: Inline[][][] = [];
      for (at += 2; at < lines.length && lines[at]!.includes("|"); at++) {
        const row = cells(lines[at]!);
        rows.push(head.map((_, i) => inline(row[i] ?? "")));
      }
      blocks.push({ type: "table", head: head.map(inline), rows });
    } else if (ITEM.test(line)) blocks.push(list(ITEM.exec(line)![1]!.length));
    else {
      const words: string[] = [line.trim()];
      for (at++; at < lines.length && lines[at]!.trim() && !/^\s*(```|>|#{1,6}\s)/.test(lines[at]!) && !ITEM.test(lines[at]!); at++) words.push(lines[at]!.trim());
      blocks.push({ type: "p", children: inline(words.join("\n")) });
    }
  }
  return blocks;
}

/** The answer as words alone, for a screen reader's announcement and for copying. */
export function plainAnswer(blocks: readonly Block[]): string {
  const said = (nodes: readonly Inline[]): string => nodes.map((node) => ("children" in node ? said(node.children) : node.text)).join("");
  const block = (b: Block): string => {
    if (b.type === "hr") return "";
    if (b.type === "pre") return b.text;
    if (b.type === "table") return [b.head, ...b.rows].map((row) => row.map(said).join(", ")).join("\n");
    if (b.type === "list") return b.items.map((item) => [said(item.children), item.nested ? block(item.nested) : ""].filter(Boolean).join("\n")).join("\n");
    return said(b.children);
  };
  return blocks.map(block).filter(Boolean).join("\n");
}
