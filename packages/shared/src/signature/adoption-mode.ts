/** Evidence, not styling: rides the `signature_adopted` hash chain — widen lib/audit/events.ts with it. */
export const ADOPTION_MODES = ["type", "draw", "upload"] as const;

export type AdoptionMode = (typeof ADOPTION_MODES)[number];
