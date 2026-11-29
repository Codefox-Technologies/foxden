/**
 * The one extension set that defines a Library doc's schema (design §6.1). The browser editor and
 * the server codec (`lib/doc/codec.ts`) both build from it, so the server's schema IS the editor's
 * schema, and a Y.Doc the server writes is exactly what the editor binds to.
 *
 * The rule that shapes it: the editor offers nothing markdown cannot hold. Every node and mark
 * below has a markdown form (lib/editor/markdown), and nothing else is in the set: no underline,
 * colour, columns, toggles, merged cells or embeds. What real markdown holds that the block set
 * cannot represent (raw HTML, reference definitions) is kept verbatim in an opaque node shown as
 * source, so nothing is ever lost.
 *
 * Attributes that only remember how the imported markdown was written (a `*` bullet, a `~~~`
 * fence, two blank lines, the source of a paragraph whose escapes differ from ours) are `null`
 * unless the source differed from the canonical form, are never rendered or parsed from HTML, and
 * do not survive a split. They keep an imported doc byte-for-byte when saved unchanged, and keep a
 * one-block edit to a one-block diff (§6.1's round-trip tests).
 *
 * Behaviour that is only the browser's (collaboration, menus, drag handles) is in
 * components/editor; input rules and shortcuts that belong to a node stay on the node, and are
 * inert on the server.
 */
import { Extension, InputRule, Node, mergeAttributes, type AnyExtension, type Attribute } from "@tiptap/core";
import type { DOMOutputSpec } from "@tiptap/pm/model";
import { findWrapping } from "@tiptap/pm/transform";
import { Blockquote } from "@tiptap/extension-blockquote";
import { Bold } from "@tiptap/extension-bold";
import { Code } from "@tiptap/extension-code";
import { CodeBlock } from "@tiptap/extension-code-block";
import { Document } from "@tiptap/extension-document";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Heading } from "@tiptap/extension-heading";
import { HorizontalRule } from "@tiptap/extension-horizontal-rule";
import { Image } from "@tiptap/extension-image";
import { Italic } from "@tiptap/extension-italic";
import { Link } from "@tiptap/extension-link";
import { BulletList, ListItem, OrderedList, TaskItem } from "@tiptap/extension-list";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Strike } from "@tiptap/extension-strike";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { Text } from "@tiptap/extension-text";
import { isImageSize } from "./image-size";
import { attrsOf, imageNodeView, installExternalImages, isExternalImage, placeholder, PLACEHOLDER_CLASS, type ImageAttrs } from "./external-images";
import { Mention } from "./mention";

// Every reading view draws through this schema, so a placeholder's button works wherever one is drawn.
if (typeof document !== "undefined") installExternalImages(document);

/** A source-style attribute: null unless the markdown it came from was not canonical. */
const sourceAttr = (keepOnSplit = false): Attribute => ({ default: null, rendered: false, keepOnSplit, parseHTML: () => null });

/** Every node that sits in a sequence of blocks, and so has blank lines before it. */
export const SPACED_BLOCKS = [
  "paragraph", "heading", "blockquote", "callout", "bulletList", "orderedList", "listItem", "taskItem",
  "codeBlock", "horizontalRule", "table", "rawBlock",
];

/** GitHub's alert kinds, the only callouts markdown renders. */
export const CALLOUT_KINDS = ["note", "tip", "important", "warning", "caution"] as const;

/**
 * `gap`: blank lines before the block when not the canonical count; `end`: what follows the doc's
 * last block when not one newline; `indent`: spaces before the block beyond its container's;
 * `md`: a textblock's (or table row's) markdown when ours differs; `lazy`: a paragraph's
 * continuation lines that were less indented than their container, whole.
 */
const SourceAttributes = Extension.create({
  name: "markdownSource",
  addGlobalAttributes() {
    return [
      { types: SPACED_BLOCKS, attributes: { gap: sourceAttr(), end: sourceAttr(), indent: sourceAttr() } },
      { types: ["paragraph", "heading", "tableRow"], attributes: { md: sourceAttr() } },
      { types: ["paragraph"], attributes: { lazy: sourceAttr() } },
      { types: ["frontmatter"], attributes: { end: sourceAttr() } },
    ];
  },
});

