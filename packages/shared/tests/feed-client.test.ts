import { describe, expect, it, vi } from "vitest";
import {
  createAccessFeedClient,
  feedSigningPayload,
  grantFromAccess,
  memoryFeedStore,
  projectAppAccess,
  TIMESTAMP_HEADER,
} from "../src/contracts/feed-client.ts";
import { SIGNATURE_HEADER, verifySignature } from "../src/contracts/hmac.ts";
import { emptyAccessChangeState, mergeAccessChanges } from "../src/contracts/revocations.ts";
import { evaluateAccess } from "../src/auth/grants.ts";

const SECRET = "feed-secret-for-fennec";

function cursor(n: number): string {
  return String(n).padStart(20, "0");
}

function granted(over: Partial<Record<string, unknown>> = {}) {
  return {
    kind: "granted",
    orgId: "org_codefox",
    id: "grt_1",
    identityId: "idn_alice",
    app: "fennec",
    externalUserId: "usr_alice_fennec",
    grantedAt: "2026-07-01T00:00:00.000Z",
    role: "member",
    expiresAt: null,
    cursor: cursor(1),
    ...over,
  };
}

function revoked(over: Partial<Record<string, unknown>> = {}) {
  return {
    kind: "revoked",
    orgId: "org_codefox",
    id: "rev_1",
    identityId: "idn_alice",
    app: "fennec",
    externalUserId: "usr_alice_fennec",
    revokedAt: "2026-07-02T00:00:00.000Z",
    reason: "grant_revoked",
    cursor: cursor(2),
    ...over,
  };
}

function page(entries: unknown[], nextCursor: string) {
  return { entries, nextCursor, servedAt: "2026-07-29T09:00:00.000Z" };
}

/** A fetch stub that serves the given pages in order and records the requests. */
function feedServer(pages: unknown[]) {
  const calls: Array<{ url: string; headers: Headers }> = [];
  let i = 0;
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers) });
    const body = pages[Math.min(i, pages.length - 1)];
    i++;
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

describe("feed request signing", () => {
  it("signs the timestamp AND the full path with query, not an empty body", async () => {
    // Signing nothing produces one constant signature, valid forever on every
    // path — a captured header could then be replayed against a different
    // `since` to make the feed look empty, which reads as "no revocations".
    const { impl, calls } = feedServer([page([], cursor(0))]);
    const client = createAccessFeedClient({
      baseUrl: "https://auth.codefox.ai",
      secret: SECRET,
      app: "fennec",
      store: memoryFeedStore(),
      fetchImpl: impl,
    });
    await client.poll();

    const { url, headers } = calls[0]!;
    const pathWithQuery = new URL(url).pathname + new URL(url).search;
    const timestamp = headers.get(TIMESTAMP_HEADER)!;
    expect(timestamp).toMatch(/^\d+$/);
    expect(
      verifySignature(
        feedSigningPayload(timestamp, pathWithQuery),
        SECRET,
        headers.get(SIGNATURE_HEADER),
      ),
    ).toBe(true);

    // The same signature must NOT verify against a different cursor.
    const tampered = pathWithQuery.replace(/since=\d+/, `since=${cursor(999)}`);
    expect(
      verifySignature(feedSigningPayload(timestamp, tampered), SECRET, headers.get(SIGNATURE_HEADER)),
    ).toBe(false);
  });

  it("asks for both kinds explicitly and scopes the read to its own app", async () => {
    const { impl, calls } = feedServer([page([], cursor(0))]);
    await createAccessFeedClient({
      baseUrl: "https://auth.codefox.ai/",
      secret: SECRET,
      app: "recall",
      store: memoryFeedStore(),
      fetchImpl: impl,
    }).poll();

    const url = new URL(calls[0]!.url);
    expect(url.origin).toBe("https://auth.codefox.ai");
    expect(url.searchParams.get("app")).toBe("recall");
    // The endpoint defaults to `revoked` alone for the consumers that shipped
    // first, so a client that wants grants has to say so.
    expect(url.searchParams.get("kinds")).toBe("granted,revoked");
  });

  it("percent-encodes the comma on the wire, so the signed path survives normalization", async () => {
    // The regression this pins cost every consumer its feed. The client signed
    // `kinds=granted,revoked` with a literal comma; Next's request pipeline
    // hands the route `url.search` with the comma normalized to `%2C`, so the
    // server signed a different string and answered 401 bad_signature to every
    // poll from recall, fennec and corsac alike. Nothing alerted: a failed poll
    // just leaves the cursor where it was, so the console showed grants going
    // out and the products showed no error.
    //
    // Asserting on the RAW request string is the whole point. The sibling test
    // above rebuilds the path with `new URL(...)`, and Node's URL preserves a
    // literal comma — so it passed happily throughout the outage. Only the
    // bytes actually sent reveal the mismatch.
    const { impl, calls } = feedServer([page([], cursor(0))]);
    await createAccessFeedClient({
      baseUrl: "https://auth.codefox.ai",
      secret: SECRET,
      app: "corsac",
      store: memoryFeedStore(),
      fetchImpl: impl,
    }).poll();

    const raw = calls[0]!.url;
    expect(raw).toContain("kinds=granted%2Crevoked");
    expect(raw).not.toContain("kinds=granted,revoked");
  });

  it("signs exactly the bytes it sends, comma included", async () => {
    // The property that actually matters, stated without reference to any
    // particular framework: whatever the client puts on the wire is what it
    // signed. `%2C` is already normal form and nothing re-encodes a `%`, so
    // both ends agree no matter which layer normalizes the URL.
    const { impl, calls } = feedServer([page([], cursor(0))]);
    await createAccessFeedClient({
      baseUrl: "https://auth.codefox.ai",
      secret: SECRET,
      app: "corsac",
      store: memoryFeedStore(),
      fetchImpl: impl,
    }).poll();

    const { url, headers } = calls[0]!;
    const timestamp = headers.get(TIMESTAMP_HEADER)!;
    // Slice the path off the raw string rather than parsing it — parsing is
    // what hid the bug.
    const pathWithQuery = url.slice("https://auth.codefox.ai".length);
    expect(
      verifySignature(
        feedSigningPayload(timestamp, pathWithQuery),
        SECRET,
        headers.get(SIGNATURE_HEADER),
      ),
    ).toBe(true);
  });
});

