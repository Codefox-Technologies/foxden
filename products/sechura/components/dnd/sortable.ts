"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Input } from "@atlaskit/pragmatic-drag-and-drop/types";
import { landingIndex, shifts, type Box } from "@/lib/ui/sortable";
import { boxIn, scrollParent } from "./dom";
import { useSettle } from "./settle";

/**
 * The drag library loads when a list mounts, not with the module: every board loads the label editor's module
 * at once, and its first paint is budgeted.
 */
type Lib = typeof import("./drag");

/** `from` is each one's old box start along the axis. */
function slide(list: HTMLElement, els: ReadonlyMap<string, HTMLElement>, from: ReadonlyMap<string, number>, axis: "vertical" | "horizontal") {
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  for (const [id, el] of els) {
    const was = from.get(id);
    if (was === undefined) continue;
    const d = was - boxIn(list, el, axis).pos;
    if (Math.abs(d) < 1) continue;
    el.animate?.([{ transform: axis === "vertical" ? `translateY(${d}px)` : `translateX(${d}px)` }, { transform: "none" }],
      { duration: 220, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
  }
}

interface SortDrag {
  id: string; from: number; to: number; boxes: Map<string, Box>;
  /** The order the drag began with (every answer is read against it). */ order: readonly string[];
  /** Dropped: the item shows itself in its new place while the new order comes back. */ dropped?: boolean;
}

/**
 * The slide is transforms over the layout the drag began with, so nothing reflows under the pointer. `onMove`
 * gets the id and its new index; when it answers false, on Escape, or when no new order comes, every item
 * slides back.
 */
export function useSortable({ kind, ids, axis, enabled = true, onMove, tilt = 0, build }: {
  kind: string; ids: readonly string[]; axis: "vertical" | "horizontal"; enabled?: boolean;
  onMove: (id: string, to: number) => unknown; tilt?: number;
  /** A purpose-made lifted copy of an item (default: a clone). */
  build?: (id: string, el: HTMLElement) => HTMLElement;
}) {
  const [listEl, setListEl] = useState<HTMLElement | null>(null);
  const [lib, setLib] = useState<Lib | null>(null);
  useEffect(() => {
    if (!enabled || lib) return;
    let live = true;
    void import("./drag").then((m) => { if (live) setLib(m); });
    return () => { live = false; };
  }, [enabled, lib]);
  const els = useRef(new Map<string, HTMLElement>());
  const handles = useRef(new Map<string, HTMLElement>());
  const token = useMemo(() => Math.random().toString(36).slice(2), []);
  const [drag, setDrawn] = useState<SortDrag | null>(null);
  // Handlers read the ref, written with the state: a quick pointer's dragover can come before React has drawn it.
  const dragRef = useRef<SortDrag | null>(null);
  const setDrag = useCallback((v: SortDrag | null) => { dragRef.current = v; setDrawn(v); }, []);
  const drawn = useRef(new Map<string, number>());
  const waiting = useRef<{ order: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const latest = useRef({ ids, onMove, build, tilt, enabled });
  latest.current = { ids, onMove, build, tilt, enabled };

  const measure = (id: string) => {
    const el = els.current.get(id);
    return el && listEl ? boxIn(listEl, el, axis) : null;
  };
  const [landed, settle] = useSettle();
  const release = useCallback(() => {
    const d = dragRef.current;
    if (waiting.current) { clearTimeout(waiting.current.timer); waiting.current = null; }
    if (d) {
      const s = shifts(d.order, d.boxes, d.id, d.to);
      drawn.current = new Map([...d.boxes].map(([id, b]) => [id, b.pos + (s.get(id) ?? 0)]));
    }
    if (d?.dropped) settle(d.id);
    setDrag(null);
  }, [settle, setDrag]);

  const orderKey = ids.join("\u0000");
  useLayoutEffect(() => {
    if (waiting.current && waiting.current.order !== orderKey) release();
  }, [orderKey, release]);
  useLayoutEffect(() => {
    if (drag || !listEl) return;
    slide(listEl, els.current, drawn.current, axis);
    drawn.current = new Map([...els.current].map(([id, el]) => [id, boxIn(listEl, el, axis).pos]));
  });

  // The list is the one drop target; where it lands is worked out from the pointer.
  useEffect(() => {
    const el = listEl;
    if (!el || !enabled || !lib) return;
    const at = (input: Input) => {
      const r = el.getBoundingClientRect();
      return axis === "vertical" ? input.clientY - r.top + el.scrollTop : input.clientX - r.left + el.scrollLeft;
    };
    const update = (input: Input) => {
      const d = dragRef.current;
      if (!d || d.dropped) return;
      const to = landingIndex(d.order, d.boxes, d.id, at(input));
      if (to !== d.to) setDrag({ ...d, to });
    };
    const scroller = scrollParent(el, axis);
    return lib.combine(
      lib.dropTargetForElements({
        element: el,
        canDrop: ({ source }) => source.data.kind === kind && source.data.list === token,
        getData: () => ({ kind: `${kind}-list`, list: token }),
        onDragEnter: ({ location }) => update(location.current.input),
        onDrag: ({ location }) => update(location.current.input),
        // Off the list, everything goes back to show the drop would change nothing.
        onDragLeave: () => { const d = dragRef.current; if (d && !d.dropped && d.to !== d.from) setDrag({ ...d, to: d.from }); },
      }),
      lib.monitorForElements({
        canMonitor: ({ source }) => source.data.kind === kind && source.data.list === token,
        onDragStart: ({ source }) => {
          const id = String(source.data.id);
          const order = latest.current.ids;
          const boxes = new Map<string, Box>();
          for (const x of order) { const b = measure(x); if (b) boxes.set(x, b); }
          const from = order.filter((x) => x !== id).length === order.length ? -1 : order.indexOf(id);
          setDrag({ id, from, to: from, boxes, order });
        },
        onDrop: ({ location }) => {
          const onList = location.current.dropTargets.some((t) => t.data.list === token);
          // From where the pointer is now (a quick drag can end before any onDrag saw it).
          if (onList) update(location.current.input);
          const d = dragRef.current;
          if (!d || !onList || d.to === d.from) return release();
          // The slot holds until the new order comes back; if it doesn't (refused, or only proposed), it all slides back.
          const order = latest.current.ids.join("\u0000");
          setDrag({ ...d, dropped: true });
          waiting.current = { order, timer: setTimeout(release, 4000) };
          // `false` (refused, or only proposed) slides it back at once; anything else holds until the order arrives.
          void Promise.resolve(latest.current.onMove(d.id, d.to)).then((ok) => { if (ok === false && waiting.current) release(); }, () => { if (waiting.current) release(); });
        },
      }),
      ...(scroller ? [lib.scrollWhileDragging(scroller, [kind], axis)] : []),
    );
  }, [listEl, enabled, lib, kind, token, axis, release]); // eslint-disable-line react-hooks/exhaustive-deps

  // Each item drags by its handle (or itself); registered as items come and go.
  const regs = useRef(new Map<string, { el: HTMLElement; handle: HTMLElement | null; off: () => void }>());
  useEffect(() => {
    if (!lib) return;
    const seen = new Set<string>();
    for (const [id, el] of els.current) {
      seen.add(id);
      const handle = handles.current.get(id) ?? null;
      const r = regs.current.get(id);
      if (r && r.el === el && r.handle === handle && latest.current.enabled) continue;
      r?.off();
      regs.current.delete(id);
      if (!latest.current.enabled) continue;
      const off = lib.draggable({
        element: el, ...(handle ? { dragHandle: handle } : {}),
        getInitialData: () => ({ kind, id, list: token }),
        onGenerateDragPreview: ({ nativeSetDragImage, location }) => {
          const b = latest.current.build;
          lib.liftPreview({ nativeSetDragImage, source: el, input: location.current.input, tilt: latest.current.tilt, ...(b ? { build: () => b(id, el) } : {}) });
        },
      });
      regs.current.set(id, { el, handle, off });
    }
    for (const [id, r] of regs.current) if (!seen.has(id)) { r.off(); regs.current.delete(id); }
  });
  useEffect(() => () => { for (const r of regs.current.values()) r.off(); regs.current.clear(); }, []);

  const refs = useRef(new Map<string, { item: (el: HTMLElement | null) => void; handle: (el: HTMLElement | null) => void }>());
  const refsOf = (id: string) => {
    let r = refs.current.get(id);
    if (!r) {
      r = {
        item: (el) => { if (el) els.current.set(id, el); else els.current.delete(id); },
        handle: (el) => { if (el) handles.current.set(id, el); else handles.current.delete(id); },
      };
      refs.current.set(id, r);
    }
    return r;
  };
  const moving = drag ? shifts(drag.order, drag.boxes, drag.id, drag.to) : null;
  return {
    listRef: setListEl,
    /** True while an item of this list is being dragged (the list wears `data-sorting`). */
    sorting: !!drag,
    /** Spread on each item: its ref, its slide, and whether it is the slot. */
    item: (id: string): { ref: (el: HTMLElement | null) => void; style?: CSSProperties; "data-sort"?: "slot" | "landed" } => {
      const d = moving?.get(id) ?? 0;
      return {
        ref: refsOf(id).item,
        ...(drag ? { style: { transform: d ? (axis === "vertical" ? `translateY(${d}px)` : `translateX(${d}px)`) : undefined, transition: "transform 200ms cubic-bezier(0.16, 1, 0.3, 1)" } } : {}),
        ...(drag?.id === id && !drag.dropped ? { "data-sort": "slot" as const } : landed === id ? { "data-sort": "landed" as const } : {}),
      };
    },
    /** The ref of an item's grip, when it drags by one. */
    handle: (id: string) => refsOf(id).handle,
  };
}
