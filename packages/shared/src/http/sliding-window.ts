/**
 * At most `limit` hits per key in any `windowMs`, per process: a scaled-out deploy needs a shared store. NOT the
 * token bucket in `./rate-limit.ts`, which refills continuously: moving a caller between them changes when it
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
