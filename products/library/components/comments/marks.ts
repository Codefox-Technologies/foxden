/**
 * A live doc's threads drawn as decorations, never as text. A thread is placed by its Yjs relative
 * positions while they hold anything, otherwise by its quote found once in this copy of the doc, else not
 * at all; a detached one is never marked. Marks are placed again when the threads or the active one
 * change, and a moment after typing stops; between those they are mapped through each edit.
 */
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type { CollabProvider } from "@/lib/collab/client";
import type { LiveThread } from "@/lib/comments/live";
import { heldBy, type LiveText } from "@/lib/comments/positions";
import { findAnchor, plainText, rangeOf } from "@/lib/comments/quote";
import { YDOC_FRAGMENT } from "@/lib/doc/codec";

export interface ThreadsBridge {
  active: string | null;
  pending: { start: string; end: string } | null;
  placed: ReadonlyMap<string, { from: number; to: number }>;
  /** Counts each time someone asks to see a thread (a click on its mark), whether or not it was active already. */
  reveals: number;
  /** The start of the passage in the mounted editor, including where two marks overlap. */
  passage(id: string): Element | null;
  setActive(id: string | null): void;
  /** Makes the thread active and asks for its card to be shown. */
  reveal(id: string): void;
  setPending(positions: { start: string; end: string } | null): void;
  subscribe(fn: () => void): () => void;
}

type Bridge = ThreadsBridge & { setPlaced(next: Map<string, { from: number; to: number }>): void };
const bridges = new WeakMap<CollabProvider, Bridge>();

export function threadsBridge(provider: CollabProvider): ThreadsBridge {
  return bridgeOf(provider);
}

function bridgeOf(provider: CollabProvider): Bridge {
  let bridge = bridges.get(provider);
  if (!bridge) {
    const listeners = new Set<() => void>();
    const tell = () => listeners.forEach((fn) => fn());
    const b = {
      active: null as string | null,
      pending: null as { start: string; end: string } | null,
      reveals: 0,
      placed: new Map<string, { from: number; to: number }>() as ReadonlyMap<string, { from: number; to: number }>,
      passage: (_id: string): Element | null => null,
      setActive(id: string | null) {
        if (b.active === id) return;
        b.active = id;
        tell();
      },
      reveal(id: string) {
        b.active = id;
        b.reveals++;
        tell();
      },
      setPending(positions: { start: string; end: string } | null) {
        if (b.pending === positions) return;
        b.pending = positions;
        tell();
      },
      setPlaced(next: Map<string, { from: number; to: number }>) {
        const same = next.size === b.placed.size && [...next].every(([id, r]) => b.placed.get(id)?.from === r.from && b.placed.get(id)?.to === r.to);
        if (same) return;
        b.placed = next;
        tell();
      },
      subscribe(fn: () => void) {
        listeners.add(fn);
        return () => void listeners.delete(fn);
      },
    };
    bridge = b;
    bridges.set(provider, b);
  }
  return bridge;
}

function placeThreads(
  state: EditorState,
  provider: CollabProvider,
  threads: readonly LiveThread[],
  pending: { start: string; end: string } | null = null,
): Map<string, { from: number; to: number }> {
  const out = new Map<string, { from: number; to: number }>();
  const binding = ySyncPluginKey.getState(state)?.binding;
  const texts = threads.filter((t) => t.kind === "text" && t.state === "anchored" && t.quote);
  if (texts.length === 0 && !pending) return out;
  const plain = plainText(state.doc);
  const live: LiveText | null = binding ? { ydoc: provider.doc, fragment: provider.doc.getXmlFragment(YDOC_FRAGMENT), doc: state.doc, mapping: binding.mapping, plain } : null;
  for (const t of texts) {
    const held = live && t.positions ? heldBy(live, t.positions) : null;
    if (held) {
      out.set(t.id, rangeOf(plain, held.start, held.end));
      continue;
    }
    const f = findAnchor(plain.text, t.quote!, t.before, t.after);
    if (f.found === "one") out.set(t.id, rangeOf(plain, f.start, f.end));
  }
  const started = live && pending ? heldBy(live, pending) : null;
  if (started) out.set(PENDING, rangeOf(plain, started.start, started.end));
  return out;
}

