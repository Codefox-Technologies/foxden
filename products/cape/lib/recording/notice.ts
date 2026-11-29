/**
 * The recording notice's words (0079), pure and client-safe: the policy (`lib/admin/recording-policy.ts`), Settings →
 * Recording and the driver goldens all read them from here.
 */
/** Spoken when the policy names no words of its own. */
export const DEFAULT_NOTICE_TEXT = "This call may be recorded for quality and training.";
/** The plans' own bound on a spoken prompt (`PROMPT_MAX_CHARS`, `lib/engine/plan/voicemail.ts`); 0079's CHECK says the same. */
export const NOTICE_MAX_CHARS = 400;
