import MarkdownIt from "markdown-it";
import { blockId, isSafeHref, isSafeImageSrc, LIMITS, type Block, type InlineNode, type ListNode, type Mark, type MergeNode, type Paragraph, type PlainInline } from "./document";
import { MERGE_TOKEN, readToken } from "./html";

/** Code, tables and raw HTML come in as words or not at all, each with a note. Client-safe. */

export const MARKDOWN_NOTES = {
  code: "Code is kept as plain words.",
  table: "Tables do not come in from Markdown: put them in an HTML block.",
  html: "HTML in Markdown is kept as words: use an HTML block.",
  link: "A link that does not start with https://, mailto: or tel: was left out; its words are kept.",
  picture: "A picture whose address is not https was left out: upload it to the email instead.",
  inlinePicture: "A picture inside a paragraph was left out: put it on a line of its own.",
  deep: `Lists more than ${LIMITS.listDepth} deep were brought out to the ${LIMITS.listDepth === 3 ? "third" : `${LIMITS.listDepth}th`} level.`,
  tooMany: (n: number) => `An email holds at most ${LIMITS.blocks} blocks: the last ${n} ${n === 1 ? "was" : "were"} left out.`,
  field: (token: string) => `${token} is not a merge field, so it is kept as words. Write one as {{first_name|there}}.`,
} as const;

export const MARKDOWN_LIMIT = 100_000;

export const md = new MarkdownIt("default", { html: false, linkify: false, typographer: false });
export type Token = ReturnType<typeof md.parse>[number];
const attr = (t: Token, name: string): string => String(t.attrGet(name) ?? "");

export type Rich = Paragraph | ListNode;

export interface State {
  notes: Set<string>;
}

function wordsInline(text: string, marks: Mark[], s: State): InlineNode[] {
  const out: InlineNode[] = [];
  let at = 0;
  const push = (words: string) => {
    if (words) out.push(marks.length ? { type: "text", text: words, marks: [...marks] } : { type: "text", text: words });
  };
  for (const m of text.matchAll(MERGE_TOKEN)) {
    const read = readToken(m[1]!);
    if (!("field" in read)) {
      s.notes.add(MARKDOWN_NOTES.field(m[0]));
      continue;
    }
    push(text.slice(at, m.index));
    out.push({ type: "mergeField", attrs: read.field as MergeNode["attrs"] });
    at = m.index! + m[0].length;
  }
  push(text.slice(at));
  if (/<\/?[a-z][a-z0-9-]*(\s[^>]*)?>/i.test(text)) s.notes.add(MARKDOWN_NOTES.html);
  return out;
}

export function inlineOf(children: readonly Token[], s: State): InlineNode[] {
  const out: InlineNode[] = [];
  let bold = 0;
  let italic = 0;
  let link: string | null = null;
  for (const t of children) {
    const marks: Mark[] = [...(bold ? [{ type: "bold" as const }] : []), ...(italic ? [{ type: "italic" as const }] : []), ...(link ? [{ type: "link" as const, attrs: { href: link } }] : [])];
    switch (t.type) {
      case "text":
        out.push(...wordsInline(t.content, marks, s));
        break;
      case "code_inline":
        s.notes.add(MARKDOWN_NOTES.code);
        out.push(...wordsInline(t.content, marks, s));
        break;
      case "softbreak":
        out.push(...wordsInline(" ", marks, s));
        break;
      case "hardbreak":
        out.push({ type: "hardBreak" });
        break;
      case "strong_open":
        bold++;
        break;
      case "strong_close":
        bold = Math.max(0, bold - 1);
        break;
      case "em_open":
        italic++;
        break;
      case "em_close":
        italic = Math.max(0, italic - 1);
        break;
      case "link_open": {
        const href = attr(t, "href");
        if (isSafeHref(href)) link = href;
        else s.notes.add(MARKDOWN_NOTES.link);
        break;
      }
      case "link_close":
        link = null;
        break;
      case "image":
        s.notes.add(MARKDOWN_NOTES.inlinePicture);
        break;
      default:
        if (t.content) out.push(...wordsInline(t.content, marks, s));
    }
  }
  const merged: InlineNode[] = [];
  for (const n of out) {
    const last = merged[merged.length - 1];
    if (n.type === "text" && last?.type === "text" && JSON.stringify(last.marks ?? []) === JSON.stringify(n.marks ?? [])) merged[merged.length - 1] = { ...last, text: last.text + n.text };
    else merged.push(n);
  }
  return merged;
}

function plainOf(children: readonly Token[], s: State): PlainInline[] {
  return inlineOf(children, s).flatMap((n): PlainInline[] => (n.type === "hardBreak" ? [{ type: "text", text: " " }] : n.type === "mergeField" ? [n] : [{ type: "text", text: n.text }])).reduce<PlainInline[]>((acc, n) => {
    const last = acc[acc.length - 1];
    if (n.type === "text" && last?.type === "text") acc[acc.length - 1] = { type: "text", text: last.text + n.text };
    else acc.push(n);
    return acc;
  }, []);
}

export function closing(tokens: readonly Token[], i: number): number {
  const open = tokens[i]!;
  const close = open.type.replace(/_open$/, "_close");
  let depth = 0;
  for (let j = i; j < tokens.length; j++) {
    if (tokens[j]!.type === open.type) depth++;
    else if (tokens[j]!.type === close && --depth === 0) return j;
  }
  return tokens.length - 1;
}

