"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/** Next scrolls to a link's part only on the first draw, before a page that draws a loading state has it. */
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
    // A part that is not drawn within ten seconds is not waited for.
    const stop = window.setTimeout(() => watch.disconnect(), 10_000);
    return () => {
      watch.disconnect();
      window.clearTimeout(stop);
    };
  }, [pathname]);
  return null;
}
