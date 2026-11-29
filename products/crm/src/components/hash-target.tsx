"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * A link to part of another page (`/leads/…#meetings` from the Overview's
 * meetings) opens that page at that part. Next scrolls to it once, on the
 * first draw after the address changes, and a page that draws its loading
 * state first has no such part yet: Next scrolled to the top instead, and the
 * part never came into view (the browser checks). This scrolls to it
 * as soon as it is drawn.
 */
export function HashTarget() {
  const pathname = usePathname();
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id) return;
    const land = () => {
      const target = document.getElementById(id);
      target?.scrollIntoView();
      return target !== null;
    };
    if (land()) return;
    const watch = new MutationObserver(() => {
      if (land()) watch.disconnect();
    });
    watch.observe(document.body, { childList: true, subtree: true });
    // ponytail: a part that is not drawn within ten seconds is not waited for.
    const stop = window.setTimeout(() => watch.disconnect(), 10_000);
    return () => {
      watch.disconnect();
      window.clearTimeout(stop);
    };
  }, [pathname]);
  return null;
}
