/**
 * Per process, in memory. Defence in depth only: the routes already need the secret. Off unless
 * BOT_RATE_LIMIT=1.
 */

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  now?: () => number;
}

export interface RateLimitResult {
  ok: boolean;
  /** Seconds until the window resets, for a Retry-After header. 0 when ok. */
  retryAfterSec: number;
}

export interface RateLimiter {
  check(key: string): RateLimitResult;
}

// ponytail: one process, so expired keys are pruned only once the map is large.
const MAX_KEYS = 10_000;

export function createRateLimiter({ windowMs, max, now = Date.now }: RateLimitOptions): RateLimiter {
  const hits = new Map<string, { count: number; resetAt: number }>();

  return {
    check(key: string): RateLimitResult {
      const t = now();
      let entry = hits.get(key);
      if (!entry || entry.resetAt <= t) {
        if (hits.size >= MAX_KEYS) {
          for (const [k, v] of hits) if (v.resetAt <= t) hits.delete(k);
        }
        entry = { count: 0, resetAt: t + windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      if (entry.count > max) {
        return { ok: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - t) / 1000)) };
      }
      return { ok: true, retryAfterSec: 0 };
    },
  };
}
