/**
 * The rules of four of the fox's easter eggs that have no other home (the
 * rest live beside the fox they belong to: fox-interact.ts, fox-game.ts,
 * fox-run.ts, fox-celebrate.ts). Pure, with the clock and the console left
 * to the caller, so tests/fox-eggs.test.mjs pins them in Node. It imports
 * nothing at runtime (one type), because every fox imports it.
 *
 * Every egg follows one recipe: the fox's own drawing and gestures, never a
 * new meaning for a moment, one short gesture on the chassis' curve, nothing
 * the user did not start more than once a session, no words more than once
 * ever, no sound, never on a primary action, a figure or the "now" marker,
 * never in a field or under a modal, never a key press or focus taken,
 * aria-hidden, still under reduced motion, and nothing loops.
 */

import type { FoxGesture } from "./fox-moments";

/**
 * What a fox standing by a FileDrop does with a file you give it, played as
 * its `cheer` (Fox.tsx): a hop for one the drop takes, and a puzzled double
 * head-tilt for one it refuses (the wrong type, too large, or a PDF the
 * server could not open). Never the flip: a file taken is not yet "it
 * worked", which is the upload's own success. Corsac's Upload document.
 */
export const FILE_EGG = { taken: "hop", refused: "sniff" } as const satisfies Record<string, FoxGesture>;

/** A read or a clear counts as the reason a view emptied for this long
 *  after it was made: long enough for a product's round trip. */
export const CLEARED_WINDOW_MS = 10_000;

/**
 * Whether a notification view that held `was` rows and now holds `left` was
 * emptied by the person themselves, their last read or clear having been at
 * `actedAt` (ms). Only then does the caught-up fox hop (Notifications.tsx);
 * a feed that empties on its own, or a view that was already empty, does not.
 */
export function queueCleared(was: number | null, left: number | null, actedAt: number, now: number): boolean {
  return !!was && left === 0 && now - actedAt < CLEARED_WINDOW_MS;
}

/** How long `Loading` waits before its fox comes to listen (Fox.tsx's
 *  WaitingFox): longer than any page that is merely slow. */
export const LONG_WAIT_MS = 6000;

/**
 * Calls `done` once, when a wait has run LONG_WAIT_MS; returns the cancel,
 * which is what a Loading that finished (its content arrived) calls. Never
 * more than once per call, so one Loading shows its fox once.
 */
export function watchLongWait(done: () => void): () => void {
  const timer = setTimeout(done, LONG_WAIT_MS);
  return () => clearTimeout(timer);
}

let greeted = false;

/**
 * The one line the fox writes to a developer's console, once per page load
 * (SuiteKeys asks on mount): the fox itself, drawn from its own paths in the
 * mark's orange (`fox` is that drawing as an image URL), and "Built by Codefox".
 * (Earlier it also named the product's own MCP server; the suite's one
 * MCP is now the codefox gateway, so no product claims a server of its own.)
 *
 * Returns console.log's arguments, or null on every call after the first.
 */
export function foxHello({ fox }: { fox: string }): string[] | null {
  if (greeted) return null;
  greeted = true;
  const drawing = `background: url("${fox}") left center / contain no-repeat; padding: 9px 16px;`;
  const words = "font: 600 12px/20px system-ui, sans-serif;";
  return [`%c %c Built by Codefox`, drawing, words];
}

/** Tests only: as if the page had just loaded. */
export function resetFoxHello(): void {
  greeted = false;
}
