"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { Drawer } from "@/packages/brand/react/Dialog";

/**
 * The shell draws the drawer on the press, before the address moves (`PendingReview` in
 * `../shell/GrowthShell.tsx`), and this one takes over without sliding in a second time. On close the
 * focus goes back to the row that opened it.
 */
/** The same whether it is drawn on the press or by its route. */
export const REVIEW_DRAWER_LABEL = "Waiting for you";

export const reviewOpening: { opener: HTMLElement | null; drawnAt: number } = { opener: null, drawnAt: 0 };

/** The drawer drawn on the press is replaced within this long of being drawn: no second entrance. */
const HANDOFF_MS = 15_000;

/**
 * Held by the route's layout: each ask is its own page under it, and would otherwise close and open the
 * dialog again, dropping its toast stack. A move to any other page inside the app closes it too, since
 * the slot keeps what it drew.
 */
export function ReviewDialog({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const reviewing = pathname.startsWith("/review/");
  const was = useRef(false);
  const handoff = useRef(false);
  if (reviewing && !was.current) handoff.current = reviewOpening.drawnAt > 0 && Date.now() - reviewOpening.drawnAt < HANDOFF_MS;
  useEffect(() => {
    if (!reviewing) return;
    was.current = true;
    reviewOpening.drawnAt = 0;
    // The row that opened it gets the focus back once the page under it has settled.
    return () => {
      was.current = false;
      setTimeout(() => {
        // Still on a review (the drawer was drawn again, as React's strict mode does): it keeps its opener.
        if (window.location.pathname.startsWith("/review/") || document.querySelector("dialog[open]")) return;
        const opener = reviewOpening.opener;
        reviewOpening.opener = null;
        const href = opener?.getAttribute("href");
        // The page under the drawer may have been drawn again meanwhile: the same row, by its address.
        const row = opener?.isConnected ? opener : [...document.querySelectorAll<HTMLElement>("a[href]")].find((a) => a.getAttribute("href") === href);
        row?.focus({ preventScroll: true });
      }, 0);
    };
  }, [reviewing]);
  if (!reviewing) return null;
  return (
    <Drawer open onClose={() => router.back()} aria-label={REVIEW_DRAWER_LABEL} className={handoff.current ? "growth-review-handoff" : undefined}>
      {children}
    </Drawer>
  );
}
