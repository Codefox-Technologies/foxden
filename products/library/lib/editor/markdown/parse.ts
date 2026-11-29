/**
 * Markdown to a ProseMirror doc of the editor's schema, through markdown-it's tokens. Each block
 * keeps how the source wrote it where that was not the canonical form (see extensions.ts): the
 * blank lines before it, its list marker, its fence, and, for a textblock (or table row) whose
 * markdown we would write differently (other escapes, `_` emphasis, a padded cell), that markdown.
 */
import type { Mark, Node, Schema } from "@tiptap/pm/model";
import type { Token } from "markdown-it";
import { mentionOf, type MentionAttrs } from "../mention";
import { markdownIt } from "./markdown-it";
import { canonicalGap, cellAlign, serializeInline, serializeTableRow, tableDelimiter, type GapContext } from "./serialize";

/** A block and the source lines it spans (the last one with content). */
interface Built { node: Node; first: number; last: number }

/** The inline nodes an inline token's children stand for. */
export function inlineContent(schema: Schema, children: readonly Token[]): Node[] {
  const out: Node[] = [];
  let marks: readonly Mark[] = [];
  const open = (mark: Mark) => { marks = mark.addToSet(marks); };
  const close = (type: string) => { marks = schema.marks[type]!.removeFromSet(marks); };
  const atom = (type: string, attrs?: Record<string, unknown>) => out.push(schema.nodes[type]!.create(attrs, null, marks));
  for (let i = 0; i < children.length; i++) {
    const t = children[i]!;
    // `[@Name](mailto:address)`, its words alone: a mention (../mention.ts), which is written back as exactly that link.
    const mention = t.type === "link_open" ? mentionAt(children, i) : null;
    if (mention) {
      atom("mention", { ...mention });
      i += 2;
      continue;
    }
    switch (t.type) {
      case "text": if (t.content) out.push(schema.text(t.content, marks)); break;
      case "code_inline": if (t.content) out.push(schema.text(t.content, schema.marks.code!.create().addToSet(marks))); break;
      case "softbreak": atom("softBreak"); break;
      case "hardbreak": atom("hardBreak"); break;
      case "strong_open": open(schema.marks.bold!.create()); break;
      case "strong_close": close("bold"); break;
      case "em_open": open(schema.marks.italic!.create()); break;
      case "em_close": close("italic"); break;
      case "s_open": open(schema.marks.strike!.create()); break;
      case "s_close": close("strike"); break;
      case "link_open": open(schema.marks.link!.create({ href: t.attrGet("href"), title: t.attrGet("title") })); break;
      case "link_close": close("link"); break;
      case "image": atom("image", { src: t.attrGet("src"), alt: plainText(t.children ?? []) || null, title: t.attrGet("title"), size: (t.meta as { size?: string } | null)?.size ?? null }); break;
      case "html_inline": atom("rawInline", { source: t.content }); break;
      case "page_link": atom("pageLink", t.meta); break;
      default: throw new Error(`markdown: unexpected inline token ${t.type}`);
    }
  }
  return out;
}

/** The mention a link opening at `i` is: one text token, then its close, read by `mentionOf`. */
function mentionAt(children: readonly Token[], i: number): MentionAttrs | null {
  const [open, words, close] = [children[i]!, children[i + 1], children[i + 2]];
  if (words?.type !== "text" || close?.type !== "link_close") return null;
  return mentionOf({ href: open.attrGet("href"), title: open.attrGet("title"), auto: open.info === "auto" }, words.content);
}

function plainText(children: readonly Token[]): string {
  return children.map((c) => c.type === "text" || c.type === "code_inline" ? c.content
    : c.type === "softbreak" || c.type === "hardbreak" ? "\n"
    : c.type === "image" ? plainText(c.children ?? []) : "").join("");
}

/** Inline markdown (a textblock's) to inline nodes; `env` holds the doc's link definitions. */
export function parseInline(schema: Schema, md: string, env: object = {}): Node[] {
  const [inline] = markdownIt.parseInline(md, env);
  return inlineContent(schema, inline?.children ?? []);
}

export function withAttrs(node: Node, attrs: Record<string, unknown>): Node {
  return node.type.create({ ...node.attrs, ...attrs }, node.content, node.marks);
}

class Builder {
  private pos = 0;
  constructor(private readonly schema: Schema, private readonly tokens: Token[], private readonly lines: string[]) {}