export function listOf(tokens: readonly Token[], from: number, to: number, depth: number, s: State): { list: ListNode; flat: Array<{ type: "listItem"; content: Rich[] }> } {
  const open = tokens[from]!;
  const items: Array<{ type: "listItem"; content: Rich[] }> = [];
  for (let i = from + 1; i < to; i++) {
    const t = tokens[i]!;
    if (t.type !== "list_item_open") continue;
    const end = closing(tokens, i);
    const content: Rich[] = [];
    const lifted: Array<{ type: "listItem"; content: Rich[] }> = [];
    for (let j = i + 1; j < end; j++) {
      const c = tokens[j]!;
      if (c.type === "inline") {
        const words = inlineOf(c.children ?? [], s);
        content.push(words.length ? { type: "paragraph", content: words } : { type: "paragraph" });
      } else if (c.type === "bullet_list_open" || c.type === "ordered_list_open") {
        const listEnd = closing(tokens, j);
        const inner = listOf(tokens, j, listEnd, depth + 1, s);
        if (depth >= LIMITS.listDepth) {
          s.notes.add(MARKDOWN_NOTES.deep);
          lifted.push(...inner.flat);
        } else content.push(inner.list);
        j = listEnd;
      } else if (c.type === "fence" || c.type === "code_block") {
        s.notes.add(MARKDOWN_NOTES.code);
        content.push({ type: "paragraph", content: wordsInline(c.content.replace(/\n+$/, ""), [], s) });
      }
    }
    items.push({ type: "listItem", content: content.length ? content : [{ type: "paragraph" }] }, ...lifted);
    i = end;
  }
  const start = Number(attr(open, "start") || 1);
  const list: ListNode = open.type === "ordered_list_open" ? { type: "orderedList", ...(start > 1 ? { attrs: { start } } : {}), content: items } : { type: "bulletList", content: items };
  return { list, flat: items };
}

export function markdownToBlocks(source: string): { blocks: Block[]; notes: string[] } {
  const s: State = { notes: new Set() };
  const tokens = md.parse(source.slice(0, MARKDOWN_LIMIT), {});
  const blocks: Block[] = [];
  let text: Rich[] = [];
  let size = 0;
  const flush = () => {
    if (text.length) blocks.push({ type: "text", id: blockId(), align: "left", content: { type: "doc", content: text } });
    text = [];
    size = 0;
  };
  // Past LIMITS.words the words go on in the next block.
  const addText = (node: Rich) => {
    const length = JSON.stringify(node).length;
    if (text.length && size + length > LIMITS.words * 3) flush();
    text.push(node);
    size += length;
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.type === "heading_open") {
      flush();
      const content = plainOf(tokens[i + 1]?.children ?? [], s);
      if (content.length) blocks.push({ type: "heading", id: blockId(), align: "left", level: t.tag === "h1" ? 1 : 2, content });
      i = closing(tokens, i);
    } else if (t.type === "paragraph_open") {
      const children = (tokens[i + 1]?.children ?? []).filter((c) => !(c.type === "text" && !c.content.trim()) && c.type !== "softbreak");
      const [first, second, third] = children;
      const picture = first?.type === "image" && children.length === 1 ? { image: first, href: "" } : first?.type === "link_open" && second?.type === "image" && third?.type === "link_close" && children.length === 3 ? { image: second, href: attr(first, "href") } : null;
      if (picture) {
        flush();
        const src = attr(picture.image, "src");
        const alt = picture.image.children?.map((c) => c.content).join("") || picture.image.content || "";
        if (isSafeImageSrc(src)) {
          const href = picture.href && isSafeHref(picture.href) ? picture.href : "";
          if (picture.href && !href) s.notes.add(MARKDOWN_NOTES.link);
          blocks.push({ type: "image", id: blockId(), src, alt: alt.slice(0, LIMITS.alt), href, width: 100, align: "center" });
        } else s.notes.add(MARKDOWN_NOTES.picture);
      } else {
        const words = inlineOf(tokens[i + 1]?.children ?? [], s);
        if (words.length) addText({ type: "paragraph", content: words });
      }
      i = closing(tokens, i);
    } else if (t.type === "bullet_list_open" || t.type === "ordered_list_open") {
      const end = closing(tokens, i);
      addText(listOf(tokens, i, end, 1, s).list);
      i = end;
    } else if (t.type === "blockquote_open") {
      flush();
      const end = closing(tokens, i);
      const content: InlineNode[] = [];
      for (let j = i + 1; j < end; j++) {
        if (tokens[j]!.type !== "inline") continue;
        if (content.length) content.push({ type: "hardBreak" });
        content.push(...inlineOf(tokens[j]!.children ?? [], s));
      }
      if (content.length) blocks.push({ type: "quote", id: blockId(), content, attribution: "" });
      i = end;
    } else if (t.type === "hr") {
      flush();
      blocks.push({ type: "divider", id: blockId() });
    } else if (t.type === "fence" || t.type === "code_block") {
      s.notes.add(MARKDOWN_NOTES.code);
      const lines = t.content.replace(/\n+$/, "").split("\n");
      const content: InlineNode[] = lines.flatMap((line, k) => [...(k ? [{ type: "hardBreak" as const }] : []), ...wordsInline(line, [], s)]);
      if (content.length) addText({ type: "paragraph", content });
    } else if (t.type === "table_open") {
      s.notes.add(MARKDOWN_NOTES.table);
      i = closing(tokens, i);
    } else if (t.type === "html_block") {
      s.notes.add(MARKDOWN_NOTES.html);
      addText({ type: "paragraph", content: wordsInline(t.content.trim(), [], s) });
    }
  }
  flush();
  if (blocks.length > LIMITS.blocks) {
    s.notes.add(MARKDOWN_NOTES.tooMany(blocks.length - LIMITS.blocks));
    blocks.length = LIMITS.blocks;
  }
  return { blocks, notes: [...s.notes] };
}
