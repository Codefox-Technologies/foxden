/**
 * A module-level bus: anything can call `celebrate()` without a provider, and every success toast does. A `<Fox
 * celebrates />` listens. At most one flip per `CELEBRATE_GAP_MS`, none in a hidden tab, none under reduced
 * motion, and none spent when nothing is listening.
 */

import type { SafeStorage } from "./storage";

const CELEBRATE_GAP_MS = 15_000;

const listeners = new Set<() => void>();
let last = -Infinity;

function quiet(): boolean {
  if (typeof document !== "undefined" && document.hidden) return true;
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Asks every listening fox to flip. Returns whether one was asked. */
export function celebrate(): boolean {
  const now = Date.now();
  if (!listeners.size || now - last < CELEBRATE_GAP_MS || quiet()) return false;
  last = now;
  for (const listener of listeners) listener();
  return true;
}

export function onCelebrate(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * For a fox that flips only on the first success of a tab session. Its listener answers whether it really played:
 * one it could not show is not spent. Then `store` keeps `key`, so it is not asked again, even remounted.
 */
export function onFirstCelebration(store: SafeStorage, key: string, listener: () => boolean): () => void {
  if (store.get(key) !== null) return () => {};
  const once = () => {
    if (!listener()) return;
    store.set(key, "1");
    listeners.delete(once);
  };
  listeners.add(once);
  return () => {
    listeners.delete(once);
  };
}
