"use client";

import { createElement, useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { anchorAt, anchoredTop, initialRange, planIndices, rowOffsets, rowPlan, rowsInView, settledEstimate, type RowPlan, type RowRange } from './virtual-rows';

/** A long list drawn a window at a time, for the List, Transcript and Thread.
 * The rows stay in normal flow inside their own list element, with a spacer
 * standing in for each run of rows that is not drawn, so the markup, the
 * styles and the semantics are the ones a short list has. Rows are measured
 * as they are drawn (and again whenever they change size), the browser's own
 * scroll anchoring is switched off on the container and the hook keeps the
 * row at the top of the viewport still instead, and the focused row is kept
 * drawn wherever the reader scrolls, so focus is never dropped to the page.
 * The arithmetic is virtual-rows.ts; this file is only the DOM around it. */

type Key = string | number;
export interface VirtualRowsOptions {
  /** How many rows the whole list has. */
  count: number;
  /** Windows the rows; false draws every row and does nothing else. */
  enabled: boolean;
  /** A row's height in CSS pixels before it has been measured. */
  estimate: number;
  /** Pixels drawn beyond each edge of the viewport; defaults to 600. */
  overscan?: number;
  /** Which end the first paint draws, and where an element scroller opens; a conversation opens at its end. */
  edge?: 'start' | 'end';
  /** A stable key for row `index`, so a measurement survives rows being added above it; defaults to the index. Keep it stable between renders (useCallback), or the offsets are recomputed on every scroll. */
  keyOf?: (index: number) => Key;
  /** Rows kept drawn wherever the reader scrolls, such as a roving tab stop. */
  keep?: readonly number[];
  /** Always draws the last n rows, such as a conversation's newest messages; defaults to 0. */
  tail?: number;
  /** Keeps the row at the top edge still when rows above it change size; defaults to true. Off where the viewport already does it. */
  anchor?: boolean;
}
export interface VirtualRows {
  /** Whether the rows are windowed. */
  enabled: boolean;
  /** The runs of rows to draw and the spacer heights between them. */
  plan: RowPlan;
  /** Ref for the element whose element children are the rows and spacers. */
  container: (node: HTMLElement | null) => void;
  /** What the container needs: the browser's scroll anchoring off, since the rows anchor themselves. */
  style: CSSProperties | undefined;
  /** The full-list index of the drawn row holding `node`, or -1. */
  indexOf: (node: Node | null) => number;
  /** Draws row `index`, scrolls it into view and focuses it, or the element `pick` returns from it. */
  focusIndex: (index: number, pick?: (row: HTMLElement) => HTMLElement | null) => void;
  /** Draws row `index` and scrolls it to the top of the viewport, or only into view with `nearest`. */
  scrollToIndex: (index: number, block?: 'start' | 'nearest') => void;
}
type Request = { index: number; focus: boolean; block: 'start' | 'nearest'; pick?: (row: HTMLElement) => HTMLElement | null };

const NONE: readonly number[] = [];
const byIndex = (index: number) => index;
const SPACER = 'data-virtual-spacer';
const rowsOf = (container: HTMLElement) => [...container.children].filter((child): child is HTMLElement => child instanceof HTMLElement && !child.hasAttribute(SPACER));

/** The nearest ancestor that scrolls vertically and has more than it shows, else null for the page. */
function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent && parent !== document.body && parent !== document.documentElement; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (/^(auto|scroll|overlay)$/.test(overflowY) && parent.scrollHeight > parent.clientHeight + 1) return parent;
  }
  return null;
}

/** Spacers sit among the rows, so they are the rows' own element, say nothing
 * to assistive technology and take no pointer (a row's hover never lights one).
 * A table's spacer is a row with one cell across every column. */
function spacer(tag: 'li' | 'div' | 'tr', key: string, height: number, columns: number) {
  if (tag === 'tr') return createElement('tr', { key, 'aria-hidden': true, [SPACER]: '', style: { pointerEvents: 'none' } }, createElement('td', { colSpan: columns, style: { height, padding: 0, border: 0 } }));
  return createElement(tag, { key, 'aria-hidden': true, [SPACER]: '', style: { height, padding: 0, margin: 0, border: 0, listStyle: 'none', flex: 'none', pointerEvents: 'none' } });
}

/** The children to render: each run of rows, with a spacer before it and after the last. `columns` is a table's column count. */
export function virtualChildren(plan: RowPlan, tag: 'li' | 'div' | 'tr', row: (index: number) => ReactNode, columns = 1): ReactNode[] {
  const out: ReactNode[] = [];
  plan.segments.forEach((segment, k) => {
    if (segment.before > 0) out.push(spacer(tag, `virtual-gap-${k}`, segment.before, columns));
    for (let index = segment.start; index < segment.end; index++) out.push(row(index));
  });
  if (plan.after > 0) out.push(spacer(tag, 'virtual-end', plan.after, columns));
  return out;
}

