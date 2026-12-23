"use client";

import { useEffect, type RefObject } from "react";

/**
 * How far down the page a board's view starts, as `--sx-view-top`, so every view fills the window to its foot
 * (app/wl-base.css, `--sx-view-room`). Read from the `.sx-view-mark` the board draws right above its view. The
 * first read waits until the board has painted and the page is idle.
 */
export function useViewTop(page: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = page.current;
    const mark = el?.querySelector<HTMLElement>(":scope > .sx-view-mark");
    if (!el || !mark || typeof ResizeObserver !== "function") return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const top = `${Math.round(mark.getBoundingClientRect().top + window.scrollY)}px`;
      if (el.style.getPropertyValue("--sx-view-top") !== top) el.style.setProperty("--sx-view-top", top);
    };
    const later = () => { if (!frame) frame = requestAnimationFrame(read); };
    const ro = new ResizeObserver(later);
    const watch = () => { ro.disconnect(); for (const c of el.children) { if (c === mark) break; ro.observe(c); } };
    const mo = new MutationObserver(() => { watch(); later(); });
    const start = () => { watch(); mo.observe(el, { childList: true }); window.addEventListener("resize", later); later(); };
    const idle = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(start, { timeout: 1000 }) : window.setTimeout(start, 300);
    return () => {
      if (typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle); else window.clearTimeout(idle);
      ro.disconnect(); mo.disconnect(); window.removeEventListener("resize", later); cancelAnimationFrame(frame);
    };
  }, [page]);
}