  doc(): Node {
    const built = this.until(null);
    const children = this.spaced(built, "doc", -1, false);
    if (!children.some((n) => n.type.name !== "frontmatter")) children.push(this.schema.nodes.paragraph!.create());
    // What follows the last block, when it is not the one newline a text file ends with: kept on that block.
    const lastLine = built.length ? built[built.length - 1]!.last : -1;
    const rest = this.lines.slice(lastLine + 1);
    const tail = rest.length === 0 ? "" : "\n" + rest.join("\n");
    if (built.length && tail !== "\n") children[built.length - 1] = withAttrs(children[built.length - 1]!, { end: tail });
    return this.schema.nodes.doc!.createChecked(null, children);
  }

  private until(close: string | null): Built[] {
    const out: Built[] = [];
    while (this.pos < this.tokens.length) {
      if (this.tokens[this.pos]!.type === close) { this.pos++; break; }
      out.push(this.block());
    }
    return out;
  }

  /** The built blocks as nodes, `gap` set wherever the source's blank lines differ from the canonical count. */
  private spaced(built: Built[], context: GapContext, start: number, loose: boolean): Node[] {
    const nodes: Node[] = [];
    built.forEach((b, i) => {
      const actual = b.first - (i === 0 ? start : built[i - 1]!.last) - 1;
      const gapped = b.node.type.spec.attrs?.gap && actual !== canonicalGap(context, i === 0 ? null : nodes[i - 1]!, b.node, loose);
      nodes.push(gapped ? withAttrs(b.node, { gap: actual }) : b.node);
    });
    return nodes;
  }

  private textblock(type: string, attrs: Record<string, unknown>, inline: Token, lazy?: [number, string][]): Node {
    const node = this.schema.nodes[type]!.createChecked(attrs, inlineContent(this.schema, inline.children ?? []));
    // Lazy lines are written as they were only while the text is: so they keep the text to check against.
    if (lazy) return withAttrs(node, { md: inline.content, lazy });
    return serializeInline(node) === inline.content ? node : withAttrs(node, { md: inline.content });
  }

  private block(): Built {
    const t = this.tokens[this.pos]!;
    const built = this.unindented();
    return t.meta?.indent ? { ...built, node: withAttrs(built.node, { indent: t.meta.indent }) } : built;
  }

  private unindented(): Built {
    const s = this.schema.nodes;
    const t = this.tokens[this.pos++]!;
    const [first, end] = t.map!;
    const leaf = (node: Node): Built => ({ node, first: first!, last: end! - 1 });
    switch (t.type) {
      case "paragraph_open":
      case "heading_open": {
        const inline = this.tokens[this.pos]!;
        this.pos += 2;
        if (t.type === "paragraph_open") return leaf(this.textblock("paragraph", {}, inline, t.meta?.lazy));
        const setext = t.markup === "=" || t.markup === "-" ? t.meta.underline : null;
        return leaf(this.textblock("heading", { level: Number(t.tag.slice(1)), setext }, inline));
      }
      case "blockquote_open":
      case "callout_open": {
        const callout = t.type === "callout_open";
        const built = this.until(callout ? "callout_close" : "blockquote_close");
        // A callout's first block starts on the line after its `> [!kind]`.
        const children = this.spaced(built, callout ? "callout" : "blockquote", callout ? first! : first! - 1, false);
        if (children.length === 0) children.push(s.paragraph!.create());
        const node = callout
          ? s.callout!.createChecked({ kind: t.meta.kind, marker: t.meta.marker === `[!${t.meta.kind}]` ? null : t.meta.marker }, children)
          : s.blockquote!.createChecked(null, children);
        return { node, first: first!, last: built.length ? built[built.length - 1]!.last : first! };
      }
      case "bullet_list_open":
      case "ordered_list_open": return this.list(t);
      case "fence": {
        const language = t.info.trim() || null;
        const fence = t.meta.open.trimEnd() === "```" + (language ?? "") ? null : t.meta.open;
        const close = t.meta.close === t.markup ? null : (t.meta.close ?? "");
        return leaf(s.codeBlock!.createChecked({ language, fence, close }, codeText(this.schema, t.content)));
      }
      case "code_block": return leaf(s.codeBlock!.createChecked({ fence: "" }, codeText(this.schema, t.content)));
      case "hr": return leaf(s.horizontalRule!.create({ markup: t.meta.line === "---" ? null : t.meta.line }));
      case "html_block":
      case "md_raw": return leaf(s.rawBlock!.create({ source: t.content.replace(/\n$/, "") }));
      case "frontmatter": return leaf(s.frontmatter!.create({ source: t.content }));
      case "table_open": return this.table(t);
      default: throw new Error(`markdown: unexpected block token ${t.type}`);
    }
  }

