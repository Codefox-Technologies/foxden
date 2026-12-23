"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { NavProgress as Bar } from "@brand/react/Notice";

/**
 * Listens in the capture phase: Next's `<Link>` calls `preventDefault()` in React's own handler first, so
 * in the bubble phase every navigation looks like a cancelled click. An `onClickCapture` that cancels a
 * click still runs first and is respected. Ten seconds is its ceiling, in case a navigation is abandoned.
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
