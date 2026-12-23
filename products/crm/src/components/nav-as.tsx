"use client";

import { useEffect, useSyncExternalStore } from "react";

/*
 * Which rail item a page belongs to when its address does not say: a lead at Discovery lives at
 * /leads/<id> but is worked on the Opportunities board. The rail sits beside the page rather than above
 * it, so a context cannot carry this.
 */
let current: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Null: go by the address. */
export function useNavAs(): string | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}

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
