/** Imports nothing, so the kinds' union never makes an import cycle. */
export const SCORING_JOB_KINDS = ["scoring.feed", "scoring.decay", "scoring.rescore", "scoring.preview", "scoring.backfill", "scoring.fennec"] as const;
export type ScoringChainKind = "scoring.feed" | "scoring.decay" | "scoring.fennec";
