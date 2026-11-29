"use client";

import { useEffect, useSyncExternalStore } from "react";

/*
 * Which rail item a page belongs to when its address does not say: a lead at
 * Discovery booked or sat lives at /leads/<id> but is worked on the
 * Opportunities board, so the rail lights Opportunities there. The rail sits in
 * the layout, beside the page rather than above it, so the page tells it
 * through this one value instead of a context it cannot provide.
 */
let current: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The rail item the page in view asked for, or null to go by the address. */
export function useNavAs(): string | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}

/** Rendered by a page: light `href` in the rail while it is on screen. */
export function NavAs({ href }: { href: string }) {
  useEffect(() => {
    current = href;
    emit();
    return () => {
      current = null;
      emit();
    };
  }, [href]);
  return null;
}
