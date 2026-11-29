"use client";
/**
 * Comments on a live doc (design §6.8): what they add to the live page
 * (components/live/LivePage.tsx), which asks for it once per render and draws it where it goes:
 * - `extensions`: the threads' marks in the doc (./marks.ts), made once with the provider;
 * - `selectionActions`: "Comment" in the toolbar a selection opens, read-only pages included;
 * - `keys`: Cmd/Ctrl+Shift+M (`Mod-Shift-m`), as in Notion;
 * - `panel`: the threads, a rail beside the doc on a desk and a sheet on a phone, drawn after the editor.
 *
 * The threads themselves are the provider's (`snapshot.comments`). `canComment` is the page view's
 * decision from the space's setting (lib/spaces/collaboration.ts), `canEdit` the live edit right (which is
 * also the right to resolve anyone's thread).
 *
 * Starting a thread takes the selection as the passage's quote, with its context and its positions in this
 * copy of the doc (lib/comments/positions.ts), and opens a card for it at the top of the threads; the server
 * finds it again under the page lock before it keeps it. A thread opened by its address (`#thread-<id>`)
 * or by a click on its mark is the active one: its mark is drawn darker, and its card is brought into view.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Extensions } from "@tiptap/core";
import type { Editor } from "@tiptap/react";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { startThreadAction } from "@/app/(app)/p/[id]/comments/actions";
import type { EditorKeys } from "@/components/editor/behaviour";
import type { CollabProvider } from "@/lib/collab/client";
import { useCollabStatus } from "@/lib/collab/react";
import type { LiveThread } from "@/lib/comments/live";
import { positionsFor } from "@/lib/comments/positions";
import { offsetsOf, plainText, quoteAt } from "@/lib/comments/quote";
import { YDOC_FRAGMENT } from "@/lib/doc/codec";
import { newKey } from "@/components/new-key";
import { Icon } from "@/packages/brand/react/icons";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { commentMarks, threadsBridge } from "./marks";
import { ThreadPanel } from "./ThreadPanel";
import { focusThread, said } from "./ThreadCard";
import { useCommentViewer } from "./viewer";

export interface LiveCommentsInput {
  pageId: string;
  /** Null until the page's provider is made. */
  provider: CollabProvider | null;
  canEdit: boolean;
  canComment: boolean;
}

export interface LiveComments {
  extensions: Extensions;
  selectionActions?: (editor: Editor) => ReactNode;
  keys?: EditorKeys;
  panel: ReactNode;
  /** The bar's switch for the comments: how many are open, and the column (a phone's sheet) opened and closed. */
  barItem: ReactNode;
}

/** Wide enough for the column beside the doc (the shell's own rail included); narrower, the threads are a sheet. */
export const RAIL_QUERY = "(min-width: 1200px)";

/**
 * The comments' place in the page's own column beside the reading card (`#lib-read-comments`, app/(app)/p/[id]/page.tsx),
 * found once the page is drawn; where a page has no such column (a folder's text), they stay where they are drawn.
 */
