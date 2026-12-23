/**
 * The fox's easter eggs that have no other home. Imports nothing at runtime, because every fox imports it. Every
 * egg: the fox's own gestures, never more than once a session unless the user started it, no sound, never on a
 * primary action, a figure or the "now" marker, never in a field or under a modal, no key press or focus taken,
 * still under reduced motion, nothing loops.
 */


/** Long enough for a product's round trip. */
export const CLEARED_WINDOW_MS = 10_000;

/**
 * Whether the person emptied the view themselves, their last read or clear at `actedAt` (ms). A feed that empties
 * on its own, or was already empty, does not count.
 */
export function queueCleared(was: number | null, left: number | null, actedAt: number, now: number): boolean {
  return !!was && left === 0 && now - actedAt < CLEARED_WINDOW_MS;
}

/** Longer than any page that is merely slow. */
export const LONG_WAIT_MS = 6000;

/** Calls `done` once, when a wait has run LONG_WAIT_MS; returns the cancel, for when the content arrived. */
export function watchLongWait(done: () => void): () => void {
  const timer = setTimeout(done, LONG_WAIT_MS);
  return () => clearTimeout(timer);
}

let greeted = false;

/**
 * The one line in a developer's console, once per page load. `fox` is the drawing as an image URL. Returns
 * console.log's arguments, or null after the first call.
 */
export function foxHello({ fox }: { fox: string }): string[] | null {
  if (greeted) return null;
  greeted = true;
  const drawing = `background: url("${fox}") left center / contain no-repeat; padding: 9px 16px;`;
  const words = "font: 600 12px/20px system-ui, sans-serif;";
  return [`%c %c Built by Codefox`, drawing, words];
}
