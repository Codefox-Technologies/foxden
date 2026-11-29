import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Culpeo's side of the access-feed pairing.
 *
 * Three properties are pinned above the rest, because they are the ones a
 * mistake would make expensive:
 *
 *  1. **An unpaired instance never reaches the network and never denies.**
 *     Most Culpeo installs have no console wired at all, and this now runs on
 *     every authenticated request.
 *  2. **Shadow can never deny.** It evaluates and reports `wouldDeny`; only
 *     `enforce` turns that into a refusal.
 *  3. **Absent is not granted.** A user the fold has no entry for reads as
 *     `no_grant`, which is what makes an operator removed in the console lose
 *     a session this product issued.
 */

const CURSOR_1 = "1".padStart(20, "0");
const CURSOR_2 = "2".padStart(20, "0");

const grantedPage = (userId: string) => ({
  entries: [{
    kind: "granted", id: "grant_1", cursor: CURSOR_1, orgId: "org_codefox", identityId: "idn_1",
    app: "communications", externalUserId: userId, grantedAt: "2026-10-27T09:00:00.000Z",
    role: "member", expiresAt: null,
  }],
  nextCursor: CURSOR_1,
  servedAt: "2026-10-27T09:00:05.000Z",
});

const revokedPage = (userId: string) => ({
  entries: [{
    kind: "revoked", id: "rev_1", cursor: CURSOR_2, orgId: "org_codefox", identityId: "idn_1",
    app: "communications", externalUserId: userId, revokedAt: "2026-10-27T10:00:00.000Z",
    reason: "grant_revoked",
  }],
  nextCursor: CURSOR_2,
  servedAt: "2026-10-27T10:00:05.000Z",
});

/** Both halves of the pairing. The secret is what Admin mints as FEED_SECRET_COMMUNICATIONS. */
function pair() {
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  process.env.CODEFOX_AUTH_FEED_SECRET = "s".repeat(32);
}

interface FeedCall { url: string; headers: Headers }

/** Admin's feed, stubbed. `answer` is asked per call, 1-based. */
function stubFeed(answer: (call: number) => { status?: number; body?: unknown }): FeedCall[] {
  const calls: FeedCall[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers) });
    const { status = 200, body = {} } = answer(calls.length);
    if (status !== 200) return new Response("upstream failure", { status });
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
  return calls;
}

