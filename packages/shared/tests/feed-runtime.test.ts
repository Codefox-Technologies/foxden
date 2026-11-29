import { describe, expect, it, vi } from "vitest";
import { createAccessRuntime } from "../src/contracts/feed-runtime.ts";
import { SIGNATURE_HEADER, verifySignature, signedBodyPayload } from "../src/contracts/hmac.ts";
import { feedSigningPayload, TIMESTAMP_HEADER } from "../src/contracts/feed-client.ts";

const SECRET = "runtime-secret-at-least-32-characters-long";
const ORIGIN = "https://auth.codefox.ai";

const cursor = (n: number): string => String(n).padStart(20, "0");

function granted(over: Record<string, unknown> = {}) {
  return {
    kind: "granted",
    orgId: "org_codefox_ai",
    id: "grt_1",
    identityId: "idn_alice",
    app: "corsac",
    externalUserId: "usr_alice",
    grantedAt: "2026-07-01T00:00:00.000Z",
    role: "member",
    expiresAt: null,
    cursor: cursor(1),
    ...over,
  };
}

function revoked(over: Record<string, unknown> = {}) {
  return {
    kind: "revoked",
    orgId: "org_codefox_ai",
    id: "rev_1",
    identityId: "idn_alice",
    app: "corsac",
    externalUserId: "usr_alice",
    revokedAt: "2026-08-01T00:00:00.000Z",
    reason: "grant_revoked",
    cursor: cursor(2),
    ...over,
  };
}

function page(entries: unknown[], next: number) {
  return {
    entries,
    nextCursor: cursor(next),
    servedAt: "2026-08-24T00:00:00.000Z",
  };
}

