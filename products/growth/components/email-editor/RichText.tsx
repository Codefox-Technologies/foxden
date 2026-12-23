"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Extension, Node, type Editor, type JSONContent } from "@tiptap/core";
import { EditorContent, useEditor } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import type { EditorCommands } from "@/packages/brand/react/Editor";
import { MERGE_FIELDS, type InlineNode, type MergeFieldName, type PlainInline, type RichText as RichTextValue } from "@/lib/design/document";

/**
 * Only what mail can carry is on offer. The document's history is the editor's, not Tiptap's, so Undo
 * steps through every change alike.
 * `rich`: paragraphs and lists. `line`: a heading, words and merge fields with no marks. `quote`: one
 * paragraph with marks, line breaks and merge fields.
 */

export type RichKind = "rich" | "line" | "quote";
export type RichValue = RichTextValue | ReadonlyArray<InlineNode | PlainInline>;

const MergeField = Node.create({
  name: "mergeField",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    const attr = (name: string, fallback: string | null) => ({ default: fallback, parseHTML: (el: HTMLElement) => el.getAttribute(`data-${name}`), renderHTML: () => ({}) });
    return { field: attr("field", "first_name"), key: attr("key", null), fallback: attr("fallback", "there") };
  },
  parseHTML: () => [{ tag: "span[data-merge-field]" }],
  renderHTML({ node }) {
    const { field, key, fallback } = node.attrs as { field: MergeFieldName; key: string | null; fallback: string };
    const label = field === "attribute" ? (key ?? "attribute") : MERGE_FIELDS[field]?.label ?? field;
    return [
      "span",
      { "data-merge-field": field, "data-field": field, "data-key": key ?? "", "data-fallback": fallback, class: "fx-chip fx-chip-sm fx-chip-accent growth-merge", title: `${label}, or "${fallback}" when a contact has none`, contenteditable: "false" },
      label,
    ];
  },
  renderText: ({ node }) => String(node.attrs.fallback ?? ""),
});

const OneParagraph = Node.create({ name: "doc", topNode: true, content: "paragraph" });

/** Enter does not start a new paragraph: a heading ignores it, a quote breaks the line. */
const enterKey = (kind: "line" | "quote") =>
  Extension.create({
    name: "growthEnter",
    addKeyboardShortcuts: () => ({
      Enter: ({ editor }) => (kind === "quote" ? editor.commands.setHardBreak() : true),
      "Shift-Enter": ({ editor }) => (kind === "quote" ? editor.commands.setHardBreak() : true),
    }),
  });

const OFF = { heading: false, blockquote: false, codeBlock: false, code: false, horizontalRule: false, strike: false, undoRedo: false, dropcursor: false, gapcursor: false, trailingNode: false } as const;
const LINK = { openOnClick: false, autolink: true, linkOnPaste: true, HTMLAttributes: { target: null, rel: null, class: "gw-link" } } as const;

function extensionsFor(kind: RichKind, merge: boolean) {
  const fields = merge ? [MergeField] : [];
  if (kind === "rich") return [StarterKit.configure({ ...OFF, link: LINK }), ...fields];
  if (kind === "quote") return [StarterKit.configure({ ...OFF, document: false, bulletList: false, orderedList: false, listItem: false, listKeymap: false, link: LINK }), OneParagraph, ...fields, enterKey("quote")];
  return [
    StarterKit.configure({ ...OFF, document: false, bulletList: false, orderedList: false, listItem: false, listKeymap: false, bold: false, italic: false, underline: false, link: false, hardBreak: false }),
    OneParagraph,
    ...fields,
    enterKey("line"),
  ];
}

/** Takes out what the document format does not keep (empty attributes, a link's target and rel). */
function clean(node: JSONContent): JSONContent {
  const out: JSONContent = { type: node.type };
  if (node.type === "mergeField") {
    const { field, key, fallback } = node.attrs ?? {};
    out.attrs = { field, ...(key ? { key } : {}), fallback };
    return out;
  }
  if (node.type === "orderedList" && node.attrs?.start && node.attrs.start !== 1) out.attrs = { start: node.attrs.start };
  if (node.text !== undefined) out.text = node.text;
  if (node.marks?.length) out.marks = node.marks.map((m) => (m.type === "link" ? { type: "link", attrs: { href: m.attrs?.href } } : { type: m.type }));
  if (node.content?.length) out.content = node.content.map(clean);
  return out;
}

function toEditor(kind: RichKind, value: RichValue): JSONContent {
  if (kind === "rich") return value as JSONContent;
  const inline = value as ReadonlyArray<InlineNode | PlainInline>;
  return { type: "doc", content: [{ type: "paragraph", ...(inline.length ? { content: inline as JSONContent[] } : {}) }] };
}

function fromEditor(kind: RichKind, json: JSONContent): RichValue {
  const doc = clean(json);
  if (kind === "rich") return { type: "doc", content: (doc.content ?? [{ type: "paragraph" }]) as RichTextValue["content"] };
  return (doc.content?.[0]?.content ?? []) as InlineNode[];
}

