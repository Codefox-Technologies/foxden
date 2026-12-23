/**
 * A leaf of its own: `./document.ts` and `./html.ts` import each other, so neither may read the other's values as it
 * loads.
 */
export const HTML_LIMITS = {
  elements: 3000,
  depth: 20,
  chars: 60_000,
  /** Before cleaning. */
  source: 120_000,
  /** Unwrapped (its words kept) whatever else: the walk stays shallow. */
  hardDepth: 100,
} as const;
