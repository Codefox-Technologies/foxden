/**
 * In-memory token bucket rate limiter — the one Corsac and Pampas both
 * shipped. Per-process state suits a single-node deploy; a multi-node deploy
 * needs a shared store instead.
 *
 * Each (bucket, key) starts with `max` tokens and refills continuously at
 * max/windowMs — a full window after exhaustion the bucket is full again.
 * Entries are pruned once the map grows past MAX_ENTRIES, so an attacker
 * rotating keys can't grow memory without bound.
 *
 * The 429 error class stays in each product: routes map their own.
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

/** Same token-bucket state as `rateLimit`, plus the numbers the RateLimit-*
 * headers need. `ok` = allowed (a token was consumed). */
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

/** Give one consumed token back — for a consumer whose limited action never
 * actually happened (a send that was refused downstream). Capped at the
 * bucket's max; a missing entry (never consumed, or pruned) is a no-op. */
export function rateLimitRefund(bucket: string, key: string): void {
  const entry = entries.get(`${bucket}\u0000${key}`);
  if (entry) entry.tokens = Math.min(entry.max, entry.tokens + 1);
}

/** Drop every entry that has refilled to full — it carries no state. */
function prune(now: number): void {
  for (const [id, e] of entries) {
    if (e.tokens + ((now - e.last) * e.max) / e.windowMs >= e.max) entries.delete(id);
  }
}