export function commandsFor(editor: Editor | null): EditorCommands {
  return {
    isActive: (command, attrs) => Boolean(editor && (command === "heading" ? editor.isActive("heading", attrs) : editor.isActive(command))),
    can: (command) => {
      if (!editor || !editor.isEditable) return false;
      const can = editor.can().chain().focus();
      switch (command) {
        case "bold":
          return can.toggleBold().run();
        case "italic":
          return can.toggleItalic().run();
        case "underline":
          return can.toggleUnderline().run();
        case "bulletList":
          return can.toggleBulletList().run();
        case "orderedList":
          return can.toggleOrderedList().run();
        case "link":
          return !editor.state.selection.empty || editor.isActive("link");
        case "unlink":
          return editor.isActive("link");
        default:
          return false;
      }
    },
    run: (command, attrs) => {
      if (!editor) return;
      const chain = editor.chain().focus();
      if (command === "bold") chain.toggleBold().run();
      else if (command === "italic") chain.toggleItalic().run();
      else if (command === "underline") chain.toggleUnderline().run();
      else if (command === "bulletList") chain.toggleBulletList().run();
      else if (command === "orderedList") chain.toggleOrderedList().run();
      else if (command === "link" && attrs?.href) chain.extendMarkRange("link").setLink({ href: attrs.href }).run();
      else if (command === "unlink") chain.extendMarkRange("link").unsetLink().run();
    },
    linkAt: () => (editor?.isActive("link") ? (editor.getAttributes("link").href as string | undefined) : undefined),
  };
}

export function insertMergeField(editor: Editor, attrs: { field: MergeFieldName; key?: string; fallback: string }): void {
  editor.chain().focus().insertContent({ type: "mergeField", attrs: { field: attrs.field, key: attrs.key ?? null, fallback: attrs.fallback } }).run();
}

export function RichText({
  kind,
  value,
  onChange,
  onActivate,
  label,
  placeholder,
  className,
  style,
  merge = true,
  onEnterAtEmptyEnd,
  onBackspaceWhenEmpty,
}: {
  kind: RichKind;
  value: RichValue;
  onChange: (value: RichValue) => void;
  onActivate?: (editor: Editor, kind: RichKind) => void;
  /** "Heading, block 1". */
  label: string;
  placeholder: string;
  className?: string;
  style?: CSSProperties;
  /** False for words anyone reads (a web page's), which name no contact. */
  merge?: boolean;
  /**
   * Enter in an empty last paragraph (not in a list): the paragraph goes and this is called. Left out,
   * Enter is Enter.
   */
  onEnterAtEmptyEnd?: () => void;
  /** Backspace in a text with nothing in it. Left out, Backspace is Backspace. */
  onBackspaceWhenEmpty?: () => void;
}) {
  const last = useRef<string>(JSON.stringify(value));
  // The keys read the latest handlers: the editor's own options are fixed for its life.
  const keys = useRef({ onEnterAtEmptyEnd, onBackspaceWhenEmpty });
  keys.current = { onEnterAtEmptyEnd, onBackspaceWhenEmpty };
  const [empty, setEmpty] = useState(false);
  // One set of extensions for the editor's life: a new set each render would make Tiptap build the editor
  // again.
  const extensions = useMemo(() => extensionsFor(kind, merge), [kind, merge]);
  const editor = useEditor({
    immediatelyRender: false, // required under Next's server render: no hydration mismatch
    extensions,
    content: toEditor(kind, value),
    editorProps: {
      attributes: { role: "textbox", "aria-multiline": kind === "line" ? "false" : "true", "aria-label": label, class: "growth-mail-edit" },
      handleKeyDown: (view, event) => {
        if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return false;
        const { state } = view;
        const { $from, empty } = state.selection;
        if (event.key === "Enter" && kind === "rich" && keys.current.onEnterAtEmptyEnd && empty) {
          // A paragraph straight under the document (not a list item's), the last one, with nothing in it.
          if ($from.depth !== 1 || $from.parent.type.name !== "paragraph" || $from.parent.content.size !== 0 || $from.index(0) !== state.doc.childCount - 1) return false;
          if (state.doc.childCount > 1) view.dispatch(state.tr.delete($from.before(), $from.after()));
          keys.current.onEnterAtEmptyEnd();
          return true;
        }
        if (event.key === "Backspace" && keys.current.onBackspaceWhenEmpty && empty && state.doc.textContent === "" && state.doc.childCount === 1 && state.doc.firstChild?.type.name === "paragraph") {
          keys.current.onBackspaceWhenEmpty();
          return true;
        }
        return false;
      },
    },
    onCreate: ({ editor }) => setEmpty(editor.isEmpty),
    onFocus: ({ editor }) => onActivate?.(editor as Editor, kind),
    onUpdate: ({ editor }) => {
      setEmpty(editor.isEmpty);
      const next = fromEditor(kind, editor.getJSON());
      const text = JSON.stringify(next);
      if (text === last.current) return;
      last.current = text;
      onChange(next);
    },
  });
  // A change from outside (Undo, a draft accepted) reaches the text without moving the caret when nothing
  // changed.
  useEffect(() => {
    if (!editor) return;
    const text = JSON.stringify(value);
    if (text === last.current) return;
    last.current = text;
    editor.commands.setContent(toEditor(kind, value), { emitUpdate: false });
    setEmpty(editor.isEmpty);
  }, [editor, kind, value]);
  return (
    <div className={className} style={style} data-empty={empty || undefined} data-placeholder={placeholder}>
      <EditorContent editor={editor} />
    </div>
  );
}
