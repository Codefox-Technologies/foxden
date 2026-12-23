/**
 * Each open clash's live side is marked block by block, with its card right after it. `start` and `end`
 * are Yjs relative positions on the doc's top-level fragment, whose children are the editor's top-level
 * blocks one for one, so they move as anyone types.
 */
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import * as Y from "yjs";
import type { LiveClash } from "@/lib/collab/protocol";
import { YDOC_FRAGMENT } from "@/lib/doc/codec";

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/**
 * The top-level blocks [from, to), or null when this copy cannot place it (the update it points into has
 * not arrived, or its blocks were deleted).
 */
export function locateClash(doc: Y.Doc, clash: Pick<LiveClash, "start" | "end">): { from: number; to: number } | null {
  const fragment = doc.getXmlFragment(YDOC_FRAGMENT);
  const at = (b64: string) => Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(bytes(b64)), doc);
  const start = at(clash.start);
  const end = at(clash.end);
  if (!start || !end || start.type !== fragment || end.type !== fragment) return null;
  return { from: start.index, to: Math.max(end.index, start.index) };
}

export interface ClashSource {
  clashes(): readonly LiveClash[];
  subscribe(fn: () => void): () => void;
  /** The element a clash's card is drawn in, the same one every time for one clash. */
  slot(id: string): HTMLElement;
}

const key = new PluginKey("libraryClashes");

export function clashMarks(doc: Y.Doc, source: ClashSource) {
  return Extension.create({
    name: "libraryClashes",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key,
          view(view) {
            // The source changes inside other transactions (a Yjs update the editor is applying), so
            // the redraw is its own transaction, after, and only when the clashes themselves changed.
            let drawn = source.clashes();
            const unsubscribe = source.subscribe(() => {
              if (source.clashes() === drawn) return;
              drawn = source.clashes();
              queueMicrotask(() => {
                if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, true));
              });
            });
            return { destroy: unsubscribe };
          },
          props: {
            decorations(state) {
              const clashes = source.clashes();
              if (clashes.length === 0) return null;
              const starts: number[] = [];
              state.doc.forEach((_node, offset) => void starts.push(offset));
              starts.push(state.doc.content.size);
              const marks: Decoration[] = [];
              for (const clash of clashes) {
                const at = locateClash(doc, clash);
                if (!at || at.to > state.doc.childCount) continue;
                for (let i = at.from; i < at.to; i++) marks.push(Decoration.node(starts[i]!, starts[i + 1]!, { class: "lib-clash-live", "data-clash": clash.id }));
                marks.push(Decoration.widget(starts[at.to]!, () => source.slot(clash.id), { key: `clash-${clash.id}`, side: -1, stopEvent: () => true, ignoreSelection: true }));
              }
              return DecorationSet.create(state.doc, marks);
            },
          },
        }),
      ];
    },
  });
}
