import { clientIp as readClientIp, type HeaderBag } from "@codefox/shared/http/client-ip.ts";

/**
 * The in-process buckets the device endpoints share.
 *
 * Same shape and same reasoning as `/api/token`'s: one container per stack, so
 * an in-memory map IS the limiter, and a restart resetting it to empty is
 * strictly safer than persisting it. Factored out only because three routes
 * need it — not as a general-purpose abstraction.
 */
export interface Limiter {
  limited(key: string, now: number): boolean;
}

/** Most buckets kept at once: past it, expired ones go first, then the oldest, so memory stays bounded. */
const MAX_BUCKETS = 10_000;

export function rateLimiter({ limit, windowMs, maxBuckets = MAX_BUCKETS }: { limit: number; windowMs: number; maxBuckets?: number }): Limiter {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return {
    limited(key, now) {
      const bucket = buckets.get(key);
      if (!bucket || now >= bucket.resetAt) {
        if (!bucket && buckets.size >= maxBuckets) {
          for (const [k, b] of buckets) if (now >= b.resetAt) buckets.delete(k);
          // Still full of live buckets: drop the oldest (Map keeps insertion order), never grow.
          if (buckets.size >= maxBuckets) buckets.delete(buckets.keys().next().value as string);
        }
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return false;
      }
      bucket.count += 1;
      return bucket.count > limit;
    },
    // Only for tests: how many buckets are held.
    get size() {
      return buckets.size;
    },
  } as Limiter & { size: number };
}

/**
 * One key per network, not per address: a visitor holding an IPv6 /64 owns 2^64 addresses and would otherwise
 * take a fresh bucket per request. IPv4 and anything unparseable keep the address as written.
 */
export function limiterKey(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip; // IPv4, IPv4-mapped IPv6, or "unknown"
  const [head = "", tail] = ip.toLowerCase().split("::");
  const front = head.split(":").filter(Boolean);
  const back = tail === undefined ? [] : tail.split(":").filter(Boolean);
  const groups = tail === undefined ? front : [...front, ...Array<string>(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  if (groups.length < 4 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return ip;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * nginx (deploy/nginx-auth.conf) is the only thing in front of this app and it
 * sets `X-Forwarded-For` by appending the peer, so the last entry is the real client. A missing
 * header buckets as "unknown" — one shared bucket, deliberately, because the
 * alternative is no limit at all.
 */
export function clientIp(request: Request | HeaderBag): string {
  // nginx sets X-Real-IP to the peer address outright, and APPENDS the peer
  // to X-Forwarded-For (`$proxy_add_x_forwarded_for`) — so the trustworthy
  // entry is the LAST one, not the first. Reading the first let any caller
  // pick a fresh rate-limit bucket per request by sending its own header,
  // and wrote that made-up address into the audit trail.
  return readClientIp(request, { hop: "last", realIp: "prefer" }) ?? "unknown";
}
