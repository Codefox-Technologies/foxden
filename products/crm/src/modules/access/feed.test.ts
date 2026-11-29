import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `decideAccess` is Fennec's side of the access-feed rollout: three modes
 * (`off` / `shadow` / `enforce`), and the whole point of `shadow` is that it
 * can never deny — see codefox-shared's `evaluateAccess` for the contract this
 * wraps. What's Fennec-specific and worth pinning here is the *default*: an
 * unconfigured or newly-deployed app must come up in `shadow`, never
 * `enforce`, because `enforce` from day one denies every user the console
 * hasn't granted yet.
 */
describe("access feed config", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
    process.env.APP_SECRET = "test-secret-0123456789abcdef0123456789abcdef";
    delete process.env.ACCESS_ENFORCEMENT;
    delete process.env.CODEFOX_AUTH_ORIGIN;
    delete process.env.CODEFOX_AUTH_FEED_SECRET;
  });

  it("ACCESS_ENFORCEMENT defaults to shadow, not enforce", async () => {
    const { env } = await import("@/config/env");
    expect(env().ACCESS_ENFORCEMENT).toBe("shadow");
  });

  it("accessFeed() is false with no console configured, regardless of ACCESS_ENFORCEMENT", async () => {
    process.env.ACCESS_ENFORCEMENT = "enforce";
    const { features } = await import("@/config/env");
    expect(features.accessFeed()).toBe(false);
  });

  it("decideAccess never denies when the feed isn't configured, even under enforce", async () => {
    process.env.ACCESS_ENFORCEMENT = "enforce";
    const { decideAccess } = await import("./feed");
    const decision = await decideAccess("usr_anyone");
    expect(decision).toEqual({ allow: true, wouldDeny: false, reason: null });
  });

  /**
   * The 2026-08-03 lockout, pinned at Fennec's own boundary.
   *
   * A console that is configured but unreachable used to deny every user:
   * `enforce` + an empty fold read as `no_grant`. Denial is live again as of
   * 2026-09-03, so this is the test that keeps it from repeating — an
   * unreachable console costs a revocation up to a minute of latency, never
   * the team its access.
   */
  it("decideAccess allows under enforce when the console is configured but unreachable", async () => {
    process.env.ACCESS_ENFORCEMENT = "enforce";
    process.env.CODEFOX_AUTH_ORIGIN = "https://auth.invalid";
    process.env.CODEFOX_AUTH_FEED_SECRET = "feed-secret-at-least-32-characters-long!";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 503 })),
    );

    const { decideAccess } = await import("./feed");
    const decision = await decideAccess("usr_anyone");

    expect(decision.allow).toBe(true);
    expect(decision.reason).toBe("no_fact_yet");
    vi.unstubAllGlobals();
  });
});
