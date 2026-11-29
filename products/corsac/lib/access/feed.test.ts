import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Corsac's side of the access-feed rollout.
 *
 * Two properties are pinned here above everything else, because they are the
 * ones a mistake would make expensive:
 *
 *  1. **An unconfigured instance never reaches the network and never denies.**
 *     Most Corsac deployments have no console wired at all, and the page guard
 *     runs this on every dashboard render.
 *  2. **Shadow can never deny.** `enforcementMode()` reports what the product
 *     ACTS on, which is `shadow` at most — even when an operator has written
 *     `ACCESS_ENFORCEMENT=enforce`, because nothing here obeys a denial yet.
 */

const CURSOR_1 = "1".padStart(20, "0");
const CURSOR_2 = "2".padStart(20, "0");
const grantedPage = (userId: string) => ({
  entries: [
    {
      kind: "granted",
      id: "grant_1",
      cursor: CURSOR_1,
      orgId: "org_codefox",
      identityId: "idn_1",
      app: "corsac",
      externalUserId: userId,
      grantedAt: "2026-08-19T09:00:00.000Z",
      role: "member",
      expiresAt: null,
    },
  ],
  nextCursor: CURSOR_1,
  servedAt: "2026-08-19T09:00:05.000Z",
});
const revokedPage = (userId: string) => ({
  entries: [
    {
      kind: "revoked",
      id: "rev_1",
      cursor: CURSOR_2,
      orgId: "org_codefox",
      identityId: "idn_1",
      app: "corsac",
      externalUserId: userId,
      revokedAt: "2026-08-19T10:00:00.000Z",
      reason: "grant_revoked",
    },
  ],
  nextCursor: CURSOR_2,
  servedAt: "2026-08-19T10:00:05.000Z",
});

function configure() {
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  process.env.CODEFOX_AUTH_FEED_SECRET = "s".repeat(32);
}

interface FeedCall {
  url: string;
  headers: Headers;
}

/** The console's feed, stubbed. `answer` is asked per call, 1-based. */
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
  // The fold now lives in the shared runtime's keyed cache
  // (`@codefox/shared/contracts/feed-runtime.ts`), not in a Corsac-local global.
  delete (globalThis as Record<string, unknown>).__codefoxAccess;
  process.env.DATABASE_URL = "postgres://x/y";
  process.env.APP_SECRET = "a".repeat(32);
  process.env.BASE_URL = "http://localhost:3000";
  process.env.ORG_NAME = "Codefox";
  process.env.EMAIL_BACKEND = "none";
  delete process.env.ACCESS_ENFORCEMENT;
  delete process.env.CODEFOX_AUTH_ORIGIN;
  delete process.env.CODEFOX_AUTH_FEED_SECRET;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("access feed", () => {
  it("is off, permissive and offline with no console configured, even under enforce", async () => {
    process.env.ACCESS_ENFORCEMENT = "enforce";
    const calls = stubFeed(() => ({ body: grantedPage("usr_1") }));
    const { accessFeedConfigured, decideAccess, enforcementMode } = await import("./feed");

    expect(accessFeedConfigured()).toBe(false);
    expect(await decideAccess("usr_1")).toEqual({ allow: true, wouldDeny: false, reason: null });
    expect(calls).toHaveLength(0);
    expect(enforcementMode()).toBe("off");
  });

  it("folds a granted entry and allows that user", async () => {
    configure();
    stubFeed(() => ({ body: grantedPage("usr_1") }));
    const { accessCursor, decideAccess } = await import("./feed");

    expect(await decideAccess("usr_1")).toEqual({ allow: true, wouldDeny: false, reason: null });
    expect(accessCursor()).toBe(CURSOR_1);
  });

  it("reports a revoked user and still lets them in — shadow evaluates, it never denies", async () => {
    configure();
    stubFeed(() => ({ body: revokedPage("usr_1") }));
    const { decideAccess } = await import("./feed");

    expect(await decideAccess("usr_1")).toEqual({
      allow: true,
      wouldDeny: true,
      reason: "grant_revoked",
    });
  });

  it("treats a user with no entry as no_grant — absent is not granted", async () => {
    configure();
    stubFeed(() => ({ body: grantedPage("usr_1") }));
    const { decideAccess } = await import("./feed");

    expect(await decideAccess("usr_2")).toEqual({
      allow: true,
      wouldDeny: true,
      reason: "no_grant",
    });
  });

  it("asks for this app's grants and revocations, signed", async () => {
    configure();
    const calls = stubFeed(() => ({ body: grantedPage("usr_1") }));
    const { decideAccess } = await import("./feed");
    await decideAccess("usr_1");

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("https://admin.example.com/api/feed/access-changes");
    expect(calls[0].url).toContain("app=corsac");
    // Percent-encoded, and asserted that way on purpose: a literal comma here
    // is what made every poll 401 in production, because the server derives the
    // signed path from a `url.search` that normalizes `,` to `%2C`.
    expect(calls[0].url).toContain("kinds=granted%2Crevoked");
    expect(calls[0].headers.get("x-codefox-timestamp")).toMatch(/^\d+$/);
    expect(calls[0].headers.get("x-codefox-signature")).toMatch(/^sha256=[0-9a-f]{64}$/);
  });

  it("keeps the last good fold on a failed poll, and does not mark it fresh", async () => {
    configure();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-19T11:00:00.000Z"));
    const calls = stubFeed((call) => (call === 1 ? { body: grantedPage("usr_1") } : { status: 500 }));
    const { accessCursor, decideAccess } = await import("./feed");
    const { ACCESS_REFRESH_INTERVAL_MS } = await import("@codefox/shared/contracts/feed-runtime.ts");

    expect(await decideAccess("usr_1")).toEqual({ allow: true, wouldDeny: false, reason: null });
    expect(calls).toHaveLength(1);

    // Stale again, and the poll fails: the fold from the good poll survives it.
    vi.setSystemTime(new Date(Date.now() + ACCESS_REFRESH_INTERVAL_MS + 1_000));
    expect(await decideAccess("usr_1")).toEqual({ allow: true, wouldDeny: false, reason: null });
    expect(accessCursor()).toBe(CURSOR_1);
    expect(calls).toHaveLength(2);

    // Still within the interval, but the failed poll never advanced the clock —
    // so this one retries instead of sitting on a stale fold for a full minute.
    await decideAccess("usr_1");
    expect(calls).toHaveLength(3);
  });

  it("enforce mode denies a revoked user (ACCESS_ENFORCEMENT=enforce)", async () => {
    configure();
    process.env.ACCESS_ENFORCEMENT = "enforce";
    stubFeed(() => ({ body: revokedPage("usr_1") }));
    const { decideAccess, enforcementMode } = await import("./feed");

    expect(enforcementMode()).toBe("enforce");
    expect(await decideAccess("usr_1")).toEqual({
      allow: false,
      wouldDeny: true,
      reason: "grant_revoked",
    });
  });
});
