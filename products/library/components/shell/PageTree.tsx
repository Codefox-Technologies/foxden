"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { errorMessage, toastError } from "@/packages/brand/react/Toaster";
import { goTitle } from "@/packages/brand/react/shortcuts";
import { movePageAction } from "@/app/(app)/actions";
import type { MoveTarget } from "@/lib/pages/write";
import { ChevronIcon, ShelfIcon } from "@/components/icons";
import { SpaceMark } from "@/components/spaces/SpaceMark";
import type { SpaceMark as Mark } from "@/lib/spaces/look";
import { pinnedBottom, pinnedTop, RAIL_SCROLLER } from "./rail-scroll";

/**
 * The rail's page tree: spaces, and each space's pages, as an ARIA tree (the APG navigation treeview).
 * One item takes the tab stop and the arrow keys walk the visible items: Up and Down, Right to open or
 * step in, Left to close or step out, Home and End. A page moves by drag (onto a page to go inside it,
 * onto its top or bottom edge to go before or after it) or from the keyboard, Ctrl (⌘ on a Mac) with
 * Shift and an arrow: Up and Down among its siblings, Right into the page above it, Left out to its
 * parent's level. Moves stay in the page's own space (another space is the write path's, §8.1), and
 * each one is announced.
 *
 * In den canon v9 the spaces are the rail's rows (4.2), drawn as the shared rail draws its rows (`fx-rail-link`: one
 * inset, one height, the fill and the side marker on the one you are in): each with its mark (its type's look or its
 * own, `markOf`), its name and, for a type whose spaces take them, its g letter (ruling D). Only the way to the
 * screen you are on unfolds (owner): the space you are in, folded to its first level on its own screen, and each folder down to the page on screen, which
 * is scrolled into view by whole rows; the space's row stays pinned above its pages as they scroll, so you always see
 * which space you are in, and its pages sit a step in from it. A space's pages fold out under it when you open it (its
 * icon turns into the fold's chevron under the pointer), which is this tree's other job: it is where pages are
 * rearranged, by drag or by key. What a person opens or closes by hand holds until they go to another screen.
 *
 * It holds only the pages of the spaces it has (`pages`): the shell hands it the trees it fetched (rail-trees.ts), and a
 * space that opens without its pages asks for them (`load`), its row folding open on `hasPages` until they come.
 */

export interface TreeSpace {
  id: string;
  slug: string;
  name: string;
  canEdit: boolean;
  /** What its row draws (`markOf`): its logo, emoji, icon or initials. */
  mark?: Mark;
  /** Its `g` letter, as `SuiteKeys` has it. */
  letter?: string;
  /** Whether it holds any live page, so its row folds open before its pages are fetched. */
  hasPages?: boolean;
}

export interface TreeNodePage {
  id: string;
  spaceId: string;
  parentId: string | null;
  title: string;
}

type Zone = "before" | "inside" | "after";
interface Node {
  key: string;
  kind: "space" | "page";
  id: string;
  spaceId: string;
  /** The node key of its parent: the space's for a top-level page. */
  parentKey: string | null;
  label: string;
  href: string;
  depth: number;
}

const spaceKey = (id: string) => `space:${id}`;
const leadOf = (space: TreeSpace | undefined): ReactNode => (space?.mark ? <SpaceMark mark={space.mark} name={space.name} slug={space.slug} size="rail" /> : <ShelfIcon />);

/**
 * Settles a rail's scroll on a row's edge: the first row that shows below what is pinned at the top (the rail's fixed
 * rows, the section's heading, and the space row over its pages) starts right under it, never cut by it.
 */
function wholeRows(scroller: HTMLElement) {
  const pinned = pinnedBottom(scroller);
  const rows = [...scroller.querySelectorAll<HTMLElement>(".lib-tree-item:not(.lib-tree-space)")];
  const cut = rows.find((r) => {
    const b = r.getBoundingClientRect();
    return b.top < pinned && b.bottom > pinned;
  });
  if (cut) scroller.scrollTop += cut.getBoundingClientRect().bottom - pinned;
}