export function useVirtualRows({ count, enabled, estimate, overscan = 600, edge = 'start', keyOf = byIndex, keep = NONE, tail = 0, anchor = true }: VirtualRowsOptions): VirtualRows {
  const sizes = useRef(new Map<Key, number>());
  const settled = useRef<number | null>(null);
  const gap = useRef(0);
  const element = useRef<HTMLElement | null>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const focused = useRef<{ key: Key; index: number } | null>(null);
  const [view, setView] = useState<RowRange>(() => initialRange(count, estimate, edge));
  const [request, setRequest] = useState<Request | null>(null);
  const resize = useRef<ResizeObserver | null>(null);
  const observed = useRef(new Set<HTMLElement>());
  const keys = useRef(new WeakMap<Element, Key>());

  const [version, setVersion] = useState(0);
  const unit = settled.current ?? estimate;
  // Offsets change only when a size does; a scroll that moves the window reuses them.
  const offsets = useMemo(() => enabled ? rowOffsets(count, index => sizes.current.get(keyOf(index)) ?? unit, gap.current) : new Float64Array(1),
    [enabled, count, keyOf, unit, version]);
  // The focused row, found by key so rows added above it do not move focus to another row.
  let focusedIndex = -1;
  if (enabled && focused.current !== null) {
    const { key, index } = focused.current;
    if (index < count && keyOf(index) === key) focusedIndex = index;
    else for (let i = 0; i < count; i++) if (keyOf(i) === key) { focusedIndex = i; focused.current = { key, index: i }; break; }
  }
  const ranges: RowRange[] = [view];
  for (const index of [...keep, focusedIndex, request?.index ?? -1]) if (index >= 0 && index < count) ranges.push({ start: index, end: index + 1 });
  if (tail > 0) ranges.push({ start: count - tail, end: count });
  const plan: RowPlan = enabled ? rowPlan(offsets, gap.current, ranges) : { segments: count ? [{ start: 0, end: count, before: 0 }] : [], after: 0 };
  const indices = enabled ? planIndices(plan) : [];
  const latest = useRef({ offsets, indices, keyOf, count, estimate });
  latest.current = { offsets, indices, keyOf, count, estimate };

  /** The viewport's top edge measured from the first row's top, and its height. */
  const band = useCallback(() => {
    const node = element.current;
    if (!node) return null;
    const first = node.firstElementChild ?? node;
    const listTop = first.getBoundingClientRect().top;
    const box = scroller.current;
    const viewTop = box ? box.getBoundingClientRect().top + box.clientTop : 0;
    return { from: viewTop - listTop, height: box ? box.clientHeight : window.innerHeight };
  }, []);

  const update = useCallback(() => {
    const at = band();
    if (!at) return;
    const next = rowsInView(latest.current.offsets, gap.current, at.from - overscan, at.from + at.height + overscan);
    setView(previous => previous.start === next.start && previous.end === next.end ? previous : next);
  }, [band, overscan]);

  const scrollBy = useCallback((delta: number) => {
    if (scroller.current) scroller.current.scrollTop += delta;
    else window.scrollBy(0, delta);
  }, []);

  /** The full-list index of the drawn row holding `target`. */
  const indexOf = useCallback((target: Node | null) => {
    const node = element.current;
    let child: Element | null = target instanceof Element ? target : target?.parentElement ?? null;
    while (child && child.parentElement !== node) child = child.parentElement;
    if (!node || !child) return -1;
    const k = rowsOf(node).indexOf(child as HTMLElement);
    if (k < 0) return -1;
    return enabled ? latest.current.indices[k] ?? -1 : k;
  }, [enabled]);

  /** Measures rows: newly drawn ones by reading them all at once (one layout),
   * and rows already drawn from the resize observer's own sizes, so scrolling
   * never forces a layout per row. When a size changed, keeps the top row
   * still and redraws. */
  const measure = useCallback((entries?: readonly ResizeObserverEntry[]) => {
    const node = element.current;
    const { indices: drawn, keyOf: key, count: total, offsets: before, estimate: guess } = latest.current;
    if (!node) return;
    let changed = false;
    const record = (id: Key, height: number) => {
      const old = sizes.current.get(id);
      if (old === undefined || Math.abs(old - height) > 0.5) { sizes.current.set(id, height); changed = true; }
    };
    if (entries) {
      for (const entry of entries) {
        const id = keys.current.get(entry.target);
        // A row that has just left the window reports a final size of zero: it is gone, not empty.
        if (id === undefined || entry.target.parentElement !== node) continue;
        const box = entry.borderBoxSize?.[0];
        record(id, box ? box.blockSize : entry.target.getBoundingClientRect().height);
      }
    } else {
      const rows = rowsOf(node);
      if (rows.length !== drawn.length) return;
      const fresh = rows.flatMap((row, k) => { const id = key(drawn[k]!); return keys.current.get(row) === id ? [] : [{ row, id }]; });
      const heights = fresh.map(({ row }) => row.getBoundingClientRect().height);
      fresh.forEach(({ row, id }, i) => { keys.current.set(row, id); record(id, heights[i]!); observed.current.add(row); resize.current?.observe(row); });
      for (const row of observed.current) if (row.parentElement !== node) { resize.current?.unobserve(row); observed.current.delete(row); keys.current.delete(row); }
    }
    if (!changed) return;
    if (settled.current === null) settled.current = settledEstimate(sizes.current.values(), guess);
    const unitNow = settled.current;
    const after = rowOffsets(total, index => sizes.current.get(key(index)) ?? unitNow, gap.current);
    const at = anchor ? band() : null;
    const pin = at && at.from > 0 ? anchorAt(before, gap.current, at.from) : null;
    if (at && pin) {
      const delta = anchoredTop(after, pin) - at.from;
      if (Math.abs(delta) > 0.5) scrollBy(delta);
    }
    latest.current.offsets = after;
    setVersion(version => version + 1);
    update();
  }, [anchor, band, scrollBy, update]);

  // Listening: the scroller, the page's size, the rows' sizes and where focus sits.
  useLayoutEffect(() => {
    const node = element.current;
    if (!enabled || !node) return;
    const layout = getComputedStyle(node).display === 'contents' ? node.parentElement ?? node : node;
    const between = parseFloat(getComputedStyle(layout).rowGap);
    if (Number.isFinite(between) && between !== gap.current) { gap.current = between; setVersion(version => version + 1); }
    scroller.current = scrollerOf(node);
    if (edge === 'end' && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    let frame = 0, width = -1;
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); }); };
    const target: HTMLElement | Window = scroller.current ?? window;
    target.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    // A new width rewraps every row, so sizes measured at the old one are guesses again.
    const rows = new ResizeObserver(entries => {
      const own = entries.find(entry => entry.target === layout);
      const next = own ? own.contentRect.width : width;
      if (width < 0) width = next;
      if (Math.abs(next - width) > 1) {
        // Rows rewrap at a new width: forget every size and measure the drawn rows afresh.
        width = next; sizes.current.clear(); settled.current = null; keys.current = new WeakMap();
        measure();
      } else measure(entries);
    });
    rows.observe(layout);
    resize.current = rows;
    const onFocusIn = (event: FocusEvent) => {
      const index = indexOf(event.target as Node);
      if (index >= 0) focused.current = { key: latest.current.keyOf(index), index };
    };
    const onFocusOut = (event: FocusEvent) => { if (!node.contains(event.relatedTarget as Node | null)) focused.current = null; };
    // A display: contents wrapper has no box, so focus events are heard on its parent.
    layout.addEventListener('focusin', onFocusIn);
    layout.addEventListener('focusout', onFocusOut);
    update();
    return () => {
      cancelAnimationFrame(frame);
      target.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      layout.removeEventListener('focusin', onFocusIn);
      layout.removeEventListener('focusout', onFocusOut);
      rows.disconnect();
      resize.current = null;
      // Rows are observed afresh by the next listener, so none may look already known.
      observed.current.clear();
      keys.current = new WeakMap();
    };
  }, [enabled, edge, update, measure, indexOf]);

  useLayoutEffect(() => { if (enabled) update(); }, [enabled, count, update]);
  useLayoutEffect(() => { if (enabled) measure(); });

  // A requested row is drawn first, then revealed (and focused) once it is in the document.
  useLayoutEffect(() => {
    const node = element.current;
    if (!request || !node) return;
    const k = latest.current.indices.indexOf(request.index);
    const row = enabled ? rowsOf(node)[k] : rowsOf(node)[request.index];
    if (row) {
      const box = scroller.current;
      const rect = row.getBoundingClientRect();
      const top = box ? box.getBoundingClientRect().top + box.clientTop : 0;
      const bottom = top + (box ? box.clientHeight : window.innerHeight);
      if (request.block === 'start' || rect.top < top) scrollBy(rect.top - top);
      else if (rect.bottom > bottom) scrollBy(Math.min(rect.bottom - bottom, rect.top - top));
      if (request.focus) (request.pick?.(row) ?? row).focus({ preventScroll: true });
      if (enabled) update();
    }
    setRequest(null);
  }, [request, enabled, scrollBy, update]);

  return {
    enabled,
    plan,
    container: useCallback((node: HTMLElement | null) => { element.current = node; }, []),
    style: enabled ? { overflowAnchor: 'none' } : undefined,
    indexOf,
    focusIndex: useCallback((index: number, pick?: (row: HTMLElement) => HTMLElement | null) => setRequest({ index, focus: true, block: 'nearest', pick }), []),
    scrollToIndex: useCallback((index: number, block: 'start' | 'nearest' = 'start') => setRequest({ index, focus: false, block }), []),
  };
}
