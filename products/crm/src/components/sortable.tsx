"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslations } from "next-intl";
import { move, reach } from "@/lib/reorder";

/**
 * Drag to reorder a vertical list, with the two other ways in that WCAG 2.2
 * (2.5.7) asks for beside every drag: Alt+↑/↓ on the grip, and ↑/↓ buttons the
 * caller draws from `nudge` and `canNudge`. Every finished move is announced
 * ("Rung, position 2 of 4") and reported once through `onChange`; the order
 * shown mid-drag is the hook's own, so the list is saved once per drop, not
 * once per row the pointer crosses.
 *
 * The grip captures the pointer the way the brand `PaneHandle` does, but
 * listens on the window: the dragged row moves through the DOM as the order
 * changes, and a node that moves loses its capture. The row under the pointer
 * is found with `elementFromPoint(…).closest("[data-sort-key]")` and resolved
 * by key, not by DOM index, so a render that has not landed yet cannot drop the
 * row in the wrong place; it is passed only once the pointer is beyond its
 * middle (`pastMiddle`), and a pointer that skipped rows in one move brings
 * the row up to it. Locked rows neither move nor let anything past
 * (`reach`). While a drag is under way `<html>` carries `data-sorting`, which
 * keeps the grabbing hand and stops text selection (globals.css). Escape puts
 * the row back where it was picked up.
 *
 * A keyboard move keeps focus where it was (`refocusTarget`), so Alt+↓ can be
 * pressed again, and again, without looking for the row each time.
 *
 * Rows spread `item(key)`; the grip is a `<button>` spreading `grip(key)` and
 * wearing `touch-none`, so a finger drags the row instead of the page.
 */
export function useSortable<T>({
  items,
  keyOf,
  labelOf = keyOf,
  locked,
  grid = false,
  onChange,
}: {
  items: readonly T[];
  keyOf: (item: T) => string;
  /** The row's name in the announcement; the key when absent. */
  labelOf?: (item: T) => string;
  /** Rows that stay where they are, and that nothing passes. */
  locked?: (item: T) => boolean;
  /**
   * Cards in a wrapping grid rather than rows (Corwin: one edit mode for
   * the Overview and the dashboards): a neighbour on the same line is passed
   * across its middle sideways, and the plain arrow keys move the card.
   */
  grid?: boolean;
  /** Once per finished move (a drop, Alt+↑/↓ or a button), with the new order and the row that moved. */
  onChange: (next: T[], moved: T) => void;
}) {
  const t = useTranslations("configKit");
  const [drag, setDrag] = useState<{ key: string; order: T[] } | null>(null);
  const [said, setSaid] = useState("");
  const release = useRef<(() => void) | null>(null);
  // A list that unmounts mid-drag still lets go of the page.
  useEffect(() => () => release.current?.(), []);

  // The control a keyboard move came from. React moves a row down the list
  // by taking it out of the page and putting it back, and whatever had focus
  // inside it loses it; a ↓ that has run out of room is disabled, which loses
  // it too. Once the new order is drawn, focus goes back. The effect follows
  // the order, not the array: a caller's list is often a new array on every
  // render, and the render of the announcement alone, before a move that
  // waits on the server lands, must not spend `moving`.
  const moving = useRef<HTMLElement | null>(null);
  const order = items.map(keyOf).join("\u0000");
  useLayoutEffect(() => {
    const control = moving.current;
    moving.current = null;
    if (!control) return;
    const grip = control.closest("[data-sort-key]")?.querySelector<HTMLElement>("[data-sort-grip]") ?? null;
    const focused = document.activeElement === document.body ? null : (document.activeElement as HTMLElement | null);
    refocusTarget(control, grip, focused)?.focus();
  }, [order]);

  const indexOf = (list: readonly T[], key: string) => list.findIndex((item) => keyOf(item) === key);
  const lockedIn = (list: readonly T[]) => list.map((item) => locked?.(item) ?? false);

  const settle = (next: T[], at: number) => {
    const moved = next[at]!;
    setSaid(t("position", { label: labelOf(moved), position: at + 1, total: next.length }));
    onChange(next, moved);
  };

  /** Where one step up (-1) or down (1) takes the row; its own index when it cannot go. */
  const stepTo = (key: string, by: -1 | 1) => {
    const at = indexOf(items, key);
    return { at, to: at < 0 ? at : reach(lockedIn(items), at, at + by) };
  };

  const nudge = (key: string, by: -1 | 1) => {
    const { at, to } = stepTo(key, by);
    if (to === at) return;
    moving.current = document.activeElement === document.body ? null : (document.activeElement as HTMLElement | null);
    settle(move(items, at, to), to);
  };

  const canNudge = (key: string, by: -1 | 1) => {
    const { at, to } = stepTo(key, by);
    return to !== at;
  };

  const grip = (key: string) => ({
    "aria-keyshortcuts": grid ? "ArrowLeft ArrowRight ArrowUp ArrowDown" : "Alt+ArrowUp Alt+ArrowDown",
    "data-sort-grip": "",
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      const by = gridKey(event, grid);
      if (!by) return;
      event.preventDefault();
      nudge(key, by);
    },
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      const from = indexOf(items, key);
      if (event.button !== 0 || from < 0 || lockedIn(items)[from]) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      const html = document.documentElement;
      let order = [...items];
      html.dataset.sorting = "";
      setDrag({ key, order });

      const controller = new AbortController();
      // Held near the window's top or bottom edge, the page scrolls under the row,
      // faster the closer it is, so a card can go anywhere on a long page (Corwin).
      let last: PointerEvent | null = null;
      let frame = 0;
      const edge = () => {
        // A bar stuck over the top of the page (the edit bar, `data-sort-edge`) moves the top edge down to its foot.
        const top = Math.max(0, ...[...document.querySelectorAll("[data-sort-edge]")].map((el) => el.getBoundingClientRect().bottom));
        const by = last ? edgeScroll(last.clientY, window.innerHeight, top) : 0;
        if (by && last) {
          window.scrollBy(0, by);
          onMove(last);
        }
        frame = requestAnimationFrame(edge);
      };
      frame = requestAnimationFrame(edge);
      const stop = () => {
        controller.abort();
        cancelAnimationFrame(frame);
        release.current = null;
        delete html.dataset.sorting;
      };
      release.current = stop;
      const onMove = (pointer: PointerEvent) => {
        last = pointer;
        const over = document.elementFromPoint(pointer.clientX, pointer.clientY)?.closest<HTMLElement>("[data-sort-key]");
        if (!over) return;
        const at = indexOf(order, key);
        const target = indexOf(order, over.dataset.sortKey ?? "");
        if (target < 0 || target === at) return;
        // Short of the target's middle, the row goes only as far as the row
        // before it: no move when they are neighbours, and the rows a fast
        // pointer skipped in one event when they are not.
        const box = over.getBoundingClientRect();
        const self = grid ? document.querySelector<HTMLElement>(`[data-sort-key="${CSS.escape(key)}"]`)?.getBoundingClientRect() : undefined;
        const past = self && sameLine(self, box)
          ? pastMiddle(at, target, pointer.clientX, { top: box.left, height: box.width })
          : pastMiddle(at, target, pointer.clientY, box);
        const to = reach(lockedIn(order), at, past ? target : target - Math.sign(target - at));
        if (to === at) return;
        order = move(order, at, to);
        setDrag({ key, order });
      };
      const onEnd = (commit: boolean) => () => {
        stop();
        setDrag(null);
        const at = indexOf(order, key);
        if (commit && at !== from) settle(order, at);
      };
      window.addEventListener("pointermove", onMove, { signal: controller.signal });
      window.addEventListener("pointerup", onEnd(true), { signal: controller.signal });
      window.addEventListener("pointercancel", onEnd(false), { signal: controller.signal });
      // Escape drops the drag where it started, and only the drag: on the
      // window before anything else, so the edit bar never sees it (Corwin).
      const onEscape = (event: globalThis.KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        onEnd(false)();
      };
      window.addEventListener("keydown", onEscape, { signal: controller.signal, capture: true });
    },
  });

  return {
    /** The order to draw: the caller's, or the one being dragged. */
    items: drag?.order ?? items,
    item: (key: string) => ({ "data-sort-key": key, "data-dragging": drag?.key === key ? "" : undefined }),
    grip,
    nudge,
    canNudge,
    /** Render once beside the list: where a screen reader hears each move. */
    announcer: (
      <p role="status" aria-live="polite" className="fx-sr-only">
        {said}
      </p>
    ),
  };
}

