import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";

/** Plan 05 A1's retry rule for AI jobs: at most six attempts, min(attempts², 60) minutes apart (`./jobs.ts` applies it in SQL). */
export const AI_MAX_ATTEMPTS = 6;

/** The same rule as the suite's shared retry policy (`@codefox/shared/jobs/retry.ts`), which also writes its SQL. */
export const AI_RETRY: RetryPolicy = { baseMs: 60_000, growth: "quadratic", capMs: 60 * 60_000, maxAttempts: AI_MAX_ATTEMPTS };

/** Minutes until a retryable failure is tried again: 1, 4, 9, 16, 25, … at most an hour. */
export function retryDelayMinutes(attempts: number): number {
  return retryDelayMs(AI_RETRY, attempts) / 60_000;
}