beforeEach(() => {
  vi.resetModules();
  // The fold lives in the shared runtime's keyed cache, not a Culpeo-local global.
  delete (globalThis as Record<string, unknown>).__codefoxAccess;
  process.env.DATABASE_URL = "postgres://x/y";
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.BASE_URL = "https://agent.example.test";
  process.env.ORG_NAME = "Test team";
  delete process.env.ACCESS_ENFORCEMENT;
  delete process.env.CODEFOX_AUTH_ORIGIN;
  delete process.env.CODEFOX_AUTH_FEED_SECRET;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("access feed", () => {
  it("is off, permissive and offline with no console paired, even under enforce", async () => {
    process.env.ACCESS_ENFORCEMENT = "enforce";
    const calls = stubFeed(() => ({ body: grantedPage("usr_1") }));
    const { accessFeedConfigured, decideAccess, enforcementMode } = await import("@/lib/access/feed");

    expect(accessFeedConfigured()).toBe(false);
    expect(await decideAccess("usr_1")).toEqual({ allow: true, wouldDeny: false, reason: null });
    expect(calls).toHaveLength(0);
    expect(enforcementMode()).toBe("off");
  });

  it("needs both halves — an origin with no secret is not a pairing", async () => {
    process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
    const calls = stubFeed(() => ({ body: grantedPage("usr_1") }));
    const { accessFeedConfigured, decideAccess } = await import("@/lib/access/feed");

    expect(accessFeedConfigured()).toBe(false);
    expect((await decideAccess("usr_1")).allow).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("folds a granted entry and allows that operator", async () => {
    pair();
    stubFeed(() => ({ body: grantedPage("usr_1") }));
    const { accessCursor, decideAccess } = await import("@/lib/access/feed");

    expect(await decideAccess("usr_1")).toEqual({ allow: true, wouldDeny: false, reason: null });
    expect(accessCursor()).toBe(CURSOR_1);
  });

  it("reports a revoked operator and still lets them in — shadow evaluates, it never denies", async () => {
    pair();
    stubFeed(() => ({ body: revokedPage("usr_1") }));
    const { decideAccess, enforcementMode } = await import("@/lib/access/feed");

    expect(enforcementMode()).toBe("shadow");
    expect(await decideAccess("usr_1")).toEqual({ allow: true, wouldDeny: true, reason: "grant_revoked" });
  });

  it("treats an operator with no entry as no_grant — absent is not granted", async () => {
    pair();
    stubFeed(() => ({ body: grantedPage("usr_1") }));
    const { decideAccess } = await import("@/lib/access/feed");

    expect(await decideAccess("usr_2")).toEqual({ allow: true, wouldDeny: true, reason: "no_grant" });
  });

  it("asks for this app's grants and revocations, signed", async () => {
    pair();
    const calls = stubFeed(() => ({ body: grantedPage("usr_1") }));
    const { decideAccess } = await import("@/lib/access/feed");
    await decideAccess("usr_1");

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain("https://admin.example.com/api/feed/access-changes");
    expect(calls[0]!.url).toContain("app=communications");
    // Percent-encoded, and asserted that way on purpose: a literal comma is what made every
    // poll 401 across the suite, because the server signs a path whose `,` is already `%2C`.
    expect(calls[0]!.url).toContain("kinds=granted%2Crevoked");
    expect(calls[0]!.headers.get("x-codefox-timestamp")).toMatch(/^\d+$/);
    expect(calls[0]!.headers.get("x-codefox-signature")).toMatch(/^sha256=[0-9a-f]{64}$/);
  });

  it("keeps the last good fold on a failed poll, and does not mark it fresh", async () => {
    pair();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-27T11:00:00.000Z"));
    const calls = stubFeed((call) => (call === 1 ? { body: grantedPage("usr_1") } : { status: 500 }));
    const { accessCursor, decideAccess } = await import("@/lib/access/feed");
    const { ACCESS_REFRESH_INTERVAL_MS } = await import("@codefox/shared/contracts/feed-runtime.ts");

    expect((await decideAccess("usr_1")).allow).toBe(true);
    expect(calls).toHaveLength(1);

    vi.setSystemTime(new Date(Date.now() + ACCESS_REFRESH_INTERVAL_MS + 1_000));
    expect(await decideAccess("usr_1")).toEqual({ allow: true, wouldDeny: false, reason: null });
    expect(accessCursor()).toBe(CURSOR_1);
    expect(calls).toHaveLength(2);

    // Still inside the interval, but a failed poll never advanced the clock — so this one
    // retries rather than sitting on a stale fold for a full minute.
    await decideAccess("usr_1");
    expect(calls).toHaveLength(3);
  });

  it("enforce denies a revoked operator", async () => {
    pair();
    process.env.ACCESS_ENFORCEMENT = "enforce";
    stubFeed(() => ({ body: revokedPage("usr_1") }));
    const { decideAccess, enforcementMode } = await import("@/lib/access/feed");

    expect(enforcementMode()).toBe("enforce");
    expect(await decideAccess("usr_1")).toEqual({ allow: false, wouldDeny: true, reason: "grant_revoked" });
  });

  it("refuses a misspelt mode at boot rather than guessing one", async () => {
    pair();
    process.env.ACCESS_ENFORCEMENT = "enforcing";
    const { enforcementMode } = await import("@/lib/access/feed");
    // `config()` parses the whole schema eagerly, and ACCESS_ENFORCEMENT is a zod enum: a
    // typo cannot quietly become "enforce" (which would deny everyone) or "off".
    expect(() => enforcementMode()).toThrow();
  });
});