  private list(open: Token): Built {
    const s = this.schema.nodes;
    const ordered = open.type === "ordered_list_open";
    const close = ordered ? "ordered_list_close" : "bullet_list_close";
    const start = ordered ? Number(open.attrGet("start") ?? 1) : 1;
    const raw: { token: Token; built: Built[] }[] = [];
    let loose = false;
    while (this.tokens[this.pos]!.type !== close) {
      const token = this.tokens[this.pos++]!;
      // markdown-it hides a tight list's paragraphs; a shown one directly in an item makes the list loose.
      for (let j = this.pos; !(this.tokens[j]!.type === "list_item_close" && this.tokens[j]!.level === token.level); j++) {
        const p = this.tokens[j]!;
        if (p.type === "paragraph_open" && p.level === token.level + 1 && !p.hidden) loose = true;
      }
      raw.push({ token, built: this.until("list_item_close") });
    }
    this.pos++;
    const items: Built[] = raw.map(({ token, built }, index) => {
      const line = token.map![0]!;
      return {
        node: this.item(token, this.spaced(built, "item", line - 1, loose), index, start, ordered),
        first: line,
        last: built.length ? built[built.length - 1]!.last : line,
      };
    });
    const marker = open.markup === (ordered ? "." : "-") ? null : open.markup;
    const attrs = { ...(ordered ? { start } : {}), marker, loose: loose || null };
    const node = (ordered ? s.orderedList! : s.bulletList!).createChecked(attrs, this.spaced(items, "list", items[0]!.first - 1, loose));
    return { node, first: open.map![0]!, last: items[items.length - 1]!.last };
  }

  private item(token: Token, children: Node[], index: number, start: number, ordered: boolean): Node {
    const s = this.schema.nodes;
    const after = (token.meta.line as string).slice(ordered ? token.info.length + 1 : 1);
    const spaces = /^ */.exec(after)![0].length;
    const pad = after.trim() === "" || spaces === 1 || spaces > 4 ? null : spaces;
    const num = ordered && token.info !== String(start + index) ? token.info : null;
    const task = token.meta.task as string | undefined;
    if (children.length === 0 || (task !== undefined && children[0]!.type !== s.paragraph)) children.unshift(s.paragraph!.create());
    const indent = token.meta.indent ?? null;
    return task !== undefined
      ? s.taskItem!.createChecked({ checked: task !== " ", pad, num, indent }, children)
      : s.listItem!.createChecked({ pad, num, indent }, children);
  }

  private table(open: Token): Built {
    const s = this.schema.nodes;
    const rows: Node[] = [];
    let aligns: (string | null)[] = [];
    while (this.tokens[this.pos]!.type !== "table_close") {
      const t = this.tokens[this.pos++]!;
      if (t.type !== "tr_open") continue;
      const cells: Node[] = [];
      while (this.tokens[this.pos]!.type !== "tr_close") {
        const cell = this.tokens[this.pos]!;
        const inline = this.tokens[this.pos + 1]!;
        this.pos += 3;
        const type = cell.type === "th_open" ? s.tableHeader! : s.tableCell!;
        cells.push(type.createChecked({ align: cellAlign(cell.attrGet("style")) }, inlineContent(this.schema, inline.children ?? [])));
      }
      this.pos++;
      if (rows.length === 0) aligns = cells.map((c) => c.attrs.align);
      const row = s.tableRow!.createChecked(null, cells);
      rows.push(serializeTableRow(row) === t.meta.line ? row : withAttrs(row, { md: t.meta.line }));
    }
    this.pos++;
    const delim = tableDelimiter(aligns) === open.meta.delim ? null : open.meta.delim;
    return { node: s.table!.createChecked({ delim }, rows), first: open.map![0]!, last: open.map![1]! - 1 };
  }
}

function codeText(schema: Schema, content: string): Node[] {
  const text = content.replace(/\n$/, "");
  return text ? [schema.text(text)] : [];
}

export function parseMarkdown(schema: Schema, md: string): Node {
  const tokens = markdownIt.parse(md, {});
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  return new Builder(schema, tokens, lines).doc();
}