/** A line break the source wrapped at: a space on screen, a newline in the markdown. */
const SoftBreak = Node.create({
  name: "softBreak",
  inline: true,
  group: "inline",
  atom: true,
  selectable: false,
  parseHTML: () => [{ tag: "span[data-soft-break]" }],
  renderHTML: () => ["span", { "data-soft-break": "" }, " "],
  renderText: () => " ",
});

/**
 * What a `[[link]]` shows: its own label, else its target as written without the prefix before its colon, which is
 * an address no reader needs (`team-x4q9:Plan` shows "Plan"; `fennec:Apex Rigging`, "Apex Rigging"). A colon followed
 * by a space is part of a title ("Q3: plan"), as lib/links/parse.ts reads a prefix.
 */
export function pageLinkText(target: string, label: string | null | undefined): string {
  return label ?? target.replace(/^[a-z0-9][a-z0-9-]{0,62}:(?=\S)/, "");
}

/** `[[target]]` or `[[target|label]]`: a link to a page (§7.3); target is `[space:]Page[#Heading]`. */
const PageLink = Node.create({
  name: "pageLink",
  inline: true,
  group: "inline",
  atom: true,
  selectable: false,
  addAttributes: () => ({
    target: { default: "", parseHTML: (el) => el.getAttribute("data-page-link") ?? "" },
    label: { default: null, parseHTML: (el) => el.getAttribute("data-label") },
  }),
  parseHTML: () => [{ tag: "span[data-page-link]" }],
  renderHTML: ({ node }) => [
    "span",
    { "data-page-link": node.attrs.target, "data-label": node.attrs.label, class: "lib-page-link" },
    pageLinkText(node.attrs.target, node.attrs.label),
  ],
  renderText: ({ node }) => node.attrs.label ?? node.attrs.target,
});

/** Inline HTML, kept as written and shown as source. */
const RawInline = Node.create({
  name: "rawInline",
  inline: true,
  group: "inline",
  atom: true,
  selectable: false,
  addAttributes: () => ({ source: { default: "", parseHTML: (el) => el.textContent ?? "" } }),
  parseHTML: () => [{ tag: "code[data-raw-inline]" }],
  renderHTML: ({ node }) => ["code", { "data-raw-inline": "", class: "lib-raw" }, node.attrs.source],
  renderText: ({ node }) => node.attrs.source,
});

const HTML_COMMENT = /^\s*<!--[\s\S]*-->\s*$/;

/** Markdown the block set cannot hold (an HTML block, link definitions), kept verbatim. */
const RawBlock = Node.create({
  name: "rawBlock",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () => ({ source: { default: "", parseHTML: (el) => el.textContent ?? "" } }),
  parseHTML: () => [{ tag: "pre[data-raw-block]", preserveWhitespace: "full" }],
  renderHTML: ({ node }) => [
    "pre",
    // An HTML comment is a note to whoever edits the markdown, never text to read: the rich view hides it
    // (PageEditor.module.css), the markdown view shows it, and it is kept as written either way.
    { "data-raw-block": "", class: "lib-raw-block", "aria-label": "Markdown kept as written", ...(HTML_COMMENT.test(node.attrs.source) ? { "data-html-comment": "" } : {}) },
    ["code", node.attrs.source],
  ],
});

