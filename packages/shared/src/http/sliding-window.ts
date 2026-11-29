/**
 * Small in-process sliding-window rate limiter: at most `limit` hits per key in
 * any `windowMs`. Per-process state is fine for a single-VPS deploy; a
 * horizontally scaled one needs a shared store instead.
 *
 * Fennec (inbound webhooks) and Pulse (an Express middleware over all of /api)
 * both use it; each keeps its own limits and wrapper. It was written twice, kept
 * in step by a mirror test, until Pulse's API took `@codefox/shared` through its
 * committed symlink.
 *
 * NOT the token bucket in `./rate-limit.ts`: that refills continuously and
 * namespaces buckets, so moving a caller from one to the other changes when it
 * starts refusing.
 */

const buckets = new Map<string, number[]>();

export function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    buckets.set(key, hits);
    return false;
  }
  hits.push(now);
  buckets.set(key, hits);

  if (buckets.size > 10_000) {
    // Prevent unbounded growth from spoofed keys.
    for (const [k, v] of buckets) {
      if (v.every((t) => now - t >= windowMs)) buckets.delete(k);
    }
  }
  return true;
}
