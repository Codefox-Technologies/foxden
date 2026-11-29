import { describe, expect, it } from "vitest";
import {
  newSessionToken,
  renewedExpiry,
  sessionDigest,
  sessionExpiry,
  SESSION_RENEW_BELOW_MS,
  SESSION_TTL_MS,
} from "../src/auth/db-session.ts";

describe("db-session", () => {
  it("mints a prefixed opaque token and stores only its digest (a leaked table is not a cookie jar)", () => {
    const token = newSessionToken();
    expect(token).toMatch(/^ses_[0-9A-Za-z]{32}$/);
    expect(newSessionToken("stf_")).toMatch(/^stf_/);
    expect(sessionDigest(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(sessionDigest(token)).not.toContain(token);
  });

  it("rolls a session forward only once it is inside the renewal window", () => {
    const now = new Date("2026-10-01T00:00:00Z");
    const fresh = sessionExpiry(now);
    expect(fresh.getTime() - now.getTime()).toBe(SESSION_TTL_MS);
    expect(renewedExpiry(fresh, now)).toBeNull();
    const ageing = new Date(now.getTime() + SESSION_RENEW_BELOW_MS - 1);
    expect(renewedExpiry(ageing, now)?.getTime()).toBe(now.getTime() + SESSION_TTL_MS);
  });

  it("never renews under a fixed-lifetime policy (an 8-hour shift session stays 8 hours)", () => {
    const now = new Date();
    const policy = { ttlMs: 8 * 60 * 60 * 1000, renewBelowMs: 0 };
    expect(renewedExpiry(new Date(now.getTime() + 1000), now, policy)).toBeNull();
    expect(sessionExpiry(now, policy).getTime() - now.getTime()).toBe(policy.ttlMs);
  });
});
