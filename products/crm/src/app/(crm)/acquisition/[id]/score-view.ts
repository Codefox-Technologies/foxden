/**
 * What the prospect page's score cards draw. A prospect the signal engine (V2) scored keeps its score in the
 * evaluation's pack contributions and leaves the five V1 components at nought, so the V1 bars summed to nothing and
 * said "not scored yet" beside its score (soft-launch test). "unscored" is only a prospect never scored.
 */
export type ScoreView = "signals" | "components" | "unscored";

export function scoreView(match: { lastScoredAt: Date | null }, evaluation: unknown): ScoreView {
  if (evaluation) return "signals";
  return match.lastScoredAt ? "components" : "unscored";
}
