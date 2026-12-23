"use client";

import { useSyncExternalStore } from "react";

/** `null`: not read yet, or the read failed. */
let current: number | null = null;
const listeners = new Set<() => void>();

export function publishCallbackCount(next: number | null) {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

export function useCallbackCount(): number | null {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => current, () => null);
}
