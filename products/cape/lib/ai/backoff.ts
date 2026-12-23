import { type RetryPolicy } from "@codefox/shared/jobs/retry.ts";

/** `./jobs.ts` applies the same rule in SQL. */
export const AI_MAX_ATTEMPTS = 6;

export const AI_RETRY: RetryPolicy = { baseMs: 60_000, growth: "quadratic", capMs: 60 * 60_000, maxAttempts: AI_MAX_ATTEMPTS };
