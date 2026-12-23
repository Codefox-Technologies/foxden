"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/**
 * The name's stretched link covers only its own cell while the table scrolls sideways, so a click
 * elsewhere on the row opens the record from here, Ctrl or Cmd in a new tab. A control in the row keeps
 * its own job, and so does selecting text.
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
