/**
 * A live doc's comment threads drawn in it (design §6.8): each anchored passage marked as a decoration,
 * never as text, placed by the thread's Yjs relative positions so it moves with the text, as
 * components/live/clash-marks.ts places a clash. The threads are the provider's (`snapshot.comments`,
 * which the collab service sends). Made once with the provider, as the editor's extensions are.
 *
 * - **Where.** A thread's positions, resolved through the editor's own binding, while they hold anything
 *   (people typing inside a passage move its mark with them; the next version cut decides whether it still
 *   holds its quote); otherwise its quote found once in this copy of the doc (lib/comments/quote.ts); else
 *   it is not marked, and the panel says so. A detached thread is never marked.
 * - **When.** Again when the threads change, when one is made active, and a moment after typing stops;
 *   between those the marks are mapped through each edit, as ProseMirror maps any decoration.
 * - **Talking to the panel** (`threadsBridge(provider)`): which thread is active (a click on a mark makes
 *   it so, and the panel's card shows it), and which threads are marked now.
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

/** What the marks and the panel share for one provider. */
export interface ThreadsBridge {
  active: string | null;
  /** The passage of a thread being started, marked while its comment is written. */
  pending: { start: string; end: string } | null;
  /** Each marked thread's range in the editor now. */
  placed: ReadonlyMap<string, { from: number; to: number }>;
  /** Counts each time someone asks to see a thread (a click on its mark), whether or not it was active already. */
  reveals: number;
  setActive(id: string | null): void;
  /** Makes the thread active and asks for its card to be shown. */
  reveal(id: string): void;
  setPending(positions: { start: string; end: string } | null): void;
  subscribe(fn: () => void): () => void;
}

type Bridge = ThreadsBridge & { setPlaced(next: Map<string, { from: number; to: number }>): void };
const bridges = new WeakMap<CollabProvider, Bridge>();

/** The one bridge for this provider, made on first use. */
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

/** Where each thread is in this editor's doc now. */
export function placeThreads(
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
/** The id the passage of a thread being started is placed under. */
export const PENDING = "new";
/** How long after the last keystroke the marks are placed again. */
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