function InColumn({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null | undefined>(undefined);
  useEffect(() => setSlot(document.getElementById("lib-read-comments")), []);
  if (slot === undefined) return null;
  return slot ? createPortal(children, slot) : <>{children}</>;
}

function useWide(): boolean {
  return useSyncExternalStore(
    (fn) => {
      const q = window.matchMedia(RAIL_QUERY);
      q.addEventListener("change", fn);
      return () => q.removeEventListener("change", fn);
    },
    () => window.matchMedia(RAIL_QUERY).matches,
    () => true,
  );
}

const NO_BRIDGE = { active: null, pending: null, reveals: 0, placed: new Map(), setActive: () => {}, reveal: () => {}, setPending: () => {}, subscribe: () => () => {} };

/** A thread being started: its passage as the browser found it, and the key its write keeps for a retry. */
interface Started {
  quote: string;
  before: string;
  after: string;
  positions: { start: string; end: string } | null;
  key: string;
}

/** The selection in `editor` as a thread's passage, or null when it holds no text. */
function passageOf(editor: Editor, provider: CollabProvider): Omit<Started, "key"> | null {
  const { from, to, empty } = editor.state.selection;
  if (empty) return null;
  const plain = plainText(editor.state.doc);
  const range = offsetsOf(plain, from, to);
  if (!range) return null;
  const q = quoteAt(plain.text, range.start, range.end);
  if (!q.quote.trim()) return null;
  const binding = ySyncPluginKey.getState(editor.state)?.binding;
  const positions = binding ? positionsFor({ fragment: provider.doc.getXmlFragment(YDOC_FRAGMENT), mapping: binding.mapping, plain }, range.start, range.end) : null;
  return { ...q, positions };
}

export function useLiveComments({ pageId, provider, canEdit, canComment }: LiveCommentsInput): LiveComments {
  const extensions = useMemo(() => (provider ? commentMarks(provider) : []), [provider]);
  const { comments: threads } = useCollabStatus(provider);
  const bridge = provider ? threadsBridge(provider) : NO_BRIDGE;
  const subscribe = useCallback((fn: () => void) => bridge.subscribe(fn), [bridge]);
  const active = useSyncExternalStore(subscribe, () => bridge.active, () => null);
  const placed = useSyncExternalStore(subscribe, () => bridge.placed, () => NO_BRIDGE.placed);
  const reveals = useSyncExternalStore(subscribe, () => bridge.reveals, () => 0);
  const me = useCommentViewer();
  const wide = useWide();
  const [sheet, setSheet] = useState(false);
  const [opened, setOpened] = useState(false);
  const [started, setStarted] = useState<Started | null>(null);

  // A thread named by the address, now and whenever it changes.
  useEffect(() => {
    const read = () => {
      const id = /^#thread-([\w-]+)$/.exec(window.location.hash)?.[1];
      if (id) bridge.reveal(id);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [bridge]);
  // A thread someone asked to see (its mark, its address): its card in view, in the rail or in the sheet,
  // opened for it, once its thread has arrived.
  const shown = useRef(0);
  useEffect(() => {
    if (reveals === shown.current || !active || !threads.some((t) => t.id === active)) return;
    shown.current = reveals;
    setOpened(true);
    if (!wide) setSheet(true);
    requestAnimationFrame(() => document.getElementById(`thread-${active}`)?.scrollIntoView({ block: "nearest" }));
  }, [reveals, active, wide, threads]);

  const begin = (editor: Editor): boolean => {
    if (!provider || !canComment) return false;
    const passage = passageOf(editor, provider);
    if (!passage) return false;
    setStarted({ ...passage, key: newKey() });
    bridge.setActive(null);
    // The passage stays marked while the comment is written; the selection and its toolbar go.
    bridge.setPending(passage.positions);
    editor.commands.setTextSelection(editor.state.selection.to);
    if (!wide) setSheet(true);
    return true;
  };

  // In the doc's order: marked passages first, by where they are; then the rest as they came.
  const ordered = useMemo(() => {
    const at = (t: LiveThread) => placed.get(t.id)?.from ?? Number.MAX_SAFE_INTEGER;
    return threads.map((t, i) => ({ t, i })).sort((a, b) => at(a.t) - at(b.t) || a.i - b.i).map((x) => x.t);
  }, [threads, placed]);
  const placedIds = useMemo(() => new Set(placed.keys()), [placed]);

  const list = (
    <ThreadPanel
      pageId={pageId}
      threads={ordered}
      me={me}
      canComment={canComment}
      canModerate={canEdit}
      active={active}
      onActivate={(id) => bridge.setActive(id)}
      placed={placedIds}
      empty={canComment ? "Select some text and press Comment." : "Only the people who can edit this space can comment on its pages."}
      draft={
        started && {
          quote: started.quote,
          label: "Your comment",
          onCancel: () => {
            setStarted(null);
            bridge.setPending(null);
          },
          onSubmit: async (body) => {
            const { key, ...anchor } = started;
            const result = await startThreadAction({ pageId, body, anchor: { kind: "text", ...anchor }, idempotencyKey: key });
            if (!said(result)) return false;
            setStarted(null);
            bridge.setPending(null);
            if (result.threadId) {
              bridge.setActive(result.threadId);
              focusThread(result.threadId);
            }
            return true;
          },
        }
      }
    />
  );

  // Nothing to read and nothing to write (a reader the space keeps from commenting, a page in the trash): nothing drawn.
  // The column opens by itself the first time there is something in it (a thread that arrives, one being started), and
  // is the reader's to close and open after that with the bar's Comments (owner: with a comment on the
  // page the column could not be put away, and with none its only way in was hidden until the bar was hovered).
  const arrived = useRef(false);
  useEffect(() => {
    if (started || (threads.length > 0 && !arrived.current)) setOpened(true);
    if (threads.length > 0) arrived.current = true;
  }, [threads.length, started]);
  const folded = !opened && !started;
  const drawn = !!provider && (threads.length > 0 || canComment || !!started);
  const panel = !drawn ? null : wide ? (
    folded ? null : (
      <InColumn>
        <aside className="lib-comments-rail" aria-label="Comments">
          {list}
        </aside>
      </InColumn>
    )
  ) : (
    <>
      <Drawer open={sheet} onClose={() => setSheet(false)} aria-label="Comments" className="lib-comments-sheet">
        <DrawerHeader title="Comments" closeLabel="Close comments" />
        {list}
      </Drawer>
    </>
  );

  const open = threads.length;
  const barItem = drawn ? (
    <button
      type="button"
      className="fx-editor-tool"
      aria-label={open ? `Comments ${open} open` : "Comments"}
      aria-expanded={wide ? !folded : sheet}
      onClick={() => (wide ? setOpened(folded) : setSheet(true))}
    >
      <Icon name="message-square" />
      <span className="lib-wide-label">Comments</span>{" "}
      {open > 0 && <span className="lib-bar-count">{open}</span>}
    </button>
  ) : null;

  return {
    barItem,
    extensions,
    selectionActions: canComment && provider
      ? (editor) => (
          <button type="button" className="fx-editor-tool" data-editor-tool="" title="Comment (Cmd/Ctrl+Shift+M)" aria-keyshortcuts="Meta+Shift+M Control+Shift+M" onMouseDown={(e) => e.preventDefault()} onClick={() => begin(editor)}>
            <Icon name="message-square" />
            <span>Comment</span>
          </button>
        )
      : undefined,
    keys: canComment ? { "Mod-Shift-m": (editor) => begin(editor) } : undefined,
    panel,
  };
}
