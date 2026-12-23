import MarkdownIt from "markdown-it";
import type { InlineNode, ListNode, Mark, RichText } from "./document";
import { stable } from "@/lib/campaigns/fingerprint";
import { closing, inlineOf, listOf, MARKDOWN_NOTES, type Rich, type State } from "./markdown";

/**
 * `richToMarkdown` answers null for words Markdown cannot hold exactly (underline, an empty paragraph between two
 * others), so a caller keeps the tree and nothing is ever lost.
 */

export type Words = RichText | InlineNode[];

/** A sign for something they cannot hold stays as it was typed. */
const md = new MarkdownIt("default", { html: false, linkify: false, typographer: false }).disable(["reference", "strikethrough"]);
md.core.ruler.push("code_as_typed", ({ tokens }) => {
  for (const t of tokens.flatMap((block) => block.children ?? [])) {
    if (t.type !== "code_inline") continue;
    const pad = /^`|`$/.test(t.content) ? " " : "";
    t.type = "text";
    t.content = `${t.markup}${pad}${t.content}${pad}${t.markup}`;
  }
});

const LOSES = new Set<string>([MARKDOWN_NOTES.link, MARKDOWN_NOTES.picture, MARKDOWN_NOTES.inlinePicture, MARKDOWN_NOTES.table, MARKDOWN_NOTES.deep]);
const NOT_WORDS = "Words hold paragraphs, lists, bold, italic and links. A heading, a quote, a picture, a line or a table is a block of its own, and there are no code blocks; put a backslash before a sign meant as itself (\\#).";
const HELD = new Set(["inline", "paragraph_open", "paragraph_close", "bullet_list_open", "bullet_list_close", "ordered_list_open", "ordered_list_close", "list_item_open", "list_item_close"]);
const LINK_TITLE = "A link holds its words and its address, and no title: take out what is in quotes after the address.";
const LINK_EMPTY = "A link with no words is not drawn: put its words between the square brackets.";
const FROM_ZERO = "A numbered list starts at 1 or more. For a line that starts with 0. put a backslash before the full stop (0\\.).";

export function markdownToRich(source: string, shape: "tree" | "line"): { content: Words; problems: string[] } {
  const s: State = { notes: new Set() };
  const problems = new Set<string>();
  const tokens = md.parse(source, {});
  const nodes: Rich[] = [];
  for (const t of tokens) {
    if (!HELD.has(t.type)) problems.add(NOT_WORDS);
    if (t.type === "ordered_list_open" && t.attrGet("start") !== null && Number(t.attrGet("start")) === 0) problems.add(FROM_ZERO);
    t.children?.forEach((c, i, all) => {
      if (c.type !== "link_open") return;
      if (c.attrGet("title")) problems.add(LINK_TITLE);
      if (all[i + 1]?.type === "link_close") problems.add(LINK_EMPTY);
    });
  }
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const end = t.nesting === 1 ? closing(tokens, i) : i;
    if (t.type === "paragraph_open") {
      const words = inlineOf(tokens[i + 1]?.children ?? [], s);
      nodes.push(words.length ? { type: "paragraph", content: words } : { type: "paragraph" });
    } else if (t.type === "bullet_list_open" || t.type === "ordered_list_open") nodes.push(listOf(tokens, i, end, 1, s).list);
    i = end;
  }
  for (const n of s.notes) if (LOSES.has(n) || n.endsWith(MARKDOWN_NOTES.field(""))) problems.add(n);
  if (shape === "tree") return { content: { type: "doc", content: nodes.length ? nodes : [{ type: "paragraph" }] }, problems: [...problems] };
  if (nodes.length > 1 || nodes.some((n) => n.type !== "paragraph")) problems.add("These words are one line: no list and no second paragraph. A backslash at the end of a line starts a new one.");
  const [first] = nodes;
  return { content: first?.type === "paragraph" ? (first.content ?? []) : [], problems: [...problems] };
}

