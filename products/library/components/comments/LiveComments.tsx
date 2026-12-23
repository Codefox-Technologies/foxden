"use client";
/**
 * What comments add to the live page, which draws each part where it goes: `extensions` (made once with
 * the provider), `selectionActions` (read-only pages included), `keys` (Cmd/Ctrl+Shift+M) and `panel`.
 * `canComment` is the page view's decision from the space's setting; `canEdit` is also the right to
 * resolve anyone's thread. The server finds a new thread's passage again under the page lock before it
 * keeps it.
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
import { Button } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/Toaster";
import { Icon } from "@/packages/brand/react/icons";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { commentMarks, threadsBridge } from "./marks";
import { CommentDrafts } from "./Composer";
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
  barItem: ReactNode;
}

/** Wide enough for the column beside the doc (the shell's own rail included); narrower, the threads are a sheet. */
const RAIL_QUERY = "(min-width: 1200px)";

/**
 * Found once the page is drawn; where a page has no such column (a folder's text), they stay where they
 * are drawn.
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

const NO_BRIDGE = { active: null, pending: null, reveals: 0, placed: new Map(), passage: () => null, setActive: () => {}, reveal: () => {}, setPending: () => {}, subscribe: () => () => {} };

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

  // Once per address change, wait for the editor to place the mark before centring it.
  const linked = useRef<string | null>(null);
  useEffect(() => {
    const read = () => {
      const id = /^#thread-([\w-]+)$/.exec(window.location.hash)?.[1];
      linked.current = id ?? null;
      if (id) bridge.reveal(id);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [bridge]);
  const shown = useRef(0);
  useEffect(() => {
    if (reveals === shown.current || !active) return;
    if (!threads.some((t) => t.id === active)) {
      if (linked.current === active && provider?.commentsReceived) {
        shown.current = reveals;
        linked.current = null;
        toast("This comment has been resolved or removed.", { tone: "info" });
      }
      return;
    }
    shown.current = reveals;
    setOpened(true);
    if (!wide) setSheet(true);
    requestAnimationFrame(() => document.getElementById(`thread-${active}`)?.scrollIntoView({ block: "nearest" }));
  }, [reveals, active, wide, threads, provider]);

  useEffect(() => {
    if (!active || linked.current !== active || !placed.has(active)) return;
    const frame = requestAnimationFrame(() => {
      if (linked.current !== active) return;
      linked.current = null;
      bridge.passage(active)?.scrollIntoView({ block: "center", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [bridge, active, placed, reveals]);

  const begin = (editor: Editor): boolean => {
    if (started) {
      if (!wide) setSheet(true);
      return true;
    }
    if (!provider || !canComment) return false;
    const passage = passageOf(editor, provider);
    if (!passage) return false;
    setStarted({ ...passage, key: newKey() });
    bridge.setActive(null);
    bridge.setPending(passage.positions);
    editor.commands.setTextSelection(editor.state.selection.to);
    if (!wide) setSheet(true);
    return true;
  };

  const ordered = useMemo(() => {
    const at = (t: LiveThread) => placed.get(t.id)?.from ?? Number.MAX_SAFE_INTEGER;
    return threads.map((t, i) => ({ t, i })).sort((a, b) => at(a.t) - at(b.t) || a.i - b.i).map((x) => x.t);
  }, [threads, placed]);
  const placedIds = useMemo(() => new Set(placed.keys()), [placed]);

  const anchored = ordered.filter((t) => t.state === "anchored" && !t.resolved && placed.has(t.id));
  const index = anchored.findIndex((t) => t.id === active);
  const jump = (id: string, showCard = false) => {
    const mark = bridge.passage(id);
    if (!mark) return;
    linked.current = null;
    bridge.setActive(id);
    const editor = mark.closest("[data-editor]");
    if (editor?.getAttribute("data-view") === "markdown") editor.querySelector<HTMLButtonElement>("[data-view-switch]")?.click();
    if (!wide) setSheet(false);
    // Let the drawer release focus and the editor redraw its active mark first.
    requestAnimationFrame(() => {
      if (bridge.active !== id) return;
      if (wide && showCard) document.getElementById(`thread-${id}`)?.scrollIntoView({ block: "nearest" });
      bridge.passage(id)?.scrollIntoView({ block: "center", inline: "nearest" });
    });
  };
  const step = (direction: 1 | -1) => {
    const from = index < 0 && direction < 0 ? 0 : index;
    jump(anchored[(from + direction + anchored.length) % anchored.length]!.id, true);
  };

  const list = (
    <ThreadPanel
      pageId={pageId}
      threads={ordered}
      me={me}
      canComment={canComment}
      canModerate={canEdit}
      active={active}
      onActivate={(id) => bridge.setActive(id)}
      onJump={jump}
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
    >
      {anchored.length > 0 && (
        <nav className="lib-thread-panel-head lib-thread-nav" aria-label="Open comments with passages">
          <Button size="sm" variant="ghost" aria-label="Previous open comment" onClick={() => step(-1)}>Previous</Button>
          <span className="lib-thread-count" role="status">{index < 0 ? `${anchored.length} linked` : `${index + 1} of ${anchored.length}`}</span>
          <Button size="sm" variant="ghost" aria-label="Next open comment" onClick={() => step(1)}>Next</Button>
        </nav>
      )}
    </ThreadPanel>
  );

  // Nothing to read and nothing to write: nothing drawn. The column opens by itself the first time there is
  // something in it, and is the reader's to close and open after that.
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
      onClick={() => {
        if (wide) setOpened(folded);
        else setSheet(true);
        if ((!wide || folded) && active) bridge.reveal(active);
      }}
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
    panel: <CommentDrafts key={pageId}>{panel}</CommentDrafts>,
  };
}