/** A fetch that serves one page then nothing, recording every request. */
function feedFetch(pages: unknown[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  let i = 0;
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const body = i < pages.length ? pages[i++] : page([], 999);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

function runtime(over: Record<string, unknown> = {}) {
  const { impl, calls } = feedFetch([page([granted()], 1)]);
  return {
    calls,
    rt: createAccessRuntime({
      app: "corsac",
      config: () => ({ origin: ORIGIN, secret: SECRET }),
      mode: () => "enforce",
      fetchImpl: impl,
      logger: { info: () => {}, warn: () => {} },
      ...over,
    }),
  };
}

describe("createAccessRuntime", () => {
  it("allows without touching the network when the console is not configured", async () => {
    const impl = vi.fn();
    const rt = createAccessRuntime({
      app: "corsac",
      config: () => null,
      mode: () => "enforce",
      fetchImpl: impl as unknown as typeof fetch,
    });

    expect(rt.configured()).toBe(false);
    expect(rt.enforcementMode()).toBe("off");
    await expect(rt.decideAccess("usr_alice")).resolves.toEqual({
      allow: true,
      wouldDeny: false,
      reason: null,
    });
    expect(impl).not.toHaveBeenCalled();
  });

  it("short-circuits `off` before the network", async () => {
    const { rt, calls } = runtime({ mode: () => "off" });
    await rt.decideAccess("usr_alice");
    await rt.refreshNow();
    expect(calls).toHaveLength(0);
  });

  it("signs the feed read the server's way", async () => {
    const { rt, calls } = runtime();
    await rt.decideAccess("usr_alice");

    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    const path = new URL(url).pathname + new URL(url).search;
    const headers = init.headers as Record<string, string>;
    expect(
      verifySignature(
        feedSigningPayload(headers[TIMESTAMP_HEADER]!, path),
        SECRET,
        headers[SIGNATURE_HEADER]!,
      ),
    ).toBe(true);
  });

  it("grants on a granted entry and denies on a later revocation", async () => {
    const { impl } = feedFetch([page([granted(), revoked()], 2)]);
    const rt = createAccessRuntime({
      app: "corsac",
      config: () => ({ origin: ORIGIN, secret: SECRET }),
      mode: () => "enforce",
      fetchImpl: impl,
      logger: { info: () => {}, warn: () => {} },
    });

    const decision = await rt.decideAccess("usr_alice");
    expect(decision.allow).toBe(false);
    expect(decision.reason).toBe("grant_revoked");
    expect(rt.cursor()).toBe(cursor(2));
  });

  it("denies nobody in shadow mode but still reports wouldDeny", async () => {
    const { impl } = feedFetch([page([revoked()], 2)]);
    const rt = createAccessRuntime({
      app: "corsac",
      config: () => ({ origin: ORIGIN, secret: SECRET }),
      mode: () => "shadow",
      fetchImpl: impl,
      logger: { info: () => {}, warn: () => {} },
    });

    expect(await rt.decideAccess("usr_alice")).toEqual({
      allow: true,
      wouldDeny: true,
      reason: "grant_revoked",
    });
  });

  it("polls once per interval, and only a successful poll advances the clock", async () => {
    let t = 1_000_000;
    const { impl, calls } = feedFetch([page([granted()], 1)]);
    const rt = createAccessRuntime({
      app: "corsac",
      config: () => ({ origin: ORIGIN, secret: SECRET }),
      mode: () => "enforce",
      fetchImpl: impl,
      now: () => t,
      logger: { info: () => {}, warn: () => {} },
    });

    await rt.decideAccess("usr_alice");
    await rt.decideAccess("usr_alice");
    expect(calls).toHaveLength(1); // second call is inside the interval

    t += 60_001;
    await rt.decideAccess("usr_alice");
    expect(calls).toHaveLength(2);
  });

  it("keeps the last good state when a poll fails, and retries next call", async () => {
    let t = 2_000_000;
    let fail = false;
    const impl = vi.fn(async () => {
      if (fail) return new Response("nope", { status: 500 });
      return new Response(JSON.stringify(page([granted()], 1)), { status: 200 });
    }) as unknown as typeof fetch;

    const warn = vi.fn();
    const rt = createAccessRuntime({
      app: "corsac",
      config: () => ({ origin: ORIGIN, secret: SECRET }),
      mode: () => "enforce",
      fetchImpl: impl,
      now: () => t,
      logger: { info: () => {}, warn },
    });

    expect((await rt.decideAccess("usr_alice")).allow).toBe(true);
    expect(rt.cursor()).toBe(cursor(1));

    fail = true;
    t += 60_001;
    await rt.decideAccess("usr_alice");
    expect(warn).toHaveBeenCalled();
    expect(rt.cursor()).toBe(cursor(1)); // unchanged — a failed poll clears nothing

    // The clock did NOT advance on the failure, so the very next call retries
    // rather than waiting out a full interval with a revocation unread.
    const before = (impl as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    await rt.decideAccess("usr_alice");
    expect((impl as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(before + 1);
  });

  it("collapses concurrent refreshes into one in-flight poll", async () => {
    const { impl, calls } = feedFetch([page([granted()], 1)]);
    const rt = createAccessRuntime({
      app: "corsac",
      config: () => ({ origin: ORIGIN, secret: SECRET }),
      mode: () => "enforce",
      fetchImpl: impl,
      logger: { info: () => {}, warn: () => {} },
    });

    await Promise.all([
      rt.decideAccess("usr_alice"),
      rt.decideAccess("usr_alice"),
      rt.decideAccess("usr_alice"),
    ]);
    expect(calls).toHaveLength(1);
  });

  it("has no fact for an unknown user, which enforcement denies as no_grant", async () => {
    const { rt } = runtime();
    const decision = await rt.decideAccess("usr_nobody");
    expect(decision).toEqual({ allow: false, wouldDeny: true, reason: "no_grant" });
  });

  /**
   * The 2026-08-03 Fennec lockout, as a test.
   *
   * Enforcement plus a feed that never answers used to deny every user: the
   * fold stayed empty, an empty fold reads as "no grant", and `no_grant` is a
   * denial. Fennec's enforcement was reduced to log-only for a month because of
   * it. A failing console must cost a revocation some latency, never a whole
   * team its access.
   */
  it("allows, loudly, when enforcement is on but no poll has ever succeeded", async () => {
    const warnings: string[] = [];
    const impl = vi.fn(async () => new Response("nope", { status: 503 })) as unknown as typeof fetch;
    const rt = createAccessRuntime({
      app: "corsac",
      config: () => ({ origin: ORIGIN, secret: SECRET }),
      mode: () => "enforce",
      fetchImpl: impl,
      logger: { info: () => {}, warn: (m: string) => warnings.push(m) },
    });

    const decision = await rt.decideAccess("usr_alice");
    expect(decision).toEqual({ allow: true, wouldDeny: true, reason: "no_fact_yet" });
    expect(warnings.some((w) => w.includes("no feed facts"))).toBe(true);
  });

  /**
   * The other half of the same rule: once a poll HAS succeeded, an empty answer
   * is a real answer, and enforcement must obey it. Without this, the fix above
   * would be a permanent free pass rather than a cold-start allowance.
   */
  it("denies an unknown user once a poll has succeeded, even with no entries", async () => {
    const { impl } = feedFetch([page([], 7)]);
    const rt = createAccessRuntime({
      app: "corsac",
      config: () => ({ origin: ORIGIN, secret: SECRET }),
      mode: () => "enforce",
      fetchImpl: impl,
      logger: { info: () => {}, warn: () => {} },
    });

    expect(await rt.decideAccess("usr_alice")).toEqual({
      allow: false,
      wouldDeny: true,
      reason: "no_grant",
    });
  });

  it("scopes the projection to its own app", async () => {
    const { impl } = feedFetch([page([granted({ app: "fennec" })], 1)]);
    const rt = createAccessRuntime({
      app: "corsac",
      config: () => ({ origin: ORIGIN, secret: SECRET }),
      mode: () => "enforce",
      fetchImpl: impl,
      logger: { info: () => {}, warn: () => {} },
    });
    // A fennec grant is not a corsac grant, however it arrived.
    expect((await rt.decideAccess("usr_alice")).reason).toBe("no_grant");
  });

  it("signs an identity-link report over the exact bytes sent", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    const { rt } = runtime({ fetchImpl: impl });
    await rt.reportIdentityLink("google-subject-123", "usr_alice");

    // The link, then the feed read that folds what it re-emitted (`refreshNow`).
    expect(calls).toHaveLength(2);
    const { url, init } = calls[0]!;
    expect(url).toBe(`${ORIGIN}/api/apps/link`);
    const headers = init.headers as Record<string, string>;
    const body = init.body as string;
    expect(JSON.parse(body)).toMatchObject({ app: "corsac", provider: "google", externalUserId: "usr_alice" });
    expect(
      verifySignature(
        signedBodyPayload(headers[TIMESTAMP_HEADER]!, body),
        SECRET,
        headers[SIGNATURE_HEADER]!,
      ),
    ).toBe(true);
  });

  it("names the provider that authenticated the subject, so a Microsoft sign-in links by its oid", async () => {
    const bodies: string[] = [];
    const impl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (typeof init?.body === "string") bodies.push(init.body);
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    const { rt } = runtime({ fetchImpl: impl });
    await rt.reportIdentityLink("entra-oid-123", "usr_alice", "entra");
    expect(JSON.parse(bodies[0]!)).toMatchObject({ provider: "entra", subject: "entra-oid-123", externalUserId: "usr_alice" });
  });

  it("never lets a failing link report throw onto the sign-in path", async () => {
    const impl = vi.fn(async () => {
      throw new Error("console is down");
    }) as unknown as typeof fetch;
    const warn = vi.fn();
    const { rt } = runtime({ fetchImpl: impl, logger: { info: () => {}, warn } });

    await expect(rt.reportIdentityLink("sub", "usr_alice")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });

  it("does not report a link, or poll, when the console is not configured", async () => {
    const impl = vi.fn();
    const rt = createAccessRuntime({
      app: "corsac",
      config: () => null,
      mode: () => "enforce",
      fetchImpl: impl as unknown as typeof fetch,
    });
    await rt.reportIdentityLink("sub", "usr_alice");
    await rt.refreshNow();
    expect(impl).not.toHaveBeenCalled();
  });

  it("keeps two runtimes' folds apart under distinct global keys", async () => {
    const a = feedFetch([page([granted()], 1)]);
    const b = feedFetch([page([], 0)]);
    const rtA = createAccessRuntime({
      app: "corsac",
      config: () => ({ origin: ORIGIN, secret: SECRET }),
      mode: () => "enforce",
      fetchImpl: a.impl,
      globalKey: "test-a",
      logger: { info: () => {}, warn: () => {} },
    });
    const rtB = createAccessRuntime({
      app: "corsac",
      config: () => ({ origin: ORIGIN, secret: SECRET }),
      mode: () => "enforce",
      fetchImpl: b.impl,
      globalKey: "test-b",
      logger: { info: () => {}, warn: () => {} },
    });

    await rtA.decideAccess("usr_alice");
    await rtB.decideAccess("usr_alice");
    expect(rtA.cursor()).toBe(cursor(1));
    expect(rtB.cursor()).toBe(cursor(0));
  });
});

/**
 * Cape: a granted person's first sign-in made their account, the link report made Admin re-emit their
 * grant against it — and enforcement refused them `no_grant` until the next poll, ~30 s later. `refreshNow` is the
 * fold a caller asks for when it has just changed what the feed holds.
 */
describe("refreshNow — folding a change the caller just caused", () => {
  const bob = granted({ id: "grt_bob", identityId: "idn_bob", externalUserId: "usr_bob", cursor: cursor(2) });

  /** The console: the link endpoint re-emits bob's grant before answering, as Admin's `linkAppIdentity` does. */
  function adminConsole(linkStatus = 200) {
    const served: unknown[] = [granted()];
    const calls: string[] = [];
    const impl = vi.fn(async (url: string | URL | Request) => {
      const path = new URL(String(url)).pathname;
      calls.push(path);
      if (path === "/api/apps/link") {
        if (linkStatus === 200) served.push(bob);
        return new Response("{}", { status: linkStatus });
      }
      return new Response(JSON.stringify(page([...served], served.length)), { status: 200 });
    }) as unknown as typeof fetch;
    return { served, calls, impl };
  }

  it("folds an accepted link report at once: the next decision sees the re-emitted grant", async () => {
    const { calls, impl } = adminConsole();
    const { rt } = runtime({ fetchImpl: impl });
    await rt.decideAccess("usr_alice"); // Cape has polled; the next one is a full interval away

    await rt.reportIdentityLink("google-sub-bob", "usr_bob");
    expect(await rt.decideAccess("usr_bob")).toEqual({ allow: true, wouldDeny: false, reason: null });
    expect(calls).toEqual(["/api/feed/access-changes", "/api/apps/link", "/api/feed/access-changes"]);
  });

  it("does not poll after a link report the console refused or never answered", async () => {
    for (const status of [404, 500]) {
      const { calls, impl } = adminConsole(status);
      const { rt } = runtime({ fetchImpl: impl });
      await rt.reportIdentityLink("sub", "usr_bob");
      expect(calls, String(status)).toEqual(["/api/apps/link"]);
    }
  });

  it("is never satisfied by a poll already in flight, which may have been sent before the change", async () => {
    let t = 5_000_000;
    const served: unknown[] = [granted()];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let n = 0;
    const impl = vi.fn(async () => {
      const body = page([...served], served.length); // what the console holds as the request arrives
      if (++n === 2) await held;
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const { rt } = runtime({ fetchImpl: impl, now: () => t });

    await rt.decideAccess("usr_alice");
    t += 60_001;
    const stale = rt.refreshIfStale(); // sent now, answered later — without bob
    served.push(bob); // the link lands while it is in flight
    const fresh = rt.refreshNow();
    release();
    await Promise.all([stale, fresh]);

    expect(impl).toHaveBeenCalledTimes(3);
    expect((await rt.decideAccess("usr_bob")).allow).toBe(true);
  });

  it("never throws: a failed poll or store leaves the fold as it was, and only logs", async () => {
    const warn = vi.fn();
    let fail = false;
    const impl = vi.fn(async () =>
      fail ? new Response("nope", { status: 503 }) : new Response(JSON.stringify(page([granted()], 1))),
    ) as unknown as typeof fetch;
    const { rt } = runtime({ fetchImpl: impl, logger: { info: () => {}, warn } });
    await rt.decideAccess("usr_alice");

    fail = true;
    await expect(rt.refreshNow()).resolves.toBeUndefined();
    expect(rt.cursor()).toBe(cursor(1));
    expect(await rt.decideAccess("usr_alice")).toEqual({ allow: true, wouldDeny: false, reason: null });

    const broken = runtime({
      fetchImpl: feedFetch([page([granted()], 1)]).impl,
      logger: { info: () => {}, warn },
      store: { load: async () => null, save: async () => { throw new Error("disk full"); } },
    });
    await expect(broken.rt.refreshNow()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("disk full"));
  });
});

describe("grantedRoles — the console's word, for display only", () => {
  it("reports the role on a live grant", async () => {
    const { rt } = runtime({
      fetchImpl: feedFetch([page([granted({ role: "admin" })], 1)]).impl,
    });
    expect(await rt.grantedRoles()).toEqual(new Map([["usr_alice", "admin"]]));
  });

  it("attack: a revoked grant is absent, not remembered", async () => {
    // The whole hazard of exposing the role at all is that somebody reads a
    // withdrawn grant back as authority the person still holds. A revocation
    // carries no role by construction, and the fold keeps the highest cursor,
    // so `granted(admin) -> revoked` settles on revoked and produces nothing.
    const { rt } = runtime({
      fetchImpl: feedFetch([page([granted({ role: "admin" }), revoked()], 2)]).impl,
    });
    expect(await rt.grantedRoles()).toEqual(new Map());
  });

  it("attack: an expired grant is absent, exactly as decideAccess denies it", async () => {
    const { rt } = runtime({
      fetchImpl: feedFetch([
        page([granted({ role: "admin", expiresAt: "2026-08-01T00:00:00.000Z" })], 1),
      ]).impl,
      now: () => Date.parse("2026-08-24T00:00:00.000Z"),
    });
    expect(await rt.grantedRoles()).toEqual(new Map());
    expect((await rt.decideAccess("usr_alice")).allow).toBe(false);
  });

  it("liveGrants: the re-grant's own date, and nothing for a revoked grant", async () => {
    const regranted = runtime({
      fetchImpl: feedFetch([
        page([granted({ role: "admin" }), revoked(), granted({ id: "grt_2", grantedAt: "2026-09-01T00:00:00.000Z", cursor: cursor(3) })], 3),
      ]).impl,
    });
    expect((await regranted.rt.liveGrants()).get("usr_alice")?.grantedAt).toBe("2026-09-01T00:00:00.000Z");
    const gone = runtime({ fetchImpl: feedFetch([page([granted(), revoked()], 2)]).impl });
    expect(await gone.rt.liveGrants()).toEqual(new Map());
  });
});

/**
 * The `store` option was documented, accepted and inert: the poll wrote through
 * it and both projections read the per-process cache instead, so a product that
 * took the invitation would have filled a table nothing consulted.
 *
 * The test injects a store whose `load` deliberately DISAGREES with what the
 * feed served — it swallows saves and always answers with a different person —
 * so "read the store" and "read the cache" cannot both pass. Before the fix
 * every one of these asserted the feed's answer.
 */
describe("createAccessRuntime with an injected store", () => {
  /** A fold the network never served: bob, an admin. */
  const bobFold = {
    cursor: cursor(7),
    entries: [
      granted({
        id: "grt_bob",
        identityId: "idn_bob",
        externalUserId: "usr_bob",
        role: "admin",
        cursor: cursor(7),
      }),
    ],
  };

  /** Serves alice; the store, asked, insists on `stored`. */
  function withDivergentStore(stored: unknown) {
    const saves: unknown[] = [];
    const { impl } = feedFetch([page([granted()], 1)]);
    return {
      saves,
      rt: createAccessRuntime({
        app: "corsac",
        config: () => ({ origin: ORIGIN, secret: SECRET }),
        mode: () => "enforce",
        fetchImpl: impl,
        logger: { info: () => {}, warn: () => {} },
        store: {
          async load() {
            return stored as never;
          },
          async save(next: unknown) {
            saves.push(next);
          },
        },
      }),
    };
  }

  it("still writes the fold through the store", async () => {
    const { rt, saves } = withDivergentStore(bobFold);
    await rt.decideAccess("usr_bob");
    expect(saves).toHaveLength(1);
  });

  it("decides from the store, not from the process cache", async () => {
    const { rt } = withDivergentStore(bobFold);
    // The feed granted alice. The store has never heard of her.
    expect((await rt.decideAccess("usr_alice")).allow).toBe(false);
    expect((await rt.decideAccess("usr_bob")).allow).toBe(true);
  });

  it("answers no-fact rather than throwing when the store is cold", async () => {
    // A table-backed store has nothing on first boot and `load` is typed to say
    // so. Handing null to the projections would throw on the login path.
    //
    // It answers `no_fact_yet` and allows: the fold being decided from is
    // empty, whatever the poll did, and an empty fold is not a statement about
    // this person. Denying here is the cold-start half of the 2026-08-03
    // lockout — a store whose first write has not landed yet would log out
    // everyone who signed in during the window.
    const { rt } = withDivergentStore(null);
    const decision = await rt.decideAccess("usr_alice");
    expect(decision.allow).toBe(true);
    expect(decision.wouldDeny).toBe(true);
    expect(decision.reason).toBe("no_fact_yet");
  });
});
