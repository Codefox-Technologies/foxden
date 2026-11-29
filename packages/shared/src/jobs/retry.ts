/**
 * The suite's one retry schedule: how long a failed attempt waits before the
 * next. Dependency-free on purpose, so a plain-Node worker, Pulse's API and a
 * Drizzle product all read the same formula (`./retry-sql.ts` is the same
 * formula as a SQL expression, for a queue that reschedules in the UPDATE).
 *
 * The delay after failure `n` (1-based, so `n` counts the failure being
 * scheduled) is:
 *
 *   grown    = baseMs * factor^(n - 1)    (exponential; factor defaults to 2)
 *            | baseMs * n^2               (quadratic)
 *   capped   = min(capMs, grown)
 *   jittered = min(capMs, round(capped * (1 - jitter + 2 * jitter * random())))
 *   delay    = max(jittered, retryAfterMs)  when honourRetryAfter is set
 *
 * `n` below 1 is read as 1, and the exponent stops growing at 40, so a policy
 * with no cap still yields a finite date. A server's Retry-After is never cut
 * by the cap: it is the server saying when it will answer, and asking sooner
 * only spends an attempt.
 *
 * The schedules in use (each pinned by `tests/jobs-retry.test.ts`):
 *   - `OUTBOX_RETRY`: the shared outbox's default, 2^n minutes (2, 4, 8, ...).
 *   - Fennec's outbox and Cape's AI jobs: n^2 minutes, at most an hour.
 *   - Culpeo's Slack and WhatsApp deliveries: 1 s / 2 s doubling to 5 min, ±20%.
 *   - Cape's report projector: 2 s doubling to 15 min.
 */

export interface RetryPolicy {
  /** The delay after the first failure. */
  baseMs: number;
  /** How the delay grows with each further failure. Default exponential. */
  growth?: "exponential" | "quadratic";
  /** Exponential only: the multiplier per failure. Default 2. */
  factor?: number;
  /** No delay (before Retry-After) is longer than this. Default none. */
  capMs?: number;
  /** A fraction, 0 to 1: the delay is spread ±this much. Default 0. */
  jitter?: number;
  /** A server's Retry-After, when given, sets the floor. Default false. */
  honourRetryAfter?: boolean;
  /** Attempts before a job is dead, where the queue takes it from the policy. */
  maxAttempts?: number;
}

/** The shared outbox's schedule since it was written: 2^attempts minutes, five attempts. */
export const OUTBOX_RETRY: RetryPolicy = { baseMs: 2 * 60_000, maxAttempts: 5 };

/** The exponent stops here, so an uncapped policy cannot overflow a date. */
export const MAX_EXPONENT = 40;

export interface RetryDelayOptions {
  /** The server's Retry-After, in milliseconds, if it sent one. */
  retryAfterMs?: number;
  /** For tests: the jitter's source. */
  random?: () => number;
}

/** Milliseconds to wait after failure `attempt` (1-based: it counts this failure). */
export function retryDelayMs(policy: RetryPolicy, attempt: number, opts: RetryDelayOptions = {}): number {
  const n = Math.max(1, Math.floor(attempt));
  const grown =
    policy.growth === "quadratic"
      ? policy.baseMs * n * n
      : policy.baseMs * (policy.factor ?? 2) ** Math.min(n - 1, MAX_EXPONENT);
  const cap = policy.capMs ?? Infinity;
  const capped = Math.min(cap, grown);
  const jitter = policy.jitter ?? 0;
  const random = opts.random ?? Math.random;
  const jittered = jitter > 0 ? Math.min(cap, Math.round(capped * (1 - jitter + 2 * jitter * random()))) : capped;
  const retryAfter = policy.honourRetryAfter ? retryAfterOf(opts.retryAfterMs) : 0;
  return Math.max(jittered, retryAfter);
}

/**
 * A Retry-After a handler attached to what it threw (`err.retryAfterMs`, in
 * milliseconds), or 0. The shared worker hands it to `failJob`, which honours
 * it only when the outbox's policy says so.
 */
export function retryAfterOf(value: unknown): number {
  const ms =
    typeof value === "number"
      ? value
      : value && typeof value === "object" && "retryAfterMs" in value
        ? (value as { retryAfterMs: unknown }).retryAfterMs
        : undefined;
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : 0;
}
