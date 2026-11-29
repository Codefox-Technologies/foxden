"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/**
 * A wide list's row clicks (Corwin, `Table`'s `wide`). Its name column
 * stays put while the table scrolls sideways, so the name's stretched link
 * (`row-link`) covers that cell only: a click anywhere else on the row opens
 * the same record from here, Ctrl or Cmd in a new tab. A control in the row
 * (a link, a box, a cell editor) keeps its own job, and so does selecting text.
 */
export function WideRowClicks() {
  const mark = useRef<HTMLSpanElement>(null);
  const router = useRouter();
  useEffect(() => {
    const wrap = mark.current?.parentElement;
    if (!wrap) return;
    const open = (e: MouseEvent) => {
      const target = e.target as Element;
      const row = target.closest("tbody tr");
      if (e.button !== 0 || !row || !wrap.contains(row)) return;
      if (target.closest("a, button, input, label, select, summary, [role='button']") || window.getSelection()?.toString()) return;
      const link = row.querySelector<HTMLAnchorElement>("a.row-link");
      if (!link) return;
      if (e.metaKey || e.ctrlKey) window.open(link.href, "_blank");
      else router.push(link.pathname + link.search);
    };
    wrap.addEventListener("click", open);
    return () => wrap.removeEventListener("click", open);
  }, [router]);
  return <span ref={mark} hidden />;
}
