"use client";

import { useSyncExternalStore } from "react";

/**
 * Whether Show authors is on, and for which page: the byline's "Show authors" (ShowAuthorsToggle.tsx) turns it
 * on, and the page's body (ShowAuthors.tsx) draws it. Held in the browser only, for the page it was turned on for, so
 * the next page opens without it.
 */
let shown: string | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function setShowAuthors(pageId: string, on: boolean): void {
  shown = on ? pageId : shown === pageId ? null : shown;
  for (const notify of listeners) notify();
}

export function useShowAuthors(pageId: string): boolean {
  return useSyncExternalStore(subscribe, () => shown === pageId, () => false);
}
