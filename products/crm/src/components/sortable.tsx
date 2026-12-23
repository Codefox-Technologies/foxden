"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslations } from "next-intl";
import { move, reach } from "@/lib/reorder";

/**
 * Drag to reorder, with the two other ways WCAG 2.2 (2.5.7) asks for: Alt+Up/Down on the grip, and buttons
 * the caller draws from `nudge` and `canNudge`. Every finished move is announced and reported once through
 * `onChange`.
 * It listens on the window rather than capturing the pointer: a dragged node that moves in the DOM loses
 * its capture. The row under the pointer is resolved by key (`data-sort-key`), not by DOM index, and
 * passed only once the pointer is beyond its middle. Locked rows neither move nor let anything past.
 * `<html>` carries `data-sorting` meanwhile (globals.css).
 * Rows spread `item(key)`; the grip is a `<button>` spreading `grip(key)` and wearing `touch-none`, so a
 * finger drags the row instead of the page.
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
   * Cards in a wrapping grid: a neighbour on the same line is passed across its middle sideways, and the
   * plain arrow keys move the card.
   */
  grid?: boolean;
  /** Once per finished move, with the new order and the row that moved. */
  onChange: (next: T[], moved: T) => void;
}) {
  const t = useTranslations("configKit");
  const [drag, setDrag] = useState<{ key: string; order: T[] } | null>(null);
  const [said, setSaid] = useState("");
  const release = useRef<(() => void) | null>(null);
  // A list that unmounts mid-drag still lets go of the page.
  useEffect(() => () => release.current?.(), []);

  // The control a keyboard move came from: React moves a row by taking it out of the page and putting it
  // back, so it loses focus, and focus goes back once the new order is drawn. The effect follows the order,
  // not the array, which is often new on every render and would spend `moving` early.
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
      // Held near the window's top or bottom edge, the page scrolls under the row, faster the closer it is.
      let last: PointerEvent | null = null;
      let frame = 0;
      const edge = () => {
        // A bar stuck over the top of the page (`data-sort-edge`) moves the top edge down to its foot.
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
        // Short of the target's middle, the row goes only as far as the row before it: no move when they are
        // neighbours, and the rows a fast pointer skipped when they are not.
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
      // Escape drops the drag where it started, and only the drag: on the window before anything else, so the
      // edit bar never sees it.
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
    items: drag?.order ?? items,
    item: (key: string) => ({ "data-sort-key": key, "data-dragging": drag?.key === key ? "" : undefined }),
    grip,
    nudge,
    canNudge,
    announcer: (
      <p role="status" aria-live="polite" className="fx-sr-only">
        {said}
      </p>
    ),
  };
}

/** In px. */
const EDGE = 72;

function edgeScroll(y: number, height: number, top = 0): number {
  const by = y < top + EDGE ? y - (top + EDGE) : y > height - EDGE ? y - (height - EDGE) : 0;
  return Math.round(Math.max(-EDGE, Math.min(EDGE, by)) / 3);
}

/**
 * Beyond the row's middle, in the direction it is heading: swapping as soon as the pointer is over a
 * taller row would make the two trade places on every move.
 */
function pastMiddle(from: number, to: number, y: number, row: { top: number; height: number }): boolean {
  const middle = row.top + row.height / 2;
  return to > from ? y >= middle : y <= middle;
}

function sameLine(a: { top: number; height: number }, b: { top: number; height: number }): boolean {
  return Math.abs(a.top - b.top) < Math.min(a.height, b.height) / 2;
}

function gridKey(event: { key: string; altKey: boolean }, grid: boolean): -1 | 1 | null {
  const earlier = event.key === "ArrowUp" || (grid && event.key === "ArrowLeft");
  const later = event.key === "ArrowDown" || (grid && event.key === "ArrowRight");
  if (!earlier && !later) return null;
  if (!event.altKey && !grid) return null;
  return earlier ? -1 : 1;
}

/**
 * Back to the control that made the move, or to the row's grip when that control is now disabled. Nothing
 * when focus never left the control, or something else has it now.
 */
function refocusTarget<E extends { isConnected: boolean; disabled?: boolean }>(
  control: E | null,
  grip: E | null,
  focused: E | null,
): E | null {
  if (focused && focused !== control) return null;
  const usable = (el: E | null): el is E => !!el && el.isConnected && !el.disabled;
  if (usable(control)) return focused === control ? null : control;
  return usable(grip) ? grip : null;
}