describe("poll", () => {
  it("folds a page, persists it, and resumes from the saved cursor", async () => {
    const store = memoryFeedStore();
    const { impl, calls } = feedServer([
      page([granted()], cursor(1)),
      page([revoked()], cursor(2)),
    ]);
    const client = createAccessFeedClient({
      baseUrl: "https://auth.codefox.ai",
      secret: SECRET,
      app: "fennec",
      store,
      fetchImpl: impl,
    });

    const first = await client.poll();
    expect(first).toMatchObject({ ok: true, applied: 1, caughtUp: true });

    const second = await client.poll();
    expect(second.ok).toBe(true);
    // The second request starts where the first stopped, not from zero.
    expect(new URL(calls[1]!.url).searchParams.get("since")).toBe(cursor(1));
    expect((await client.current()).cursor).toBe(cursor(2));
  });

  it("a failed poll leaves the last good state untouched", async () => {
    // Clearing state on a network blip would make every consumer fail OPEN for
    // one interval — precisely the users the feed exists to lock out.
    const store = memoryFeedStore();
    const good = feedServer([page([revoked()], cursor(2))]);
    const client = createAccessFeedClient({
      baseUrl: "https://auth.codefox.ai",
      secret: SECRET,
      app: "fennec",
      store,
      fetchImpl: good.impl,
    });
    await client.poll();

    const broken = createAccessFeedClient({
      baseUrl: "https://auth.codefox.ai",
      secret: SECRET,
      app: "fennec",
      store,
      fetchImpl: (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch,
    });
    const result = await broken.poll();
    expect(result.ok).toBe(false);
    expect(result.state.cursor).toBe(cursor(2));
    expect(result.state.entries).toHaveLength(1);
  });

  it("refuses a page whole when any entry fails validation", async () => {
    // Folding the entries that happened to validate would advance the cursor
    // past the ones that did not, losing them permanently — and the lost one is
    // as likely to be a revocation as anything else.
    const { impl } = feedServer([page([granted(), { kind: "granted", id: "broken" }], cursor(9))]);
    const client = createAccessFeedClient({
      baseUrl: "https://auth.codefox.ai",
      secret: SECRET,
      app: "fennec",
      store: memoryFeedStore(),
      fetchImpl: impl,
    });
    const result = await client.poll();
    expect(result.ok).toBe(false);
    expect(result.state.entries).toHaveLength(0);
  });

  it("stops rather than spinning when the server stops advancing the cursor", async () => {
    const { impl, calls } = feedServer([page([granted()], cursor(1))]);
    const client = createAccessFeedClient({
      baseUrl: "https://auth.codefox.ai",
      secret: SECRET,
      app: "fennec",
      store: memoryFeedStore(),
      pageSize: 1, // a full page, so only the cursor check can end the loop
      fetchImpl: impl,
    });
    const result = await client.poll();
    expect(result.ok).toBe(true);
    expect(calls.length).toBeLessThanOrEqual(2);
  });

  it("reports caughtUp: false when the page budget cuts a cold start short", async () => {
    const pages = Array.from({ length: 5 }, (_, i) =>
      page([granted({ id: `grt_${i}`, cursor: cursor(i + 1) })], cursor(i + 1)),
    );
    const { impl } = feedServer(pages);
    const result = await createAccessFeedClient({
      baseUrl: "https://auth.codefox.ai",
      secret: SECRET,
      app: "fennec",
      store: memoryFeedStore(),
      pageSize: 1,
      maxPagesPerPoll: 2,
      fetchImpl: impl,
    }).poll();
    expect(result).toMatchObject({ ok: true, caughtUp: false });
  });
});

describe("projectAppAccess", () => {
  const fold = (entries: unknown[]) =>
    mergeAccessChanges(emptyAccessChangeState(), page(entries, cursor(99)) as never);

  it("keys on the app's OWN user id — no product row carries an idn_* id", () => {
    const map = projectAppAccess(fold([granted()]), "fennec");
    expect([...map.keys()]).toEqual(["usr_alice_fennec"]);
    expect(map.get("usr_alice_fennec")).toMatchObject({
      status: "granted",
      role: "member",
      identityId: "idn_alice",
    });
  });

  it("ignores entries belonging to another app", () => {
    const map = projectAppAccess(fold([granted({ app: "recall", externalUserId: "u_r" })]), "fennec");
    expect(map.size).toBe(0);
  });
});

describe("grantFromAccess feeds evaluateAccess", () => {
  const now = new Date("2026-07-29T00:00:00.000Z");

  it("a user the feed has never mentioned is no_grant, never granted", () => {
    const decision = evaluateAccess({
      grant: grantFromAccess(undefined, "fennec"),
      mode: "enforce",
      now,
      app: "fennec",
    });
    expect(decision).toEqual({ allow: false, wouldDeny: true, reason: "no_grant" });
  });

  it("a revoked entry denies with grant_revoked, not no_grant", () => {
    // The distinction is the whole reason revocation is a timestamp rather than
    // a DELETE: "never had access" and "had it until Tuesday" are different
    // answers to an operator's question.
    const access = projectAppAccess(
      mergeAccessChanges(emptyAccessChangeState(), page([revoked()], cursor(9)) as never),
      "fennec",
    ).get("usr_alice_fennec");
    const decision = evaluateAccess({
      grant: grantFromAccess(access, "fennec"),
      mode: "enforce",
      now,
      app: "fennec",
    });
    expect(decision).toMatchObject({ allow: false, reason: "grant_revoked" });
  });

  it("a live grant allows, and an expired one denies on the app's own clock", () => {
    const live = projectAppAccess(
      mergeAccessChanges(emptyAccessChangeState(), page([granted()], cursor(9)) as never),
      "fennec",
    ).get("usr_alice_fennec");
    expect(
      evaluateAccess({ grant: grantFromAccess(live, "fennec"), mode: "enforce", now, app: "fennec" }),
    ).toMatchObject({ allow: true });

    // Expiry is enforced locally rather than waiting for the feed to carry the
    // `grant_expired` revocation — otherwise access is open for a poll interval.
    const lapsed = projectAppAccess(
      mergeAccessChanges(
        emptyAccessChangeState(),
        page([granted({ expiresAt: "2026-07-05T00:00:00.000Z" })], cursor(9)) as never,
      ),
      "fennec",
    ).get("usr_alice_fennec");
    expect(
      evaluateAccess({
        grant: grantFromAccess(lapsed, "fennec"),
        mode: "enforce",
        now,
        app: "fennec",
      }),
    ).toMatchObject({ allow: false, reason: "grant_expired" });
  });

  it("shadow mode reports what enforce would do without acting on it", () => {
    const decision = evaluateAccess({
      grant: grantFromAccess(undefined, "fennec"),
      mode: "shadow",
      now,
      app: "fennec",
    });
    expect(decision).toEqual({ allow: true, wouldDeny: true, reason: "no_grant" });
  });
});

describe("the poll has a deadline", () => {
  it("aborts a hung feed instead of stalling the caller forever", async () => {
    // The failure this closes: `decideAccess` awaits `poll()` on three
    // products' request paths, and the single-flight guard makes every
    // concurrent request await the SAME promise. A fetch that never settles
    // therefore hangs the whole app, not one request.
    const fetchImpl = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })),
        );
      })) as unknown as typeof fetch;

    const client = createAccessFeedClient({
      baseUrl: "https://auth.codefox.ai",
      secret: SECRET,
      app: "fennec",
      store: memoryFeedStore(),
      timeoutMs: 10,
      fetchImpl,
    });

    const result = await client.poll();
    expect(result.ok).toBe(false);
    // A timed-out poll degrades exactly like a failed one: nothing is cleared.
    if (!result.ok) expect(result.state.entries).toEqual([]);
  });

  it("passes a real AbortSignal to every page request", async () => {
    let seen: AbortSignal | null | undefined;
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      seen = init?.signal;
      return new Response(
        JSON.stringify({
          entries: [],
          nextCursor: cursor(0),
          servedAt: "2026-08-24T00:00:00.000Z",
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    await createAccessFeedClient({
      baseUrl: "https://auth.codefox.ai",
      secret: SECRET,
      app: "fennec",
      store: memoryFeedStore(),
      fetchImpl,
    }).poll();

    expect(seen).toBeInstanceOf(AbortSignal);
  });
});
