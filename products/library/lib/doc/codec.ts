/**
 * The markdown codec: the one place a doc changes shape between markdown (what is stored, what
 * agents read and write, what export holds: design §6.1), a ProseMirror document (what the editor
 * edits) and a Yjs document (what live co-editing syncs, on the XML fragment named `default`).
 *
 * The schema is the editor's own (lib/editor/extensions.ts), so what the server writes is what the
 * editor binds to. Markdown goes through markdown-it with GFM's tables, strikethrough, task items
 * and autolinks, and back through the codec's own writer (lib/editor/markdown). markdown-it, not
 * TipTap's markdown package or remark, because its tokens carry line maps and markers and its
 * block rules can be wrapped to note the rest, which is what lets an unchanged block be written
 * back byte for byte and an edited one change only its own lines (§6.1's round-trip tests); its
 * inline parser is also what the writer checks every canonical line against.
 *
 * Yjs goes through @tiptap/y-tiptap, the binding TipTap's Collaboration extension uses in the
 * browser: one binding on both sides, so the Y.XmlFragment the server writes is exactly the one
 * the editor reads and edits (lib/doc/binding.test.ts proves it).
 */
import { getSchema } from "@tiptap/core";
import { prosemirrorToYXmlFragment, updateYFragment, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import type { Node, Schema } from "@tiptap/pm/model";
import * as Y from "yjs";
import { documentExtensions } from "../editor/extensions";
import { parseMarkdown } from "../editor/markdown/parse";
import { isEmptyParagraph, serializeDoc } from "../editor/markdown/serialize";
import { diffComm } from "./diff";

/** The Yjs XML fragment a doc lives in (also the name TipTap's collaboration extension defaults to). */
export const YDOC_FRAGMENT = "default";

export const schema: Schema = getSchema(documentExtensions());

export function markdownToDoc(md: string): Node {
  return parseMarkdown(schema, md);
}

export function docToMarkdown(doc: Node): string {
  return serializeDoc(doc);
}

/** `ydoc` (a fresh one unless given) holding `md`. */
export function markdownToYDoc(md: string, ydoc: Y.Doc = new Y.Doc()): Y.Doc {
  prosemirrorToYXmlFragment(markdownToDoc(md), ydoc.getXmlFragment(YDOC_FRAGMENT));
  return ydoc;
}

/** An empty fragment (a page opened before anything was written or typed in it) is an empty doc: "". */
export function yDocToMarkdown(ydoc: Y.Doc): string {
  const fragment = ydoc.getXmlFragment(YDOC_FRAGMENT);
  return fragment.length === 0 ? "" : docToMarkdown(yXmlFragmentToProseMirrorRootNode(fragment, schema));
}

/**
 * Makes `ydoc` hold `md` with the smallest set of block changes (the binding's `updateYFragment`,
 * in one Yjs transaction): unchanged blocks keep their Yjs identity, and with it the cursors and
 * comment anchors in them (§6.5 point 4, §6.8). A live block is unchanged when it reads back through
 * markdown as the block `md` has in its place: it is kept as it is, with whatever markdown cannot
 * hold (a space at the end of the paragraph someone is typing in, a line break at its end), so a
 * write that merged cleanly takes nothing from under a person typing. Empty paragraphs in the live
 * doc (blank lines a person typed) stay where they are: markdown says nothing about them, so a write
 * neither removes them nor lets them shift which block matches which. A caller that tags the change
 * wraps this in its own `ydoc.transact(fn, origin)`.
 */
export function applyMarkdownToYDoc(ydoc: Y.Doc, md: string): void {
  const fragment = ydoc.getXmlFragment(YDOC_FRAGMENT);
  const next = markdownToDoc(md);
  updateYFragment(ydoc, fragment, keepLiveBlocks(liveDoc(fragment), next), { mapping: new Map(), isOMark: new Map() });
}

/**
 * The source attributes that say where a block sits rather than what it says (lib/editor/extensions.ts):
 * the blank lines before it, and what follows it when it is the doc's last. They change when a
 * neighbour comes or goes, so they are no part of a block's identity.
 */
const POSITIONAL_ATTRS = ["gap", "end"];

/** A top-level block's identity, for matching one doc's blocks with another's: equal keys say the same thing the same way, wherever they sit. */
export function blockKey(node: Node): string {
  const json = node.toJSON() as { attrs?: Record<string, unknown> };
  if (json.attrs) json.attrs = Object.fromEntries(Object.entries(json.attrs).filter(([k]) => !POSITIONAL_ATTRS.includes(k)));
  return JSON.stringify(json);
}

/** The live doc, or null when there is none to keep anything of (a fresh fragment, or one that is not a valid doc). */
function liveDoc(fragment: Y.XmlFragment): Node | null {
  if (fragment.length === 0) return null;
  try {
    return yXmlFragmentToProseMirrorRootNode(fragment, schema);
  } catch {
    return null;
  }
}

/**
 * A kept live block where the incoming one sits: the live block's own content (what markdown cannot
 * hold, such as a trailing space, stays), with the incoming block's place in the doc (`POSITIONAL_ATTRS`:
 * the blank lines before it, and the doc's ending when it is last), which the match ignored.
 */
function withPlace(kept: Node, incoming: Node): Node {
  const attrs = { ...kept.attrs };
  let moved = false;
  for (const key of POSITIONAL_ATTRS) {
    if (key in attrs && attrs[key] !== incoming.attrs[key]) {
      attrs[key] = incoming.attrs[key];
      moved = true;
    }
  }
  return moved ? kept.type.create(attrs, kept.content, kept.marks) : kept;
}

/**
 * `next`, with each block that a live block reads back as replaced by that live block, and `live`'s
 * empty paragraphs put back after the blocks they followed. Blocks are matched by the bounded diff
 * (lib/doc/diff.ts); two docs too different for it take `next` as it is.
 */
function keepLiveBlocks(live: Node | null, next: Node): Node {
  if (!live) return next;
  const blocks: Node[] = [];
  const after = new Map<number, Node[]>();
  live.forEach((node) => {
    if (!isEmptyParagraph(node)) blocks.push(node);
    else if (after.has(blocks.length - 1)) after.get(blocks.length - 1)!.push(node);
    else after.set(blocks.length - 1, [node]);
  });
  const incoming: Node[] = [];
  next.forEach((node) => { if (!isEmptyParagraph(node)) incoming.push(node); });
  // What each live block reads back as: the live doc written and read again. A written doc keeps its
  // top-level blocks apart (lib/editor/markdown/structure.test.ts); should it not, blocks match as they are.
  const back: Node[] = [];
  markdownToDoc(docToMarkdown(live)).forEach((node) => { if (!isEmptyParagraph(node)) back.push(node); });
  const chunks = diffComm((back.length === blocks.length ? back : blocks).map(blockKey), incoming.map(blockKey));
  if (!chunks) return next;
  const out: Node[] = [...(after.get(-1) ?? [])];
  let i = 0;
  let j = 0;
  for (const chunk of chunks) {
    if ("common" in chunk) {
      for (let k = 0; k < chunk.common.length; k++, i++, j++) out.push(withPlace(blocks[i]!, incoming[j]!), ...(after.get(i) ?? []));
      continue;
    }
    // A changed block: the new one goes first, so the empty paragraphs after the old one stay after it.
    out.push(...incoming.slice(j, (j += chunk.buffer2.length)));
    for (let k = 0; k < chunk.buffer1.length; k++, i++) out.push(...(after.get(i) ?? []));
  }
  const frontmatter = out.findIndex((node) => node.type.name === "frontmatter");
  if (frontmatter > 0) out.unshift(...out.splice(frontmatter, 1));
  if (!out.some((node) => node.type.name !== "frontmatter")) out.push(schema.nodes.paragraph!.create());
  return schema.nodes.doc!.createChecked(null, out);
}
