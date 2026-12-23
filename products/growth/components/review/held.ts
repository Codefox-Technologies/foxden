import { useSyncExternalStore } from "react";
import { TOAST_LIMIT, dismissToast, getToasts, subscribeToasts, toast, toastError, toastsPaused } from "@/packages/brand/react/toast-store";

/**
 * Release or Send back folds the ask away at once; its own server action runs only after about five
 * seconds. Undo inside the window means it was never called, and a page closed inside it releases
 * nothing. One store for the whole signed-in app, so every list agrees on what was let go.
 * The window stops while the toast stack is paused (hovered, focused, F8) or its toast is out of sight,
 * so a person reaching for Undo never loses it.
 */

export const HOLD_MS = 5000;

type Snapshot = {
  /** Let go or sent back in this page's life, still in the window or done: no queue shows them again. */
  held: ReadonlySet<string>;
  /** The one row folding away now (the queue animates it, then calls `folded`). */
  folding: string | null;
  done: number;
};

let state: Snapshot = { held: new Set(), folding: null, done: 0 };
const EMPTY: Snapshot = { held: new Set(), folding: null, done: 0 };
const listeners = new Set<() => void>();
type Window = { toastId: string; remaining: number; startedAt: number; clock: ReturnType<typeof setTimeout> | null; fire: () => void };
const windows = new Map<string, Window>();
let following: (() => void) | null = null;

/** Each clock runs while the stack is not paused and its toast is drawn (or was closed). */
function settle(): void {
  const paused = toastsPaused();
  const all = getToasts();
  const drawn = new Set(all.slice(-TOAST_LIMIT).map((t) => t.id));
  const queued = new Set(all.map((t) => t.id));
  const now = Date.now();
  for (const w of windows.values()) {
    // A toast the person closed is no longer queued: its window simply runs out.
    const runs = !paused && (drawn.has(w.toastId) || !queued.has(w.toastId));
    if (runs && !w.clock) {
      w.startedAt = now;
      w.clock = setTimeout(w.fire, w.remaining);
    } else if (!runs && w.clock) {
      clearTimeout(w.clock);
      w.clock = null;
      w.remaining = Math.max(0, w.remaining - (now - w.startedAt));
    }
  }
  if (!windows.size && following) {
    following();
    following = null;
  }
}

const set = (next: Partial<Snapshot>) => {
  state = { ...state, ...next };
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The server's render sees nothing held. */
export function useHeld(): Snapshot {
  return useSyncExternalStore(subscribe, () => state, () => EMPTY);
}

/** Read at the moment of a move, outside a render. */
export function heldNow(): ReadonlySet<string> {
  return state.held;
}

export function folded(key: string): void {
  if (state.folding === key) set({ folding: null });
}

export type Answer = { error?: string; notice?: string };

/**
 * `run` is called only once the window has passed; a refusal or a failure brings the ask back, with the
 * reason. `after` runs once the action answered.
 */
export function hold(key: string, opts: { words: string; failWords: string; run: () => Promise<Answer>; after?: () => void; ms?: number }): void {
  if (windows.has(key)) return;
  const ms = opts.ms ?? HOLD_MS;
  const back = () => {
    const held = new Set(state.held);
    held.delete(key);
    set({ held, done: Math.max(0, state.done - 1), folding: state.folding === key ? null : state.folding });
  };
  // Kept: the store gives it no clock and never drops it out of sight; this window ends it.
  const toastId = toast(opts.words, {
    tone: "success",
    keep: true,
    action: {
      label: "Undo",
      onClick: () => {
        const w = windows.get(key);
        if (!w) return;
        if (w.clock) clearTimeout(w.clock);
        windows.delete(key);
        back();
        settle();
      },
    },
  });
  const fire = async () => {
    windows.delete(key);
    dismissToast(toastId);
    try {
      const answer = await opts.run();
      if (answer?.error) {
        back();
        toastError(opts.failWords, new Error(answer.error));
      }
    } catch (err) {
      back();
      toastError(opts.failWords, err);
    } finally {
      opts.after?.();
    }
  };
  windows.set(key, { toastId, remaining: ms, startedAt: Date.now(), clock: null, fire });
  following ??= subscribeToasts(settle);
  settle();
  set({ held: new Set(state.held).add(key), folding: key, done: state.done + 1 });
}
