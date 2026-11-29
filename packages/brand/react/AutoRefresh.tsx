"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Redraws the server page every `everyMs` while `active` and the tab is on
 * screen, so a page that shows what is happening now (a run, a reading) stays
 * true without a reload. A hidden tab is left alone: nobody is reading it.
 */
export function AutoRefresh({
  active = true,
  everyMs = 4000,
}: {
  /** False stops the interval: pass the thing that says the page is done (no rows still queued). */
  active?: boolean;
  /** How often to re-run the page; the two shipped pages use 4 s and 15 s. */
  everyMs?: number;
}) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, everyMs);
    return () => clearInterval(timer);
  }, [active, everyMs, router]);
  return null;
}
