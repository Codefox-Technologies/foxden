import { clientIp as readClientIp, type HeaderBag } from "@codefox/shared/http/client-ip.ts";

/** In-process buckets: Admin runs as one container, and a restart only empties them. */
interface Limiter {
  limited(key: string, now: number): boolean;
}

/** Past it, expired ones go first, then the oldest, so memory stays bounded. */
const MAX_BUCKETS = 10_000;

export function rateLimiter({ limit, windowMs, maxBuckets = MAX_BUCKETS }: { limit: number; windowMs: number; maxBuckets?: number }): Limiter {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return {
    limited(key, now) {
      const bucket = buckets.get(key);
      if (!bucket || now >= bucket.resetAt) {
        if (!bucket && buckets.size >= maxBuckets) {
          for (const [k, b] of buckets) if (now >= b.resetAt) buckets.delete(k);
          // Map keeps insertion order, so the first key is the oldest.
          if (buckets.size >= maxBuckets) buckets.delete(buckets.keys().next().value as string);
        }
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return false;
      }
      bucket.count += 1;
      return bucket.count > limit;
    },
    // Only for tests.
    get size() {
      return buckets.size;
    },
  } as Limiter & { size: number };
}

/** One key per network: a visitor holding an IPv6 /64 would otherwise take a fresh bucket per request. */
export function limiterKey(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip; // IPv4, IPv4-mapped IPv6, or "unknown"
  const [head = "", tail] = ip.toLowerCase().split("::");
  const front = head.split(":").filter(Boolean);
  const back = tail === undefined ? [] : tail.split(":").filter(Boolean);
  const groups = tail === undefined ? front : [...front, ...Array<string>(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  if (groups.length < 4 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return ip;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** A missing header is one shared "unknown" bucket on purpose: the alternative is no limit at all. */
export function clientIp(request: Request | HeaderBag): string {
  // nginx sets X-Real-IP to the peer and APPENDS the peer to X-Forwarded-For, so only the LAST entry can be
  // trusted. Reading the first let a caller pick its own rate-limit bucket and write a made-up address into the
  // audit trail.
  return readClientIp(request, { hop: "last", realIp: "prefer" }) ?? "unknown";
}
