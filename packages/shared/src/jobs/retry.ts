/**
 * How long a failed attempt waits; `./retry-sql.ts` must say the same. Dependency-free. For failure `n` (1-based,
 * counting the one being scheduled):
 * grown = baseMs * factor^(n - 1), or baseMs * n^2 (quadratic)
 * capped = min(capMs, grown)
 * jittered = min(capMs, round(capped * (1 - jitter + 2 * jitter * random())))
 * delay = max(jittered, retryAfterMs) when honourRetryAfter is set
 * A server's Retry-After is never cut by the cap: asking sooner only spends an attempt.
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

/** 2^attempts minutes, five attempts. */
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
 * A Retry-After a handler attached to what it threw, in milliseconds, or 0. `failJob` honours it only when the
 * policy says so.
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
