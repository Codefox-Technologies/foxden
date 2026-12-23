"use client";

import { draggable, dropTargetForElements, monitorForElements } from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import { setCustomNativeDragPreview } from "@atlaskit/pragmatic-drag-and-drop/element/set-custom-native-drag-preview";
import type { ElementEventPayloadMap } from "@atlaskit/pragmatic-drag-and-drop/adapter/element-adapter";
import type { Input } from "@atlaskit/pragmatic-drag-and-drop/types";
import { autoScrollForElements, autoScrollWindowForElements } from "@atlaskit/pragmatic-drag-and-drop-auto-scroll/element";
import { cloneWithValues } from "./dom";
export { useSettle } from "./settle";
export { cloneWithValues, scrollParent } from "./dom";
export { draggable, dropTargetForElements, monitorForElements, combine };

/**
 * Every drag goes through this module, so all of them behave the same: a refused drop slides back with the
 * server's reason in a toast, Escape or a drop outside any target puts everything back, and every drag keeps a
 * menu or arrow-key path beside it. The look lives in app/sechura-dnd.css.
 */

type NativeSetDragImage = ElementEventPayloadMap["onGenerateDragPreview"]["nativeSetDragImage"];
/** The space round the lifted copy inside the drag image, so its shadow and tilt aren't cropped (sechura-dnd.css). */
const PAD = 16;

/**
 * `build` draws a purpose-made preview; without it the source is cloned at its own size. The copy is held at
 * the point the pointer took the source by, kept inside the preview when that is smaller.
 */
export function liftPreview({ nativeSetDragImage, source, input, tilt = 0, build }: {
  nativeSetDragImage: NativeSetDragImage | null; source: HTMLElement; input: Input; tilt?: number; build?: () => HTMLElement;
}) {
  const rect = source.getBoundingClientRect();
  setCustomNativeDragPreview({
    nativeSetDragImage,
    getOffset: ({ container }) => {
      const node = container.firstElementChild?.firstElementChild as HTMLElement | null;
      const w = node?.offsetWidth ?? rect.width, h = node?.offsetHeight ?? rect.height;
      return { x: PAD + clamp(input.clientX - rect.left, 8, w - 8), y: PAD + clamp(input.clientY - rect.top, 8, h - 8) };
    },
    render: ({ container }) => {
      const frame = document.createElement("div");
      frame.className = "sx-lift-frame";
      const node = build ? build() : cloneWithValues(source);
      node.classList.add("sx-lift");
      for (const a of ["id", "data-dragging", "data-settle", "data-sort"]) node.removeAttribute(a);
      if (!build) { node.style.width = `${rect.width}px`; node.style.height = `${rect.height}px`; }
      node.style.transform = "";
      if (tilt) node.style.setProperty("--sx-tilt", `${tilt}deg`);
      frame.appendChild(node);
      container.appendChild(frame);
      return () => frame.remove();
    },
  });
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(Math.max(lo, hi), v));

type Axis = "vertical" | "horizontal" | "all";
type Box = { left: number; right: number; top: number; bottom: number };

/**
 * How near an edge (px) the pointer must be before its container scrolls, and (FAST) where it scrolls faster.
 * The library's own zone is up to 180 px, two thirds of a kanban column, and a browser keeps sending dragover
 * while the pointer is still, so a resting pointer scrolled the container from under it and the drop landed
 * elsewhere.
 */
export const EDGE = 56;
const FAST = 20;

/** Which way the pointer is asking to scroll `box` (it is within EDGE of an edge along an allowed axis), or null. */
export function edgeAxis(box: Box, input: Input, allowed: Axis): Axis | null {
  const x = allowed !== "vertical" && (input.clientX < box.left + EDGE || input.clientX > box.right - EDGE);
  const y = allowed !== "horizontal" && (input.clientY < box.top + EDGE || input.clientY > box.bottom - EDGE);
  return x && y ? "all" : x ? "horizontal" : y ? "vertical" : null;
}
/** Within FAST of an edge the scroll runs at the library's fast speed. */
const speed = (box: Box, input: Input) =>
  Math.min(input.clientX - box.left, box.right - input.clientX, input.clientY - box.top, box.bottom - input.clientY) < FAST ? "fast" as const : "standard" as const;

/** `when` can hold it back; `topInset` keeps a sticky header out of the scrolling area. */
export function scrollWhileDragging(element: Element, kinds: readonly string[], axis: Axis | ((kind: string) => Axis) = "all",
  when?: (input: Input) => boolean, topInset?: () => number) {
  const allowed = (kind: unknown) => (typeof axis === "function" ? axis(String(kind)) : axis);
  const box = (): Box => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top + (topInset?.() ?? 0), bottom: r.bottom }; };
  return autoScrollForElements({
    element,
    canScroll: ({ source, input }) => kinds.includes(String(source.data.kind)) && (!when || when(input)) && !!edgeAxis(box(), input, allowed(source.data.kind)),
    getAllowedAxis: ({ source, input }) => edgeAxis(box(), input, allowed(source.data.kind)) ?? allowed(source.data.kind),
    getConfiguration: ({ input }) => ({ maxScrollSpeed: speed(box(), input) }),
  });
}

export function scrollWindowWhileDragging(kinds: readonly string[]) {
  const box = (): Box => ({ left: 0, top: 0, right: document.documentElement.clientWidth, bottom: document.documentElement.clientHeight });
  return autoScrollWindowForElements({
    canScroll: ({ source, input }) => kinds.includes(String(source.data.kind)) && !!edgeAxis(box(), input, "all"),
    getAllowedAxis: ({ input }) => edgeAxis(box(), input, "all") ?? "all",
    getConfiguration: ({ input }) => ({ maxScrollSpeed: speed(box(), input) }),
  });
}