export function PageTree({ label, spaces, pages, load }: { label: string; spaces: TreeSpace[]; pages: TreeNodePage[]; /** Asks for an open space's pages (the shell's store, a no-op for pages it holds). */ load?: (spaceId: string) => void }) {
  const pathname = usePathname();
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ key: string; zone: Zone } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const dragging = useRef<string | null>(null);
  const treeRef = useRef<HTMLUListElement>(null);
  const refocus = useRef<string | null>(null);

  // Children by parent node key, in the order the server sent (sibling order).
  const children = useMemo(() => {
    const map = new Map<string, TreeNodePage[]>();
    for (const page of pages) {
      const key = page.parentId ?? spaceKey(page.spaceId);
      map.set(key, [...(map.get(key) ?? []), page]);
    }
    return map;
  }, [pages]);
  const byId = useMemo(() => new Map(pages.map((p) => [p.id, p])), [pages]);
  const canEdit = useMemo(() => new Map(spaces.map((s) => [s.id, s.canEdit])), [spaces]);

  const currentPage = /^\/p\/([^/]+)/.exec(pathname)?.[1] ?? null;
  const currentSpace = /^\/s\/([^/]+)/.exec(pathname)?.[1] ?? null;

  // What was opened or closed by hand holds on this screen only: going elsewhere unfolds the way there alone.
  useEffect(() => setToggled({}), [pathname]);
  // The way to the screen you are on: the page's space and each page above it, or the space whose own screen it is.
  const path = useMemo(() => {
    const keys = new Set<string>();
    let page = currentPage ? byId.get(currentPage) : undefined;
    if (page) keys.add(spaceKey(page.spaceId));
    while (page?.parentId) {
      keys.add(page.parentId);
      page = byId.get(page.parentId);
    }
    const onScreen = currentSpace ? spaces.find((s) => s.slug === currentSpace) : undefined;
    if (onScreen) keys.add(spaceKey(onScreen.id));
    return keys;
  }, [currentPage, currentSpace, byId, spaces]);
  const open = useMemo(() => {
    const keys = new Set([...path, ...Object.keys(toggled).filter((k) => toggled[k])]);
    for (const [k, v] of Object.entries(toggled)) if (!v) keys.delete(k);
    return keys;
  }, [path, toggled]);

  const toggle = (key: string, to?: boolean) => setToggled((prev) => ({ ...prev, [key]: to ?? !open.has(key) }));
  // An open space's pages come as it opens: the rail fetches no tree it does not draw.
  useEffect(() => {
    for (const s of spaces) if (s.hasPages && open.has(spaceKey(s.id))) load?.(s.id);
  });

  // The row on screen is scrolled into view in the rail's own scroller, by whole rows: it lands a third of the way down
  // what shows under the rail's fixed rows, and the scroll stops where a row meets the bottom of what is pinned (its
  // section heading and its space's row), so no row is left sliced under them.
  useEffect(() => {
    const row = treeRef.current?.querySelector<HTMLElement>(currentPage ? `[data-node="${CSS.escape(currentPage)}"]` : '[aria-current="page"]');
    const scroller = row?.closest<HTMLElement>(RAIL_SCROLLER);
    if (!row || !scroller) return;
    const box = row.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    const top = view.top + pinnedTop(scroller);
    if (box.top >= top + 96 && box.bottom <= view.bottom - 48) return;
    scroller.scrollTop += box.top - top - (view.bottom - top) / 3;
    wholeRows(scroller);
  }, [currentPage, currentSpace, open]);

  // The visible items, in reading order: what the arrow keys walk.
  const visible: Node[] = [];
  const walk = (parentKey: string, spaceId: string, depth: number) => {
    if (!open.has(parentKey)) return;
    for (const page of children.get(parentKey) ?? []) {
      visible.push({ key: page.id, kind: "page", id: page.id, spaceId, parentKey, label: page.title, href: `/p/${page.id}`, depth });
      walk(page.id, spaceId, depth + 1);
    }
  };
  for (const space of spaces) {
    visible.push({ key: spaceKey(space.id), kind: "space", id: space.id, spaceId: space.id, parentKey: null, label: space.name, href: `/s/${space.slug}`, depth: 0 });
    walk(spaceKey(space.id), space.id, 1);
  }
  const isCurrent = (node: Node) =>
    node.kind === "page" ? node.id === currentPage : spaces.find((s) => s.id === node.id)?.slug === currentSpace;
  // The space the page on screen is in: an open ancestor, named in the rail's weight; the fill and the marker are the page's.
  const inSpace = currentPage ? byId.get(currentPage)?.spaceId : undefined;
  const space = (node: Node) => (node.kind === "space" ? spaces.find((s) => s.id === node.id) : undefined);
  // What folds: a page with pages inside it, and a space with any page, its pages fetched or not.
  const folds = (node: Node) => (node.kind === "space" ? !!space(node)?.hasPages : (children.get(node.key)?.length ?? 0) > 0);
  const tabStop = visible.find((n) => n.key === focusKey)?.key ?? visible.find(isCurrent)?.key ?? visible[0]?.key;

  const focus = (key: string | undefined) => {
    if (!key) return;
    setFocusKey(key);
    treeRef.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(key)}"]`)?.focus();
  };
  // After a move the server sends the tree again; the moved page keeps the focus. It waits for the tree the move
  // changed (where each page sits, read as one string), not for the first render after it.
  const places = useMemo(() => pages.map((p) => `${p.id}>${p.parentId ?? ""}`).join(" "), [pages]);
  useEffect(() => {
    if (refocus.current) focus(refocus.current);
    refocus.current = null;
  }, [places]); // eslint-disable-line react-hooks/exhaustive-deps

  const siblingsOf = (page: TreeNodePage) => children.get(page.parentId ?? spaceKey(page.spaceId)) ?? [];

  async function move(pageId: string, target: MoveTarget, said: string) {
    refocus.current = pageId;
    if (target.parentId) toggle(target.parentId, true);
    try {
      const result = await movePageAction(pageId, target);
      if (result.error) throw new Error(result.error);
      setAnnouncement(said);
    } catch (error) {
      refocus.current = null;
      toastError("The page was not moved", error);
      setAnnouncement(errorMessage(error));
    }
  }

  /** Ctrl/⌘ + Shift + an arrow: the keyboard's way to do what a drag does. */
  function keyboardMove(page: TreeNodePage, key: string): boolean {
    if (!canEdit.get(page.spaceId)) {
      setAnnouncement("You can read this space but not edit it.");
      return true;
    }
    const siblings = siblingsOf(page);
    const i = siblings.findIndex((s) => s.id === page.id);
    const parent = page.parentId ? byId.get(page.parentId) : undefined;
    if (key === "ArrowUp" && i > 0) void move(page.id, { parentId: page.parentId, afterId: i >= 2 ? siblings[i - 2]!.id : null }, `Moved ${page.title} up.`);
    else if (key === "ArrowDown" && i < siblings.length - 1) void move(page.id, { parentId: page.parentId, afterId: siblings[i + 1]!.id }, `Moved ${page.title} down.`);
    else if (key === "ArrowRight" && i > 0) void move(page.id, { parentId: siblings[i - 1]!.id }, `Moved ${page.title} into ${siblings[i - 1]!.title}.`);
    else if (key === "ArrowLeft" && parent) void move(page.id, { parentId: parent.parentId, afterId: parent.id }, `Moved ${page.title} out of ${parent.title}.`);
    else setAnnouncement(`${page.title} cannot move that way.`);
    return true;
  }

  function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    const index = visible.findIndex((n) => n.key === (event.target as HTMLElement).dataset.node);
    const node = visible[index];
    if (!node) return;
    const hasKids = folds(node);
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.startsWith("Arrow")) {
      if (node.kind === "page" && keyboardMove(byId.get(node.id)!, event.key)) event.preventDefault();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const go = (target: Node | undefined) => {
      event.preventDefault();
      focus(target?.key);
    };
    switch (event.key) {
      case "ArrowDown": return go(visible[index + 1]);
      case "ArrowUp": return go(visible[index - 1]);
      case "Home": return go(visible[0]);
      case "End": return go(visible[visible.length - 1]);
      case "ArrowRight":
        event.preventDefault();
        if (hasKids && !open.has(node.key)) toggle(node.key, true);
        else if (hasKids && visible[index + 1]?.parentKey === node.key) focus(visible[index + 1]!.key);
        return;
      case "ArrowLeft":
        event.preventDefault();
        if (hasKids && open.has(node.key)) toggle(node.key, false);
        else focus(node.parentKey ?? undefined);
        return;
    }
  }

  const isInside = (key: string, ancestorId: string): boolean => {
    for (let page = byId.get(key); page; page = page.parentId ? byId.get(page.parentId) : undefined) if (page.id === ancestorId) return true;
    return false;
  };
  function zoneOf(event: DragEvent<HTMLElement>, node: Node): Zone | null {
    const moving = dragging.current ? byId.get(dragging.current) : undefined;
    if (!moving || moving.spaceId !== node.spaceId) return null;
    if (node.kind === "space") return "inside";
    if (isInside(node.id, moving.id)) return null;
    const box = event.currentTarget.getBoundingClientRect();
    const y = (event.clientY - box.top) / box.height;
    return y < 0.25 ? "before" : y > 0.75 ? "after" : "inside";
  }
  function onDrop(event: DragEvent<HTMLElement>, node: Node) {
    event.preventDefault();
    const zone = zoneOf(event, node);
    const moving = dragging.current ? byId.get(dragging.current) : undefined;
    setDrop(null);
    dragging.current = null;
    if (!zone || !moving) return;
    if (node.kind === "space") return void move(moving.id, { parentId: null }, `Moved ${moving.title} to the top of ${node.label}.`);
    const target = byId.get(node.id)!;
    if (zone === "inside") return void move(moving.id, { parentId: target.id }, `Moved ${moving.title} into ${target.title}.`);
    if (zone === "after") return void move(moving.id, { parentId: target.parentId, afterId: target.id }, `Moved ${moving.title} after ${target.title}.`);
    const siblings = siblingsOf(target).filter((s) => s.id !== moving.id);
    const before = siblings[siblings.findIndex((s) => s.id === target.id) - 1];
    void move(moving.id, { parentId: target.parentId, afterId: before?.id ?? null }, `Moved ${moving.title} before ${target.title}.`);
  }

  const item = (node: Node) => {
    const kids = children.get(node.key) ?? [];
    const foldable = folds(node);
    const expanded = foldable ? open.has(node.key) : undefined;
    const draggable = node.kind === "page" && canEdit.get(node.spaceId);
    return (
      <li key={node.key} role="none">
        <Link
          href={node.href}
          role="treeitem"
          aria-level={node.depth + 1}
          aria-expanded={expanded}
          aria-current={isCurrent(node) ? "page" : undefined}
          tabIndex={node.key === tabStop ? 0 : -1}
          data-node={node.key}
          data-drop={drop?.key === node.key ? drop.zone : undefined}
          className={node.kind === "space" ? `fx-rail-link lib-tree-item lib-tree-space${isCurrent(node) ? " fx-rail-link-active" : ""}` : "lib-tree-item"}
          data-ancestor={node.kind === "space" && !isCurrent(node) && node.id === inSpace ? "" : undefined}
          aria-keyshortcuts={space(node)?.letter ? `g ${space(node)!.letter}` : undefined}
          title={space(node)?.letter ? goTitle(node.label, space(node)!.letter!) : undefined}
          style={{ ["--lib-depth" as string]: node.depth }}
          onFocus={() => setFocusKey(node.key)}
          draggable={draggable || undefined}
          onDragStart={draggable ? (e) => { dragging.current = node.id; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", node.label); } : undefined}
          onDragEnd={() => { dragging.current = null; setDrop(null); }}
          onDragOver={(e) => {
            const zone = zoneOf(e, node);
            if (!zone) return;
            e.preventDefault();
            if (drop?.key !== node.key || drop.zone !== zone) setDrop({ key: node.key, zone });
          }}
          onDragLeave={() => setDrop((d) => (d?.key === node.key ? null : d))}
          onDrop={(e) => onDrop(e, node)}
        >
          <span
            className={`lib-tree-twisty${node.kind === "space" ? " lib-tree-lead fx-rail-icon" : ""}`}
            aria-hidden
            style={foldable || node.kind === "space" ? undefined : { visibility: "hidden" }}
            onClick={(e) => {
              if (!foldable) return;
              e.preventDefault();
              e.stopPropagation();
              toggle(node.key);
            }}
          >
            {node.kind === "space" && <span className="lib-tree-icon">{leadOf(space(node))}</span>}
            {(node.kind === "page" || foldable) && <span className="lib-tree-chevron"><ChevronIcon /></span>}
          </span>
          <span className={`lib-tree-text${node.kind === "space" ? " fx-rail-label" : ""}`}>{node.label}</span>
          {/* The g letter is drawn, not written (den-v9.css), so the row's text stays its name alone. */}
          {space(node)?.letter && <kbd className="fx-rail-key lib-tree-key" data-key={space(node)!.letter!.toUpperCase()} aria-hidden="true" />}
        </Link>
        {expanded && (
          // Empty for the moment a space's pages are on their way.
          <ul role="group" aria-busy={kids.length === 0 || undefined}>
            {kids.map((page) => item(visible.find((n) => n.key === page.id)!))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <>
      <ul ref={treeRef} role="tree" aria-label={label} className="lib-tree" onKeyDown={onKeyDown}>
        {visible.filter((n) => n.depth === 0).map(item)}
      </ul>
      <p className="fx-sr-only" role="status" aria-live="polite">{announcement}</p>
    </>
  );
}
