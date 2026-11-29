"use client";

import { useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { Underline } from "@tiptap/extension-underline";
import { Link } from "@tiptap/extension-link";
import {
  Bold,
  Italic,
  Link2,
  List,
  ListOrdered,
  Underline as UnderlineIcon,
  Unlink,
} from "lucide-react";
import { cx } from "@/components/ui";

const EDITABLE_CLASS =
  "min-h-[220px] px-3.5 py-3 text-sm leading-relaxed break-words focus:outline-none [&_a]:text-primary [&_a]:underline [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mb-3 [&_ul]:list-disc [&_ul]:pl-5";

/**
 * WYSIWYG for template bodies, built on Tiptap (headless ProseMirror). Emits
 * HTML through a hidden input (`name`) and `onChange`, so it drops straight
 * into a form-post and the live preview.
 *
 * The editor is configured to ONLY ever produce the tags the server's
 * `sanitizeTemplateHtml` allowlist keeps (p, br, strong, em, u, ul, ol, li, a):
 * every StarterKit node/mark outside that set is disabled, so nothing a user
 * types gets silently stripped on save.
 */
export function RichTextEditor({
  name,
  value,
  onChange,
  ariaLabel,
}: {
  name: string;
  value: string;
  onChange: (html: string) => void;
  ariaLabel?: string;
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");

  const editor = useEditor({
    immediatelyRender: false, // required under Next SSR — avoids a hydration mismatch
    extensions: [
      StarterKit.configure({
        // Disable everything the sanitizer would strip on save.
        heading: false,
        blockquote: false,
        codeBlock: false,
        code: false,
        horizontalRule: false,
        strike: false, // renders <s>, not in the allowlist
        // StarterKit v3 bundles these; we register our own configured copies below.
        link: false,
        underline: false,
      }),
      Underline, // → <u>
      Link.configure({
        openOnClick: false,
        autolink: true,
        protocols: ["http", "https", "mailto"], // match the sanitizer's schemes
        HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
      }),
    ],
    // Seed once. useEditor never re-runs this (no deps), so the caret never jumps.
    content: value,
    onUpdate: ({ editor }) => onChange(editor.getHTML()),
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
        class: EDITABLE_CLASS,
      },
    },
  });

  const linkActive = editor?.isActive("link") ?? false;

  const openLink = () => {
    if (!editor) return;
    setLinkUrl(editor.getAttributes("link").href ?? "");
    setLinkOpen(true);
  };

  const applyLink = () => {
    if (!editor) return;
    const url = linkUrl.trim();
    const chain = editor.chain().focus().extendMarkRange("link");
    if (url) chain.setLink({ href: url }).run();
    else chain.unsetLink().run();
    setLinkOpen(false);
  };

  const removeLink = () => {
    editor?.chain().focus().extendMarkRange("link").unsetLink().run();
    setLinkOpen(false);
  };

  const tools = [
    { icon: Bold, label: "Bold", active: editor?.isActive("bold"), run: () => editor?.chain().focus().toggleBold().run() },
    { icon: Italic, label: "Italic", active: editor?.isActive("italic"), run: () => editor?.chain().focus().toggleItalic().run() },
    { icon: UnderlineIcon, label: "Underline", active: editor?.isActive("underline"), run: () => editor?.chain().focus().toggleUnderline().run() },
    { icon: List, label: "Bulleted list", active: editor?.isActive("bulletList"), run: () => editor?.chain().focus().toggleBulletList().run() },
    { icon: ListOrdered, label: "Numbered list", active: editor?.isActive("orderedList"), run: () => editor?.chain().focus().toggleOrderedList().run() },
    { icon: Link2, label: "Link", active: linkActive, run: openLink },
  ];

  return (
    <div className="overflow-hidden rounded-xl border border-input bg-card shadow-xs focus-within:border-ring focus-within:ring-ring/50 focus-within:ring-[3px]">
      <div className="flex flex-wrap items-center gap-0.5 border-b border-border/60 bg-secondary/40 px-1.5 py-1">
        {tools.map((tool) => (
          <button
            key={tool.label}
            type="button"
            title={tool.label}
            aria-label={tool.label}
            aria-pressed={tool.active ?? false}
            disabled={!editor}
            // Keep the editor's selection when the button takes focus.
            onMouseDown={(e) => e.preventDefault()}
            onClick={tool.run}
            className={cx(
              "fx-press flex size-8 items-center justify-center rounded-lg pointer-coarse:size-10 hover:bg-secondary hover:text-foreground",
              tool.active ? "bg-secondary text-foreground" : "text-muted-foreground",
            )}
          >
            <tool.icon className="size-4" />
          </button>
        ))}
        {linkActive ? (
          <button
            type="button"
            title="Remove link"
            aria-label="Remove link"
            onMouseDown={(e) => e.preventDefault()}
            onClick={removeLink}
            className="fx-press flex size-8 items-center justify-center rounded-lg pointer-coarse:size-10 text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <Unlink className="size-4" />
          </button>
        ) : null}
      </div>
      {linkOpen ? (
        <div className="flex items-center gap-2 border-b border-border/60 bg-secondary/20 px-2 py-1.5">
          <input
            type="url"
            autoFocus
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                applyLink();
              } else if (e.key === "Escape") {
                setLinkOpen(false);
              }
            }}
            placeholder="https://…"
            aria-label="Link URL"
            className="h-7 flex-1 rounded-md border border-input bg-card px-2 text-base focus:border-ring sm:text-xs focus:outline-none"
          />
          <button
            type="button"
            onClick={applyLink}
            className="fx-press h-7 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
          >
            Apply
          </button>
          <button
            type="button"
            onClick={() => setLinkOpen(false)}
            className="fx-press h-7 rounded-md px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            Cancel
          </button>
        </div>
      ) : null}
      <EditorContent editor={editor} />
      <input type="hidden" name={name} value={value} />
    </div>
  );
}