const key = new PluginKey<DecorationSet>("libraryComments");
const PENDING = "new";
const SETTLE_MS = 250;

function decorate(state: EditorState, placed: ReadonlyMap<string, { from: number; to: number }>, active: string | null): DecorationSet {
  const size = state.doc.content.size;
  const marks = [...placed]
    .filter(([, r]) => r.from < r.to && r.to <= size)
    .map(([id, r]) => Decoration.inline(r.from, r.to, { class: id === active || id === PENDING ? "lib-comment-mark lib-comment-mark-active" : "lib-comment-mark", "data-thread": id }, { thread: id }));
  return DecorationSet.create(state.doc, marks);
}

export function commentMarks(provider: CollabProvider) {
  const bridge = bridgeOf(provider);
  return [
    Extension.create({
      name: "libraryComments",
      addProseMirrorPlugins() {
        return [
          new Plugin<DecorationSet>({
            key,
            state: {
              init: () => DecorationSet.empty,
              apply: (tr, set) => (tr.getMeta(key) as DecorationSet | undefined) ?? (tr.docChanged ? set.map(tr.mapping, tr.doc) : set),
            },
            view(view) {
              // Read the mapped decoration, since typing can move it before the panel gets fresh positions.
              const passage = (id: string) => {
                const mark = key.getState(view.state)?.find(undefined, undefined, (spec) => spec.thread === id)[0];
                if (!mark) return null;
                const { node } = view.domAtPos(mark.from, 1);
                return (node instanceof Element ? node : node.parentElement)?.closest(".lib-comment-mark") ?? null;
              };
              bridge.passage = passage;
              let timer: ReturnType<typeof setTimeout> | null = null;
              let drawn = provider.snapshot.comments;
              let shown = [bridge.active, bridge.pending];
              const redraw = () => {
                timer = null;
                if (view.isDestroyed) return;
                const placed = placeThreads(view.state, provider, provider.snapshot.comments, bridge.pending);
                bridge.setPlaced(new Map([...placed].filter(([id]) => id !== PENDING)));
                view.dispatch(view.state.tr.setMeta(key, decorate(view.state, placed, bridge.active)));
              };
              const soon = (ms = 0) => {
                if (timer) clearTimeout(timer);
                timer = setTimeout(redraw, ms);
              };
              // The threads and the active one change inside other transactions: each redraw is its own, after.
              const offThreads = provider.subscribe(() => {
                if (provider.snapshot.comments === drawn) return;
                drawn = provider.snapshot.comments;
                soon();
              });
              const offActive = bridge.subscribe(() => {
                if (bridge.active === shown[0] && bridge.pending === shown[1]) return;
                shown = [bridge.active, bridge.pending];
                soon();
              });
              soon();
              return {
                update(v, prev) {
                  if (!v.state.doc.eq(prev.doc)) soon(SETTLE_MS);
                },
                destroy() {
                  if (timer) clearTimeout(timer);
                  offThreads();
                  offActive();
                  // A suggestion draft replaces the live editor and has no comment marks.
                  if (bridge.passage === passage) {
                    bridge.passage = () => null;
                    bridge.setPlaced(new Map());
                  }
                },
              };
            },
            props: {
              decorations: (state) => key.getState(state),
              handleClick(view, pos) {
                const found = key.getState(view.state)?.find(pos, pos) ?? [];
                const thread = (found[0]?.spec as { thread?: string } | undefined)?.thread;
                if (thread && thread !== PENDING) bridge.reveal(thread);
                return false;
              },
            },
          }),
        ];
      },
    }),
  ];
}
