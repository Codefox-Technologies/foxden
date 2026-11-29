import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@codefox/shared/http/client.ts";
import { toastError } from "@/packages/brand/react/Toaster";
import type { TreeNodePage } from "./PageTree";

/**
 * The rail's page trees, one space at a time. A screen once carried every page its reader could read, for the rail and
 * Ctrl K, so each screen grew with the library (650 to 880 KB of HTML at 1,600 pages). Now the layout hands the rail
 * the tree of the space the screen is in (`ScreenTree`), and the rail fetches a space's pages from
 * `/api/pages/tree` when it opens one, or when the person goes to a page in a space it has not fetched.
 *
 * A change saved anywhere renders the layout again (its actions revalidate it), which hands the shell a new
 * `ScreenTree`: that space's tree is taken as it comes, and every other tree held is kept on screen but fetched again
 * the next time it is drawn open, so the rail never shows a change late for longer than one fetch. An answer that draws
 * the tree already held keeps the one held, so the page tree's focus after a move waits for the tree the move changed.
 */

/** One space's pages as the rail draws them, in sibling order. */
export interface RailTree {
  spaceId: string;
  pages: TreeNodePage[];
}

/** What the layout hands the rail of the screen it drew: the space the screen is in, the page on it, and that space's tree when its section draws one. */
export interface ScreenTree {
  spaceId: string | null;
  pageId: string | null;
  pages: TreeNodePage[] | null;
}

interface Held {
  pages: TreeNodePage[];
  /** False once a change was saved after it came: drawn as it is, fetched again when next drawn open. */
  fresh: boolean;
}

/** Whether two answers for one space draw the same tree. */
export function sameTree(a: readonly TreeNodePage[], b: readonly TreeNodePage[]): boolean {
  return a.length === b.length && a.every((p, i) => p.id === b[i]!.id && p.parentId === b[i]!.parentId && p.title === b[i]!.title);
}

/** The trees held after the layout drew again: the screen's as it came, the rest kept but no longer fresh. */
export function afterChange(held: ReadonlyMap<string, Held>, screen: ScreenTree): Map<string, Held> {
  const next = new Map<string, Held>();
  for (const [id, h] of held) next.set(id, { pages: h.pages, fresh: false });
  if (screen.spaceId && screen.pages) {
    const was = held.get(screen.spaceId)?.pages;
    next.set(screen.spaceId, { pages: was && sameTree(was, screen.pages) ? was : screen.pages, fresh: true });
  }
  return next;
}

const first = (screen: ScreenTree) => afterChange(new Map(), screen);
const pageKey = (pageId: string) => `page:${pageId}`;

export function useRailTrees(screen: ScreenTree, pathname: string) {
  const [held, setHeld] = useState(() => first(screen));
  const heldNow = useRef(held);
  heldNow.current = held;
  // The space of each page a fetch or the layout placed, for a page in no held tree (one just reached by a link).
  const places = useRef(new Map<string, string>(screen.pageId && screen.spaceId ? [[screen.pageId, screen.spaceId]] : []));
  // What is being fetched, and what failed on this screen: each asked once, never in a loop.
  const pending = useRef(new Set<string>());
  const failed = useRef(new Set<string>());
  const generation = useRef(0);
  const drawn = useRef(screen);

  useEffect(() => {
    if (drawn.current === screen) return;
    drawn.current = screen;
    generation.current += 1;
    failed.current.clear();
    if (screen.pageId && screen.spaceId) places.current.set(screen.pageId, screen.spaceId);
    setHeld((was) => afterChange(was, screen));
  }, [screen]);
  // A fetch that failed is tried again on the next screen.
  useEffect(() => failed.current.clear(), [pathname]);

  const take = useCallback((tree: RailTree, at: number) => {
    setHeld((was) => {
      const old = was.get(tree.spaceId)?.pages;
      return new Map(was).set(tree.spaceId, { pages: old && sameTree(old, tree.pages) ? old : tree.pages, fresh: at === generation.current });
    });
  }, []);

  /** Asks for a tree once at a time, and not again on this screen once it failed. */
  const ask = useCallback(
    (key: string, url: string, then: (tree: RailTree) => void, quiet: (error: { status?: number }) => boolean = () => false) => {
      if (pending.current.has(key) || failed.current.has(key)) return;
      pending.current.add(key);
      const at = generation.current;
      apiFetch<RailTree>(url).then(
        (tree) => {
          pending.current.delete(key);
          then(tree);
          take(tree, at);
        },
        (error: { status?: number }) => {
          pending.current.delete(key);
          failed.current.add(key);
          if (!quiet(error)) toastError("The pages of this space did not load", error, { id: "lib-rail-tree" });
        },
      );
    },
    [take],
  );

  /** Fetches a space's pages unless they are held fresh. */
  const load = useCallback(
    (spaceId: string) => {
      if (!heldNow.current.get(spaceId)?.fresh) ask(spaceId, `/api/pages/tree?space=${encodeURIComponent(spaceId)}`, () => {});
    },
    [ask],
  );

  /** The space a page is in, from a held tree or a place already asked; undefined when neither knows it. */
  const spaceOf = (pageId: string): string | undefined => {
    for (const [spaceId, h] of held) if (h.pages.some((p) => p.id === pageId)) return spaceId;
    return places.current.get(pageId);
  };

  // A page reached from outside the trees held (a link on Home, a search): its space and that space's tree, in one ask.
  // A page in the trash, or gone, answers 404 and is placed nowhere, as the rail always had it.
  const currentPageId = /^\/p\/([^/]+)/.exec(pathname)?.[1];
  const currentPlace = currentPageId ? spaceOf(currentPageId) : undefined;
  useEffect(() => {
    if (!currentPageId || currentPlace) return;
    ask(pageKey(currentPageId), `/api/pages/tree?page=${encodeURIComponent(currentPageId)}`, (tree) => places.current.set(currentPageId, tree.spaceId), (error) => error?.status === 404);
  }, [currentPageId, currentPlace, ask]);

  const trees = new Map([...held].map(([id, h]) => [id, h.pages] as const));
  return { trees, spaceOf, load };
}
