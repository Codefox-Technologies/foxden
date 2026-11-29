"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { NavProgress } from "./Notice";

/**
 * The thin bar across the top of the window while a link's page is on its way, and when it runs. Mount it once in a
 * shell. It starts on the click of any in-app link that goes somewhere new and stops when the address changes, so a
 * server that takes half a second to answer reads as "working", not as a click that missed. It waits `delayMs`
 * before it draws, so a page that opens at once shows no flash of a bar, and gives up after `giveUpMs`, in case a
 * navigation is abandoned.
 *
 * It listens in the capture phase. Next's `<Link>` calls `preventDefault()` in React's own click handler, which
 * runs on the document before a bubble listener added later, so in the bubble phase every client navigation looked
 * like a cancelled click and the bar never showed. A handler that cancels a click in the capture phase still runs
 * first and is still respected.
 *
 * Promoted from Fennec's `components/nav-progress.tsx` when Admin needed the same bar: the bar itself
 * was already the library's (`NavProgress`), and this is the half that knows the router. While it runs,
 * `<html data-navigating>` is set, for a product that dims or freezes something of its own.
 */
export function RouteProgress({ label, delayMs = 120, giveUpMs = 10_000 }: {
  /** Accessible name of the bar; the library's "Loading page" words when left out. */
  label?: string;
  /** How long a navigation runs before the bar draws; 120 ms by default, so an instant page shows none. */
  delayMs?: number;
  /** How long the bar runs with no change of address before it gives up; ten seconds by default. */
  giveUpMs?: number;
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(false);

  useEffect(() => setBusy(false), [pathname, search]);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
      const url = new URL(link.href, location.href);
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
    const show = setTimeout(() => setShown(true), delayMs);
    const stop = setTimeout(() => setBusy(false), giveUpMs);
    return () => {
      clearTimeout(show);
      clearTimeout(stop);
      setShown(false);
      delete document.documentElement.dataset.navigating;
    };
  }, [busy, delayMs, giveUpMs]);

  return <NavProgress active={busy && shown} label={label} />;
}