const BLOCK_SCALAR = /^[|>][-+]?$/;
const unquote = (v: string) => /^(["'])(.*)\1$/.exec(v)?.[2] ?? v;

/**
 * A frontmatter block's properties as rows to show, read line by line and never evaluated: each
 * top-level `key: value`, with its indented lines or list items folded into the value. Only how the
 * block is drawn; its source is kept as written.
 */
export function frontmatterRows(source: string): Array<{ key: string; value: string }> {
  const rows: Array<{ key: string; value: string; sep: string }> = [];
  for (const line of source.split("\n")) {
    if (/^(---|\.\.\.)\s*$/.test(line) || !line.trim() || /^\s*#/.test(line)) continue;
    const prop = /^([A-Za-z0-9_][\w .-]*?)\s*:(?:\s+(.*))?$/.exec(line);
    const last = rows[rows.length - 1];
    if (prop) {
      const value = (prop[2] ?? "").trim();
      rows.push(BLOCK_SCALAR.test(value) ? { key: prop[1]!, value: "", sep: " " } : { key: prop[1]!, value: unquote(value), sep: ", " });
    } else if (last && /^\s/.test(line)) {
      const more = unquote(line.trim().replace(/^-\s*/, ""));
      last.value = last.value ? `${last.value}${last.sep}${more}` : more;
    }
  }
  return rows.map(({ key, value }) => ({ key, value }));
}

/**
 * The YAML block at the top of a doc (typed links live here, §7.3), fences included, kept verbatim
 * in `source`. It is drawn as a quiet "Properties" panel, closed to one line, of key and value rows;
 * the markdown view shows and edits the source itself.
 */
const Frontmatter = Node.create({
  name: "frontmatter",
  atom: true,
  addAttributes: () => ({ source: { default: "", parseHTML: (el) => el.getAttribute("data-source") ?? el.textContent ?? "" } }),
  parseHTML: () => [{ tag: "details[data-frontmatter]" }, { tag: "pre[data-frontmatter]", preserveWhitespace: "full" }],
  renderHTML: ({ node }) => {
    const source: string = node.attrs.source;
    const rows = frontmatterRows(source);
    const body: DOMOutputSpec = rows.length
      ? ["dl", { class: "lib-frontmatter-rows" }, ...rows.map(({ key, value }): DOMOutputSpec => ["div", {}, ["dt", {}, key], ["dd", {}, value]])]
      : ["pre", { class: "lib-frontmatter-source" }, ["code", source]];
    return [
      "details",
      { "data-frontmatter": "", "data-source": source, class: "lib-frontmatter" },
      ["summary", {}, ["span", { class: "lib-frontmatter-label" }, "Properties"], ["span", { class: "lib-frontmatter-keys" }, rows.map((r) => r.key).join(", ")]],
      body,
    ];
  },
});

/** `> [!note]` and GitHub's other alert kinds. */
const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes: () => ({
    kind: {
      default: "note",
      parseHTML: (el) => {
        const kind = el.getAttribute("data-callout");
        return (CALLOUT_KINDS as readonly string[]).includes(kind ?? "") ? kind : "note";
      },
    },
    marker: sourceAttr(true),
  }),
  parseHTML: () => [{ tag: "aside[data-callout]" }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "aside",
    mergeAttributes(HTMLAttributes, {
      "data-callout": node.attrs.kind,
      class: "lib-callout",
      "aria-label": node.attrs.kind.charAt(0).toUpperCase() + node.attrs.kind.slice(1),
    }),
    0,
  ],
});

// A GFM cell holds one line of inline content: no blocks, and no line breaks of either kind.
const CELL_CONTENT = "(text | image | pageLink | mention | rawInline)*";
// An ATX heading is one line; a heading that wrapped in the source keeps its soft breaks.
const HEADING_CONTENT = "(text | image | pageLink | mention | rawInline | softBreak)*";

const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;
/** The tag a heading of this markdown level is drawn in: one step under the page's title. */
export const shownLevel = (level: number) => Math.min(level + 1, 6);

const listAttrs = { loose: sourceAttr(true), marker: sourceAttr(true) };
const itemAttrs = { pad: sourceAttr(true), num: sourceAttr() };

/** The schema-defining extensions. The browser editor adds its behaviour to these, never nodes or marks. */
export function documentExtensions(): AnyExtension[] {
  return [
    Document.extend({ content: "frontmatter? block+" }),
    Paragraph,
    Text,
    Heading.extend({
      content: HEADING_CONTENT,
      addAttributes() {
        return { ...this.parent?.(), setext: sourceAttr() };
      },
      // A doc's headings sit under its page's own title, the screen's one h1 (den canon v9, §9): a `#` heading is
      // drawn as an h2 and each level one step down, its level kept in `data-level` so a copy pasted back reads as
      // it was written. Anything pasted from elsewhere keeps its own level, as before.
      parseHTML() {
        return [
          ...HEADING_LEVELS.map((level) => ({ tag: `h${shownLevel(level)}[data-level="${level}"]`, attrs: { level }, priority: 60 })),
          ...HEADING_LEVELS.map((level) => ({ tag: `h${level}`, attrs: { level } })),
        ];
      },
      renderHTML({ node, HTMLAttributes }) {
        const level = node.attrs.level as number;
        return [`h${shownLevel(level)}`, mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, { "data-level": level }), 0];
      },
    }).configure({ levels: [...HEADING_LEVELS] }),
    Blockquote,
    Callout,
    // One list holds bullets and to-dos alike, as GFM does: there is no separate task list node.
    BulletList.extend({
      content: "(listItem | taskItem)+",
      addAttributes() { return { ...this.parent?.(), ...listAttrs }; },
    }),
    OrderedList.extend({
      content: "(listItem | taskItem)+",
      addAttributes() { return { ...this.parent?.(), ...listAttrs }; },
    }),
    ListItem.extend({
      content: "block+",
      addAttributes() { return { ...this.parent?.(), ...itemAttrs }; },
    }),
    TaskItem.extend({
      content: "paragraph block*",
      addAttributes() { return { ...this.parent?.(), ...itemAttrs }; },
      // `[] ` or `[x] `: a bullet becomes a to-do in place, anything else is wrapped in a list of one.
      addInputRules() {
        const type = this.type;
        return [new InputRule({
          find: /^\s*\[([ xX]?)\]\s$/,
          handler: ({ state, range, match }) => {
            const checked = /x/i.test(match[1] ?? "");
            const tr = state.tr.delete(range.from, range.to);
            const $at = tr.doc.resolve(range.from);
            const item = $at.depth >= 2 ? $at.node(-1) : null;
            if ((item?.type.name === "listItem" || item?.type === type) && $at.index(-1) === 0) {
              tr.setNodeMarkup($at.before(-1), type, { ...item!.attrs, checked });
              return;
            }
            const block = $at.blockRange();
            const wrapping = block && findWrapping(block, type, { checked });
            if (!block || !wrapping) return null;
            tr.wrap(block, wrapping);
          },
        })];
      },
    }).configure({ nested: true, taskListTypeName: "bulletList" }),
    CodeBlock.extend({ addAttributes() {
      return { ...this.parent?.(), fence: sourceAttr(true), close: sourceAttr() };
    } }).configure({ defaultLanguage: null, enableTabIndentation: false }),
    HorizontalRule.extend({ addAttributes() { return { ...this.parent?.(), markup: sourceAttr() }; } }),
    HardBreak,
    SoftBreak,
    // Another site's image is a placeholder until a reader asks for it (§16, lib/editor/external-images.ts).
    Image.extend({
      // How wide its editor chose to draw it (./image-size.ts): `{width=small}` after it in Markdown, `data-size` in the page.
      addAttributes() {
        return {
          ...this.parent?.(),
          size: {
            default: null,
            parseHTML: (el: HTMLElement) => (isImageSize(el.getAttribute("data-size")) ? el.getAttribute("data-size") : null),
            renderHTML: (attrs: Record<string, unknown>) => (isImageSize(attrs.size) ? { "data-size": attrs.size } : {}),
          },
        };
      },
      parseHTML() {
        return [...(this.parent?.() ?? []), { tag: `span.${PLACEHOLDER_CLASS}[data-external-image]`, getAttrs: (el) => attrsOf(el as HTMLElement) }];
      },
      renderHTML({ node, HTMLAttributes }) {
        return isExternalImage(node.attrs.src as string | null) ? placeholder(node.attrs as ImageAttrs) : ["img", mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)];
      },
      addNodeView() {
        return ({ node, HTMLAttributes }) => imageNodeView(node, HTMLAttributes);
      },
    }).configure({ inline: true, allowBase64: false }),
    PageLink,
    // `[@Name](mailto:address)`: a person mentioned in the text (./mention.ts).
    Mention,
    RawInline,
    RawBlock,
    Frontmatter,
    // No gap cursor between rows or cells: a cell is a textblock, so between two of them looks like a
    // gap, and typing there made a cell of its own. Arrow keys leave a table to the gap after it.
    Table.extend({ allowGapCursor: false, addAttributes() { return { ...this.parent?.(), delim: sourceAttr() }; } })
      .configure({ resizable: false, allowTableNodeSelection: true }),
    TableRow.extend({ allowGapCursor: false }),
    TableHeader.extend({ content: CELL_CONTENT }),
    TableCell.extend({ content: CELL_CONTENT }),
    Bold,
    Italic,
    Strike,
    // Markdown puts emphasis and links around code (`**`x`**`, [`x`](y)), so code excludes only itself.
    Code.extend({ excludes: "code" }),
    Link.extend({
      // href and title are what markdown holds; target, rel and class are not.
      addAttributes() {
        const parent = this.parent?.() as Record<"href" | "title", Attribute>;
        return { href: parent.href, title: parent.title };
      },
    }).configure({ openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: "https" }),
    SourceAttributes,
  ];
}
