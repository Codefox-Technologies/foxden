/**
 * Imports nothing, so the kinds' union never makes an import cycle. No summary is queued any more: its kind stays for
 * the ones that were waiting.
 */
export const FEEDBACK_JOB_KINDS = [
  "feedback.summarise",
  "feedback.score_posts",
] as const;
export type FeedbackChainKind = never;
