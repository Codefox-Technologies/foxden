"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { NavProgress as Bar } from "@brand/react/Notice";

/**
 * A thin accent bar across the top while a link's page is on its way (Dorian,
 * "every click needs a proper loading state"). It starts on the click
 * of any in-app link that goes somewhere new and stops when the URL changes,
 * so a slow server answer reads as "working", not as a click that missed.
 * Ten seconds is its ceiling, in case a navigation is abandoned.
 *
 * It listens in the capture phase. Next's `<Link>` calls `preventDefault()` in
 * React's own click handler, which runs on the document before a bubble
 * listener added later, so in the bubble phase every client navigation looked
 * like a cancelled click and the bar never showed (200 to 550 ms of
 * nothing on a row, a pager or the Overview's period). An `onClickCapture` that
 * cancels a click (the leads deck after a swipe) still runs first and is still
 * respected.
 *
 * The bar is the den library's (`NavProgress` in react/Notice.tsx, promoted
 * from this file); what stays here is when it runs, which is the router's.
 */
export function NavProgress() {
  const pathname = usePathname();
  const search = useSearchParams();
  const [busy, setBusy] = useState(false);

  useEffect(() => setBusy(false), [pathname, search]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin) return;
      if (url.pathname === location.pathname && url.search === location.search) return;
      setBusy(true);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  useEffect(() => {
    if (!busy) return;
    document.documentElement.dataset.navigating = "";
    const stop = setTimeout(() => setBusy(false), 10_000);
    return () => {
      clearTimeout(stop);
      delete document.documentElement.dataset.navigating;
    };
  }, [busy]);

  return <Bar active={busy} />;
}
