import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Production: Bastian held a live `cape/member` grant in Codefox Admin, keyed `unlinked:idn_…` because he
 * had no Cape user yet. His first "Continue with Codefox" made `usr_QemacuOR9bpGmp9V`, the link report made Admin
 * re-emit the grant against that id (feed event 72, 07:48:23.6) — and Cape, under `enforce`, refused him on every
 * request (`[access] denying usr_…: no_grant`) until its next feed poll folded event 72 at 07:48:52.
 *
 * What is real here: the callback route, `completeCodefoxSignIn`, Cape's access runtime and the database. What is
 * stood in for is Codefox Admin — its redeem, its link endpoint and its feed — by a small fake with Admin's rule:
 * linking an identity that holds a live grant re-emits the grant against the product's user id, before it answers.
 */

const ORIGIN = "https://admin.codefox.test";
vi.hoisted(() => {
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.codefox.test";
  process.env.CODEFOX_AUTH_FEED_SECRET = "cape-first-sign-in-feed-secret-0123456789";
  process.env.ACCESS_ENFORCEMENT = "enforce";
});
afterAll(() => {
  delete process.env.CODEFOX_AUTH_ORIGIN;
  delete process.env.CODEFOX_AUTH_FEED_SECRET;
  delete process.env.ACCESS_ENFORCEMENT;
});

const STATE = { state: "st-first-sign-in", verifier: "v-first-sign-in" };
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "cape_codefox_oauth" ? { value: JSON.stringify(STATE) } : undefined),
    set: () => {},
  }),
}));

type Entry = Record<string, unknown> & { cursor: string; identityId: string; externalUserId: string };
const cursor = (n: number) => String(n).padStart(20, "0");

/** Codefox Admin, as far as Cape can see it. */
const admin = vi.hoisted(() => ({
  feed: [] as Entry[],
  live: new Set<string>(),
  links: new Map<string, string>(),
  feedDown: false,
  feedReads: 0,
  next: 70,
}));

function grant(identityId: string) {
  admin.live.add(identityId);
  admin.feed.push(granted(identityId, admin.links.get(identityId) ?? `unlinked:${identityId}`));
}

function revoke(identityId: string) {
  admin.live.delete(identityId);
  admin.feed.push({
    kind: "revoked", id: `rev_${admin.next}`, cursor: cursor(admin.next++), orgId: "org_codefox", identityId, app: "cape",
    externalUserId: admin.links.get(identityId)!, revokedAt: new Date(Date.now() - 1000).toISOString(), reason: "grant_revoked",
  });
}

function granted(identityId: string, externalUserId: string): Entry {
  return {
    kind: "granted", id: `grt_${admin.next}`, cursor: cursor(admin.next++), orgId: "org_codefox", identityId, app: "cape",
    externalUserId, grantedAt: "2026-10-19T15:20:00.000Z", role: "member", expiresAt: null,
  };
}

let identity = "idn_bastian";
vi.mock("@/lib/auth/codefox", async (original) => ({
  ...(await original<typeof import("@/lib/auth/codefox")>()),
  codefoxAuthClient: () => ({
    redeem: async () => ({
      ok: true,
      expiresIn: 60,
      claims: { sub: identity, email: `${identity.slice(4)}@codefox.ai`, name: null, jti: `jti-${Math.random()}` },
    }),
    verify: async () => ({ ok: false, code: "malformed" }),
    // Admin's `linkAppIdentity`: the link and the re-emitted grant commit together, before the answer.
    reportLink: async ({ identityId, externalUserId }: { identityId: string; externalUserId: string }) => {
      if (!admin.links.has(identityId)) {
        admin.links.set(identityId, externalUserId);
        if (admin.live.has(identityId)) admin.feed.push(granted(identityId, externalUserId));
      }
      return { ok: true };
    },
  }),
}));

const { emptyAccessChangeState } = await import("@codefox/shared/contracts/revocations.ts");
const { ACCESS_REFRESH_INTERVAL_MS } = await import("@codefox/shared/contracts/feed-runtime.ts");
const { decideAccess } = await import("@/lib/access/feed");
const { db, sql } = await import("@/lib/db/client");
const { resetDb } = await import("@/lib/test/db");
const { bootstrapAdmin } = await import("@/lib/auth/bootstrap");
const callback = await import("./route");

