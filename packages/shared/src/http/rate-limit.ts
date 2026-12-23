/**
 * In-memory token bucket, per process: a multi-node deploy needs a shared store. Each (bucket, key) starts with
 * `max` tokens and refills continuously at max/windowMs. Pruned past MAX_ENTRIES, so rotating keys can't grow
 * memory.
 */

type Entry = { tokens: number; last: number; max: number; windowMs: number };

const entries = new Map<string, Entry>();
const MAX_ENTRIES = 10_000;

export interface RateLimitInfo {
  ok: boolean;
  limit: number;
  remaining: number;
  /** Seconds until this bucket has refilled to full (RateLimit-Reset). */
  resetSeconds: number;
}

/** `rateLimit` with the numbers the RateLimit-* headers need. `ok`: a token was consumed. */
export function rateLimitInfo(
  bucket: string,
  key: string,
  opts: { max: number; windowMs: number },
): RateLimitInfo {
  const now = Date.now();
  const id = `${bucket}\u0000${key}`;
  let entry = entries.get(id);
  if (entry) {
    entry.tokens = Math.min(opts.max, entry.tokens + ((now - entry.last) * opts.max) / opts.windowMs);
    entry.last = now;
    entry.max = opts.max;
    entry.windowMs = opts.windowMs;
  } else {
    if (entries.size >= MAX_ENTRIES) prune(now);
    entry = { tokens: opts.max, last: now, max: opts.max, windowMs: opts.windowMs };
    entries.set(id, entry);
  }
  const ok = entry.tokens >= 1;
  if (ok) entry.tokens -= 1;
  return {
    ok,
    limit: opts.max,
    remaining: Math.max(0, Math.floor(entry.tokens)),
    resetSeconds: Math.ceil(((opts.max - entry.tokens) * opts.windowMs) / opts.max / 1000),
  };
}

/** true = allowed (a token was consumed); false = over the limit. */
export function rateLimit(
  bucket: string,
  key: string,
  opts: { max: number; windowMs: number },
): boolean {
  return rateLimitInfo(bucket, key, opts).ok;
}

/**
 * Give one token back when the limited action never happened. Capped at the bucket's max; a missing entry is a
 * no-op.
 */
export function rateLimitRefund(bucket: string, key: string): void {
  const entry = entries.get(`${bucket}\u0000${key}`);
  if (entry) entry.tokens = Math.min(entry.max, entry.tokens + 1);
}

/** One `/api/v1` key's budget, the same in every product. */
export const API_KEY_LIMIT = { max: 120, windowMs: 60_000 };

/** The RateLimit-* headers for a decision: on a 429, and on what a keyed call answers. */
export function rateLimitHeaders(info: RateLimitInfo): Record<string, string> {
  return {
    "ratelimit-limit": String(info.limit),
    "ratelimit-remaining": String(info.remaining),
    "ratelimit-reset": String(info.resetSeconds),
  };
}

/** Seconds until an empty bucket holds one token again; the whole budget is back in `info.resetSeconds`. */
export function nextCallSeconds(info: RateLimitInfo, opts: { max: number; windowMs: number }): number {
  return Math.max(1, Math.ceil(info.resetSeconds - ((opts.max - 1) * opts.windowMs) / opts.max / 1000));
}

/** Drop every entry that has refilled to full — it carries no state. */
function prune(now: number): void {
  for (const [id, e] of entries) {
    if (e.tokens + ((now - e.last) * e.max) / e.windowMs >= e.max) entries.delete(id);
  }
}
