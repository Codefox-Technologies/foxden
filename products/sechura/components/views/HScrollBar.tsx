"use client";

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";

/**
 * A sideways scrollbar the view draws itself, because the browser's own can be invisible until something
 * scrolls. Sticky to the bottom of the window. It shows only while the view is wider than its box, and marks
 * the view `data-hbar` then, so the view's own bar gives way to it (app/sechura-table.css). aria-hidden: the
 * keyboard moves through the view itself.
 */
export const HBAR_H = 16;
const MIN_THUMB = 48;

export function HScrollBar({ target }: { target: RefObject<HTMLElement | null> }) {
  const bar = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  /** The thumb's room and size and how far the view scrolls, as last measured. */
  const geo = useRef({ room: 0, size: 0, max: 0 });
  const measureRef = useRef(() => {});
  /** Where the last press on the track sent the view, while it is still on its way there. */
  const goal = useRef<number | null>(null);
  const goalTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const el = target.current;
    if (!el) return;
    let frame = 0, placing = 0;
    const place = () => {
      placing = 0;
      const g = geo.current;
      if (thumb.current && g.max > 0) thumb.current.style.transform = `translateX(${Math.round((g.room * Math.min(g.max, el.scrollLeft)) / g.max)}px)`;
    };
    const measure = () => {
      frame = 0;
      const max = el.scrollWidth - el.clientWidth;
      const now = max > 1;
      el.toggleAttribute("data-hbar", now);
      setWide(now);
      const b = bar.current, t = thumb.current;
      if (!now || !b || !t) return;
      // Over the view's bottom edge, inside its border, beside its own vertical bar (and back over any gap or margin
      // its container puts between the two), with the room it takes given back below it. Where the browser still
      // draws its own sideways bar (Firefox), this one covers it.
      const own = getComputedStyle(el), box = getComputedStyle(b.parentElement!);
      const bottom = parseFloat(own.borderBottomWidth) || 0;
      const gap = /flex|grid/.test(box.display) ? parseFloat(box.rowGap) || 0 : 0;
      const up = HBAR_H + bottom + gap + (parseFloat(own.marginBottom) || 0);
      Object.assign(b.style, { marginTop: `${-up}px`, marginBottom: `${bottom}px`, marginLeft: `${el.clientLeft}px`, width: `${el.clientWidth}px` });
      const track = b.clientWidth - 2 * parseFloat(getComputedStyle(b).paddingLeft);
      const size = Math.min(track, Math.max(MIN_THUMB, Math.round((track * el.clientWidth) / el.scrollWidth)));
      geo.current = { room: track - size, size, max };
      t.style.width = `${size}px`;
      place();
    };
    measureRef.current = measure;
    const later = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const onScroll = () => { if (!placing) placing = requestAnimationFrame(place); };
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(later) : null;
    const watch = () => { if (!ro) return; ro.disconnect(); ro.observe(el); for (const c of el.children) ro.observe(c); };
    const mo = new MutationObserver(() => { watch(); later(); });
    // Not measured until the board has painted and the page is idle (as the table's drag library loads): marking the
    // view wide restyles it, and a 10k board's first paint carries none of that.
    const start = () => { watch(); mo.observe(el, { childList: true }); later(); };
    const idle = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(start, { timeout: 1000 }) : window.setTimeout(start, 300);
    return () => {
      if (typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle); else window.clearTimeout(idle);
      el.removeEventListener("scroll", onScroll); ro?.disconnect(); mo.disconnect(); cancelAnimationFrame(frame); cancelAnimationFrame(placing); el.removeAttribute("data-hbar");
    };
  }, [target]);

  // The bar has just been drawn: measure it now that it has a box.
  useEffect(() => { if (wide) measureRef.current(); }, [wide]);

  // A wheel over the bar scrolls the view sideways (a mouse's wheel turns vertically). Not passive: the page must not scroll too.
  useEffect(() => {
    const b = bar.current;
    if (!wide || !b) return;
    const onWheel = (e: WheelEvent) => {
      const el = target.current;
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!el || !d) return;
      e.preventDefault();
      el.scrollLeft += e.deltaMode === 1 ? d * 40 : e.deltaMode === 2 ? d * el.clientWidth : d;
    };
    b.addEventListener("wheel", onWheel, { passive: false });
    return () => b.removeEventListener("wheel", onWheel);
  }, [wide, target]);

  if (!wide) return null;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = target.current, t = thumb.current, b = bar.current;
    if (!el || !t || !b || e.button !== 0) return;
    e.preventDefault();
    const g = geo.current;
    if (e.target !== t) {
      // A press on the track pages towards it, as a native bar does; quick presses add up (from where the last one is going).
      const at = e.clientX - t.getBoundingClientRect().left;
      const to = Math.max(0, Math.min(g.max, (goal.current ?? el.scrollLeft) + (at < 0 ? -1 : 1) * el.clientWidth * 0.9));
      goal.current = to;
      el.scrollTo({ left: to, behavior: "smooth" });
      if (goalTimer.current) clearTimeout(goalTimer.current);
      goalTimer.current = setTimeout(() => { goal.current = null; }, 700);
      return;
    }
    const x0 = e.clientX, left0 = el.scrollLeft, per = g.max / Math.max(1, g.room);
    t.setPointerCapture(e.pointerId);
    b.setAttribute("data-dragging", "");
    const move = (ev: PointerEvent) => { el.scrollLeft = left0 + (ev.clientX - x0) * per; };
    const up = () => {
      b.removeAttribute("data-dragging");
      t.removeEventListener("pointermove", move);
      t.removeEventListener("pointerup", up);
      t.removeEventListener("pointercancel", up);
    };
    t.addEventListener("pointermove", move);
    t.addEventListener("pointerup", up);
    t.addEventListener("pointercancel", up);
  };

  return (
    <div ref={bar} className="sx-hbar" aria-hidden="true" onPointerDown={onPointerDown}>
      <div ref={thumb} className="sx-hbar-thumb" />
    </div>
  );
}