async function signIn(who: string) {
  identity = who;
  const res = await callback.GET(new Request(`https://calls.test.invalid/api/auth/codefox/callback?code=c&state=${STATE.state}`));
  const [user] = await sql<{ id: string }[]>`SELECT id FROM users WHERE email = ${`${who.slice(4)}@codefox.ai`}`;
  return { res, userId: user?.id };
}

beforeEach(async () => {
  await resetDb();
  await bootstrapAdmin(db, { email: "founder@codefox.ai", name: "Founder", password: "correct-horse-battery" });
  Object.assign(admin, { feed: [], live: new Set(), links: new Map(), feedDown: false, feedReads: 0, next: 70 });
  // The runtime's per-process fold (`globalKey: "cape"`): every test starts before Cape's first poll.
  const bag = (globalThis as { __codefoxAccess?: Record<string, { state: unknown; polledAt: number }> }).__codefoxAccess;
  if (bag?.cape) Object.assign(bag.cape, { state: emptyAccessChangeState(), polledAt: 0 });

  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.origin !== ORIGIN || url.pathname !== "/api/feed/access-changes") throw new Error(`unexpected fetch ${url}`);
    admin.feedReads++;
    if (admin.feedDown) return new Response("upstream failure", { status: 503 });
    const since = url.searchParams.get("since")!;
    const entries = admin.feed.filter(e => e.cursor > since);
    const page = { entries, nextCursor: entries.at(-1)?.cursor ?? since, servedAt: new Date().toISOString() };
    return new Response(JSON.stringify(page), { headers: { "content-type": "application/json" } });
  });

  // Bastian's grant is minted before he has a Cape account (event 70, `unlinked:idn_bastian`), and Cape has already
  // folded it: the console is wired, its facts are in, and enforcement is live.
  grant("idn_bastian");
  await decideAccess("usr_warm_up");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a granted person's first Codefox sign-in", () => {
  it("is admitted on the first request after the callback, not after Cape's next poll", async () => {
    const { res, userId } = await signIn("idn_bastian");
    expect(new URL(res.headers.get("location")!).pathname).toBe("/console");
    expect(admin.feed.at(-1)).toMatchObject({ kind: "granted", externalUserId: userId });

    expect(await decideAccess(userId!)).toEqual({ allow: true, wouldDeny: false, reason: null });
  });

  it("still refuses a person Admin holds no grant for", async () => {
    // Admin would not have issued the assertion; this is the fold's word alone.
    const { userId } = await signIn("idn_stranger");
    expect(await decideAccess(userId!)).toEqual({ allow: false, wouldDeny: true, reason: "no_grant" });
  });

  it("still refuses a revoked grant, within the same poll interval as before", async () => {
    const { userId } = await signIn("idn_bastian");
    expect((await decideAccess(userId!)).allow).toBe(true);

    revoke("idn_bastian");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + ACCESS_REFRESH_INTERVAL_MS + 1);
    expect(await decideAccess(userId!)).toEqual({ allow: false, wouldDeny: true, reason: "grant_revoked" });
  });

  it("with the feed down, completes the sign-in and decides exactly as before", async () => {
    admin.feedDown = true;
    const reads = admin.feedReads;
    const { res, userId } = await signIn("idn_bastian");

    // No new failure mode: the person is signed in and sent on, not shown an error...
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/console");
    // ...and the decision is the one the last good fold gives — the grant re-emitted at link time is unread.
    expect(await decideAccess(userId!)).toEqual({ allow: false, wouldDeny: true, reason: "no_grant" });
    expect(admin.feedReads).toBeGreaterThan(reads);

    // When Admin answers again, the next due poll admits them — the bound this whole case had before.
    admin.feedDown = false;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + ACCESS_REFRESH_INTERVAL_MS + 1);
    expect((await decideAccess(userId!)).allow).toBe(true);
  });
});