/** How near the window's top or bottom edge (px) a dragged row starts the page scrolling. */
const EDGE = 72;

/**
 * How far the page scrolls in one frame under a row dragged at `y` in a
 * window `height` tall whose page shows from `top` down: nothing away from
 * the edges, then up (negative) or down, a third of the way into the edge
 * band per frame, at most a third of the band.
 */
export function edgeScroll(y: number, height: number, top = 0): number {
  const by = y < top + EDGE ? y - (top + EDGE) : y > height - EDGE ? y - (height - EDGE) : 0;
  return Math.round(Math.max(-EDGE, Math.min(EDGE, by)) / 3);
}

/**
 * Whether a row dragged from `from` has gone far enough over the row at `to`
 * to take its place: beyond that row's middle, in the direction it is
 * heading. Swapping the moment the pointer is over a taller row would leave
 * the pointer over it again on the other side, and the two would trade places
 * on every move until the pointer got clear of both.
 */
export function pastMiddle(from: number, to: number, y: number, row: { top: number; height: number }): boolean {
  const middle = row.top + row.height / 2;
  return to > from ? y >= middle : y <= middle;
}

/** Two cards side by side in a grid: their tops are closer than half the shorter one. */
export function sameLine(a: { top: number; height: number }, b: { top: number; height: number }): boolean {
  return Math.abs(a.top - b.top) < Math.min(a.height, b.height) / 2;
}

/** The step a key asks for: Alt+↑/↓ always, and in a grid the plain arrows (← and ↑ earlier). */
export function gridKey(event: { key: string; altKey: boolean }, grid: boolean): -1 | 1 | null {
  const earlier = event.key === "ArrowUp" || (grid && event.key === "ArrowLeft");
  const later = event.key === "ArrowDown" || (grid && event.key === "ArrowRight");
  if (!earlier && !later) return null;
  if (!event.altKey && !grid) return null;
  return earlier ? -1 : 1;
}

/**
 * Where focus goes once a keyboard move is drawn: back to the control that
 * made it, or to the row's grip when that control can no longer take it (a ↓
 * at the end of its stretch is disabled). Nothing when focus never left the
 * control (a move up, which React draws by moving the neighbour), or when
 * something else has it now.
 */
export function refocusTarget<E extends { isConnected: boolean; disabled?: boolean }>(
  control: E | null,
  grip: E | null,
  focused: E | null,
): E | null {
  if (focused && focused !== control) return null;
  const usable = (el: E | null): el is E => !!el && el.isConnected && !el.disabled;
  if (usable(control)) return focused === control ? null : control;
  return usable(grip) ? grip : null;
}
