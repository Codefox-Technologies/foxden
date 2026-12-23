import { dismissToast } from "@/packages/brand/react/Toaster";
import { UNDO_TOAST } from "./undo-keys";

/**
 * A cell shows its new value the moment it is typed, so a reload in that second would throw the change
 * away with nothing said. While a write is out, leaving the page raises the browser's own "Leave site?"
 * question.
 */
let out = 0;
let listening = false;

function guard(e: BeforeUnloadEvent) {
  if (out === 0) return;
  e.preventDefault();
  // Older browsers want a returnValue as well.
  e.returnValue = "";
}

/** A toast still offering to undo what came before it goes. */
export function whileSaving<T>(p: Promise<T>): Promise<T> {
  if (!listening && typeof window !== "undefined") {
    window.addEventListener("beforeunload", guard);
    listening = true;
  }
  out++;
  dismissToast(UNDO_TOAST);
  return p.finally(() => { out--; });
}

export function tracked<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return (...args) => whileSaving(fn(...args));
}
