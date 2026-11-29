/**
 * "You did something good": a module-level bus, like toast-store.ts, so
 * anything can call `celebrate()` without a provider. Every success toast
 * calls it (toast-store.ts), so a product never has to. What listens is a fox
 * that asked to (`<Fox celebrates />`), and it plays the `success` moment, a
 * flip.
 *
 * A flip is a treat, not a receipt: at most one per `CELEBRATE_GAP_MS`
 * however many things succeed at once (a bulk action posts one toast per
 * row), none in a hidden tab, none under reduced motion, and none spent when
 * nothing is listening. Headless, so tests/fox-celebrate.test.mjs runs it in
 * Node.
 *
 * One fox flips only once a session (`onFirstCelebration`): the rail's, which
 * lives behind the account block (Rail's `fox`) and comes up for the first
 * success and never again until the tab is closed.
 */

import type { SafeStorage } from "./storage";

export const CELEBRATE_GAP_MS = 15_000;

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
 * Like `onCelebrate`, for a fox that flips only on the first success of a tab
 * session. Its listener answers whether it really played: one it could not
 * show (off screen, not drawn yet) is not spent. Once it has played, `store`
 * keeps `key` and it is not asked again, even remounted, until the session
 * ends. Every other listener is asked exactly as before.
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

/** Tests only: forget the last celebration and every listener. */
export function resetCelebrations(): void {
  listeners.clear();
  last = -Infinity;
}
