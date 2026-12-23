"use client";

import { useEffect, useRef } from "react";

const MARK = "libReach";

/**
 * A keyboard reaches a wide table's sideways scroll only if the table can take focus, so each one wider
 * than its box is made a focusable named region while it does not fit. An editable doc's text is already
 * focusable, so it is left alone. The editor's table view ignores attribute changes on its wrapper, so
 * this never makes it redraw.
 */
export function ReachableScroll() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const root = ref.current?.parentElement;
    if (!root) return;
    let frame = 0;
    const mark = () => {
      frame = 0;
      for (const el of root.querySelectorAll<HTMLElement>(".tableWrapper, div.lib-doc table")) {
        // A table grows after it is drawn (its face loads, its cells fill): its own size is watched too.
        resized.observe(el.querySelector("table") ?? el);
        const editable = el.closest<HTMLElement>("[contenteditable]")?.isContentEditable ?? false;
        const wide = !editable && el.scrollWidth > el.clientWidth + 1;
        if (wide && el.dataset[MARK] === undefined) {
          el.dataset[MARK] = "";
          el.tabIndex = 0;
          // A table keeps its own role and is named; the editor's wrapper around one becomes a region.
          if (el.tagName !== "TABLE") el.setAttribute("role", "region");
          el.setAttribute("aria-label", "Table, scrolls sideways");
        } else if (!wide && el.dataset[MARK] !== undefined) {
          delete el.dataset[MARK];
          el.removeAttribute("tabindex");
          el.removeAttribute("aria-label");
          if (el.tagName !== "TABLE") el.removeAttribute("role");
        }
      }
    };
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(mark);
    };
    const changed = new MutationObserver(soon);
    changed.observe(root, { childList: true, subtree: true });
    const resized = new ResizeObserver(soon);
    resized.observe(root);
    soon();
    void document.fonts.ready.then(soon);
    return () => {
      changed.disconnect();
      resized.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return <span ref={ref} hidden />;
}
