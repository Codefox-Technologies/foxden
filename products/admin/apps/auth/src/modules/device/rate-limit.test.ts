import { describe, expect, it } from "vitest";
import { clientIp, limiterKey, rateLimiter } from "./rate-limit";

describe("rateLimiter", () => {
  it("allows up to the limit, then refuses within the window", () => {
    const limiter = rateLimiter({ limit: 3, windowMs: 1000 });
    const now = 1_000_000;
    expect(limiter.limited("a", now)).toBe(false);
    expect(limiter.limited("a", now)).toBe(false);
    expect(limiter.limited("a", now)).toBe(false);
    expect(limiter.limited("a", now)).toBe(true);
  });

  it("buckets per key", () => {
    const limiter = rateLimiter({ limit: 1, windowMs: 1000 });
    expect(limiter.limited("a", 0)).toBe(false);
    expect(limiter.limited("b", 0)).toBe(false);
    expect(limiter.limited("a", 0)).toBe(true);
  });

  it("reopens after the window", () => {
    const limiter = rateLimiter({ limit: 1, windowMs: 1000 });
    expect(limiter.limited("a", 0)).toBe(false);
    expect(limiter.limited("a", 500)).toBe(true);
    expect(limiter.limited("a", 1001)).toBe(false);
  });
});

describe("clientIp", () => {
  it("takes X-Real-IP, else the LAST X-Forwarded-For entry — the one nginx appended, not one the client sent", () => {
    // nginx: proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for —
    // a client that sends its own header gets the peer address appended
    // after it. The first entry is whatever the caller chose.
    const spoofed = new Request("https://admin.example.com/x", {
      headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.7" },
    });
    expect(clientIp(spoofed)).toBe("203.0.113.7");
    const real = new Request("https://admin.example.com/x", {
      headers: { "x-real-ip": "203.0.113.9", "x-forwarded-for": "1.1.1.1, 203.0.113.9" },
    });
    expect(clientIp(real)).toBe("203.0.113.9");
  });

  it("falls back to one shared bucket rather than to no limit", () => {
    expect(clientIp(new Request("https://admin.example.com/x"))).toBe("unknown");
  });
});

describe("limiterKey", () => {
  it("groups every address of one IPv6 /64 into one key, however it is written", () => {
    const a = limiterKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd");
    expect(limiterKey("2001:DB8:1:2::1")).toBe(a);
    expect(limiterKey("2001:0db8:0001:0002:0:0:0:ffff")).toBe(a);
    expect(limiterKey("2001:db8:1:3::1")).not.toBe(a);
    expect(limiterKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
  });

  it("leaves IPv4, mapped IPv4 and unknown as they are", () => {
    for (const ip of ["203.0.113.7", "::ffff:203.0.113.7", "unknown", "garbage:"]) expect(limiterKey(ip)).toBe(ip);
  });
});

describe("rateLimiter memory", () => {
  it("prunes expired buckets, and never holds more than its bound", () => {
    const limiter = rateLimiter({ limit: 1, windowMs: 1000, maxBuckets: 3 }) as ReturnType<typeof rateLimiter> & { size: number };
    for (const k of ["a", "b", "c"]) limiter.limited(k, 0);
    expect(limiter.size).toBe(3);
    limiter.limited("d", 2000); // a, b, c expired: swept
    expect(limiter.size).toBe(1);
    for (const k of ["e", "f", "g", "h"]) limiter.limited(k, 2001); // all live: oldest dropped
    expect(limiter.size).toBe(3);
  });
});