const escaped = (text: string): string => text.replace(/[\\*_`[\]<>&{}]/g, "\\$&");

function inlineToMarkdown(nodes: readonly InlineNode[], escape: boolean): string {
  let out = "";
  let open: Mark[] = [];
  const sign = (m: Mark, closes: boolean) => (m.type === "bold" ? "**" : m.type === "italic" ? "*" : m.type === "link" ? (closes ? `](${m.attrs.href})` : "[") : "\0");
  const has = (marks: readonly Mark[], m: Mark) => marks.some((x) => stable(x) === stable(m));
  const settle = (next: readonly Mark[]) => {
    const from = open.findIndex((m) => !has(next, m));
    if (from >= 0) {
      for (const m of open.slice(from).reverse()) out += sign(m, true);
      open = open.slice(0, from);
    }
    for (const m of next) {
      if (has(open, m)) continue;
      out += sign(m, false);
      open = [...open, m];
    }
  };
  for (const n of nodes) {
    settle(n.type === "text" ? [...(n.marks ?? [])].sort((a, b) => (a.type === "link" ? -1 : b.type === "link" ? 1 : 0)) : []);
    if (n.type === "hardBreak") out += "\\\n";
    else if (n.type === "mergeField") out += `{{${n.attrs.field === "attribute" ? `attribute:${n.attrs.key ?? ""}` : n.attrs.field}|${n.attrs.fallback}}}`;
    else out += escape ? escaped(n.text) : n.text;
  }
  settle([]);
  if (!escape) return out;
  // What a line's start or end would make into something else.
  return out
    .replace(/^ | $/g, "&#32;")
    .replace(/^(\d+)([.)])/gm, "$1\\$2")
    .replace(/^([-+#=~|])/gm, "\\$1");
}

function listToMarkdown(list: ListNode, escape: boolean): string {
  let n = list.attrs?.start ?? 1;
  return list.content
    .map((item) => {
      const lead = list.type === "orderedList" ? `${n++}. ` : "- ";
      return lead + richLines(item.content, escape, true).replace(/\n(?!\n)/g, `\n${" ".repeat(lead.length)}`);
    })
    .join("\n");
}

const richLines = (nodes: readonly Rich[], escape: boolean, inItem = false): string =>
  nodes.reduce((out, n, i) => {
    const lines = n.type === "paragraph" ? inlineToMarkdown(n.content ?? [], escape) : listToMarkdown(n, escape);
    return i === 0 ? lines : `${out}${inItem && n.type !== "paragraph" ? "\n" : "\n\n"}${lines}`;
  }, "");

/**
 * Marks in one order, neighbouring runs joined, a list's first number left out when it is 1: the same words however
 * they were stored.
 */
function settled(value: unknown): unknown {
  if (Array.isArray(value)) {
    const nodes = value.map(settled) as Array<Record<string, unknown>>;
    return nodes.reduce<Array<Record<string, unknown>>>((acc, n) => {
      const last = acc.at(-1);
      if (last && n && n.type === "text" && last.type === "text" && stable(n.marks) === stable(last.marks)) acc[acc.length - 1] = { ...last, text: `${String(last.text)}${String(n.text)}` };
      else acc.push(n);
      return acc;
    }, []);
  }
  if (!value || typeof value !== "object") return value;
  const { marks, attrs, content, ...rest } = value as Record<string, unknown>;
  const start = rest.type === "orderedList" && (attrs as { start?: number } | undefined)?.start;
  return {
    ...rest,
    ...(Array.isArray(marks) && marks.length ? { marks: [...marks].sort((a, b) => (stable(a) < stable(b) ? -1 : 1)) } : {}),
    ...(rest.type === "orderedList" ? (start && start > 1 ? { attrs: { start } } : {}) : rest.type === "bulletList" || attrs === undefined ? {} : { attrs }),
    ...(Array.isArray(content) && content.length ? { content: settled(content) } : {}),
  };
}

/** A block's words as Markdown that reads back as the same words, or null when Markdown cannot say them. */
export function richToMarkdown(content: Words): string | null {
  const shape = Array.isArray(content) ? "line" : "tree";
  for (const escape of [false, true]) {
    const text = Array.isArray(content) ? inlineToMarkdown(content, escape) : richLines(content.content, escape);
    if (text.includes("\0")) return null;
    const back = markdownToRich(text, shape);
    if (back.problems.length === 0 && stable(settled(back.content)) === stable(settled(content))) return text;
  }
  return null;
}
