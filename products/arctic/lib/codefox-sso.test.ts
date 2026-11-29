import { describe, expect, it, vi } from "vitest";
import { decode } from "next-auth/jwt";
import type { AssertionClaims, AssertionClient } from "@codefox/shared/assertions";
import type { AppUser } from "./tenancy";

vi.mock("server-only", () => ({}));
// `admitIdentity` reaches the database through lib/tenancy; the production
// wiring is exercised by `codefoxCallbackDeps`, the flow by injected deps.
vi.mock("@/lib/admission", () => ({ admitIdentity: vi.fn() }));
// The people fold writes through lib/members; the flow injects `foldRole`.
vi.mock("@/lib/people-fold", () => ({ foldSignInRoleFromAdmin: vi.fn() }));

import {
  codefoxAuthClient,
  codefoxAuthConfig,
  completeCodefoxCallback,
  mintSessionCookie,
  sessionCookieName,
  type CodefoxCallbackDeps,
} from "./codefox-sso";

const USER: AppUser = {
  id: "usr_1",
  email: "alice@codefox.ai",
  name: "Alice",
  image: null,
  orgId: "org_codefox_ai",
  role: "member",
};

const CLAIMS: AssertionClaims = {
  iss: "https://auth.codefox.ai",
  aud: "recall",
  sub: "idn_alice",
  exp: 0,
  iat: 0,
  jti: "jti_1",
  email: "alice@codefox.ai",
  name: "Alice",
  orgId: "org_1",
  app_user_id: null,
  app_role: "member",
  grants: [],
};

// The shared verifier burns each `jti` in a process-wide set, so every redeem
// hands back a fresh one unless a test is replaying on purpose.
let jtiSeq = 0;
const freshClaims = (): AssertionClaims => ({ ...CLAIMS, jti: `jti_${++jtiSeq}` });

function fakeClient(overrides: Partial<AssertionClient> = {}): AssertionClient {
  return {
    redeem: vi.fn(async () => ({ ok: true as const, claims: freshClaims(), expiresIn: 120 })),
    reportLink: vi.fn(async () => ({ ok: true as const })),
    verify: vi.fn(),
    ...overrides,
  } as unknown as AssertionClient;
}

function deps(overrides: Partial<CodefoxCallbackDeps> = {}): CodefoxCallbackDeps {
  return {
    client: fakeClient(),
    admit: vi.fn(async (_identity, reportLink) => {
      await reportLink(USER.id);
      return { ok: true as const, user: USER };
    }),
    mint: vi.fn(async () => ({
      name: "authjs.session-token",
      value: "jwe",
      options: { httpOnly: true as const, sameSite: "lax" as const, secure: false, path: "/" as const, maxAge: 1 },
    })),
    refreshAccess: vi.fn(async () => {}),
    foldRole: vi.fn(async () => null),
    ...overrides,
  };
}

const STORED = { state: "s1", verifier: "v1" };
const params = (entries: Record<string, string>) => new URLSearchParams(entries);

describe("codefoxAuthConfig", () => {
  it("is null without an issuer, and null without a public origin to derive the redirect from", () => {
    expect(codefoxAuthConfig({})).toBeNull();
    expect(codefoxAuthConfig({ CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai" })).toBeNull();
  });

  it("derives the redirect URI from APP_URL, never a request, and strips a trailing slash", () => {
    expect(
      codefoxAuthConfig({ CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai/", APP_URL: "https://meet.codefox.ai/" }),
    ).toEqual({
      issuer: "https://auth.codefox.ai",
      clientId: "recall",
      // Byte for byte what admin registered for the `recall` client.
      redirectUri: "https://meet.codefox.ai/api/auth/codefox/callback",
    });
  });
});

describe("codefoxAuthClient", () => {
  it("binds the shared assertion client to the recall app, and is null when the leg is off", () => {
    expect(codefoxAuthClient({})).toBeNull();
    const client = codefoxAuthClient({ CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai", APP_URL: "https://meet.codefox.ai" });
    expect(client).not.toBeNull();
    expect(typeof client!.redeem).toBe("function");
    expect(typeof client!.reportLink).toBe("function");
  });
});

describe("completeCodefoxCallback — the order of checks", () => {
  it("fails closed when the leg is not configured", async () => {
    const result = await completeCodefoxCallback(
      { params: params({ code: "c", state: "s1" }), stored: STORED, returnTo: undefined },
      deps({ client: null }),
    );
    expect(result).toEqual({ ok: false, error: "Configuration" });
  });

  it("maps admin's no_grant to AccessDenied and any other refusal to CodefoxAuth, before touching the code", async () => {
    const d = deps();
    expect(
      await completeCodefoxCallback({ params: params({ error: "no_grant" }), stored: STORED, returnTo: undefined }, d),
    ).toEqual({ ok: false, error: "AccessDenied" });
    expect(
      await completeCodefoxCallback({ params: params({ error: "server_error" }), stored: STORED, returnTo: undefined }, d),
    ).toEqual({ ok: false, error: "CodefoxAuth" });
    expect(d.client!.redeem).not.toHaveBeenCalled();
  });

  it("refuses a state mismatch or a missing cookie without redeeming (login-CSRF)", async () => {
    const d = deps();
    expect(
      await completeCodefoxCallback({ params: params({ code: "c", state: "other" }), stored: STORED, returnTo: undefined }, d),
    ).toEqual({ ok: false, error: "CodefoxAuth" });
    expect(
      await completeCodefoxCallback({ params: params({ code: "c", state: "s1" }), stored: null, returnTo: undefined }, d),
    ).toEqual({ ok: false, error: "CodefoxAuth" });
    expect(d.client!.redeem).not.toHaveBeenCalled();
  });

  it("redeems with the verifier from the cookie, not anything from the URL", async () => {
    const d = deps();
    await completeCodefoxCallback({ params: params({ code: "c", state: "s1" }), stored: STORED, returnTo: undefined }, d);
    expect(d.client!.redeem).toHaveBeenCalledWith("c", "v1");
  });

  it("surfaces a redeem refusal and never admits", async () => {
    const d = deps({ client: fakeClient({ redeem: vi.fn(async () => ({ ok: false as const, code: "code_replayed" as const })) }) });
    expect(
      await completeCodefoxCallback({ params: params({ code: "c", state: "s1" }), stored: STORED, returnTo: undefined }, d),
    ).toEqual({ ok: false, error: "CodefoxAuth" });
    expect(d.admit).not.toHaveBeenCalled();
  });

  it("burns the assertion's jti: a re-presented assertion is refused", async () => {
    const replayed = freshClaims();
    const d = deps({ client: fakeClient({ redeem: vi.fn(async () => ({ ok: true as const, claims: replayed, expiresIn: 120 })) }) });
    const input = { params: params({ code: "c", state: "s1" }), stored: STORED, returnTo: undefined };
    expect(await completeCodefoxCallback(input, d)).toMatchObject({ ok: true });
    expect(await completeCodefoxCallback(input, d)).toEqual({ ok: false, error: "CodefoxAuth" });
    expect(d.admit).toHaveBeenCalledTimes(1);
  });

  it("reports the link with the console's identity id, then applies admission's refusal as AccessDenied", async () => {
    const d = deps({
      admit: vi.fn(async (_identity, reportLink) => {
        await reportLink(USER.id);
        return { ok: false as const, reason: "deactivated" as const };
      }),
    });
    expect(
      await completeCodefoxCallback({ params: params({ code: "c", state: "s1" }), stored: STORED, returnTo: undefined }, d),
    ).toEqual({ ok: false, error: "AccessDenied" });
    expect(d.client!.reportLink).toHaveBeenCalledWith({ identityId: "idn_alice", externalUserId: "usr_1" });
    expect(d.mint).not.toHaveBeenCalled();
  });

  it("folds the feed after an accepted link and before admission decides — a first sign-in sees its own grant", async () => {
    const order: string[] = [];
    const d = deps({
      refreshAccess: vi.fn(async () => void order.push("refresh")),
      admit: vi.fn(async (_identity, reportLink) => {
        await reportLink(USER.id);
        order.push("decide");
        return { ok: true as const, user: USER };
      }),
    });
    await completeCodefoxCallback({ params: params({ code: "c", state: "s1" }), stored: STORED, returnTo: undefined }, d);
    expect(order).toEqual(["refresh", "decide"]);

    // A link admin did not accept changed nothing in the feed, so there is nothing to fold.
    const refused = deps({ client: fakeClient({ reportLink: vi.fn(async () => ({ ok: false as const, code: "http_error" as const })) }) });
    await completeCodefoxCallback({ params: params({ code: "c", state: "s1" }), stored: STORED, returnTo: undefined }, refused);
    expect(refused.refreshAccess).not.toHaveBeenCalled();
  });

  it("refuses a person invite-only admission does not know as AccessDenied, with no link and no session", async () => {
    const d = deps({ admit: vi.fn(async () => ({ ok: false as const, reason: "not_member" as const })) });
    expect(
      await completeCodefoxCallback({ params: params({ code: "c", state: "s1" }), stored: STORED, returnTo: undefined }, d),
    ).toEqual({ ok: false, error: "AccessDenied" });
    expect(d.client!.reportLink).not.toHaveBeenCalled();
    expect(d.mint).not.toHaveBeenCalled();
  });

  it("mints the session for the admitted user and returns only a same-origin path", async () => {
    const d = deps();
    const result = await completeCodefoxCallback(
      { params: params({ code: "c", state: "s1" }), stored: STORED, returnTo: "/oauth/authorize?client_id=x" },
      d,
    );
    expect(result).toMatchObject({ ok: true, redirectTo: "/oauth/authorize?client_id=x" });
    expect(d.admit).toHaveBeenCalledWith({ email: "alice@codefox.ai", name: "Alice", orgId: "org_1" }, expect.any(Function));
    expect(d.mint).toHaveBeenCalledWith(USER, null);
  });

  // Suite sign-out (amendment S3): the assertion's `sid` rides into the session, so Admin's back channel can end it.
  it("mints the session with the assertion's suite session id", async () => {
    const d = deps({
      client: fakeClient({ redeem: vi.fn(async () => ({ ok: true as const, claims: { ...freshClaims(), sid: "sid_1" }, expiresIn: 120 })) }),
    });
    expect(await completeCodefoxCallback({ params: params({ code: "c", state: "s1" }), stored: STORED, returnTo: undefined }, d)).toMatchObject({ ok: true });
    expect(d.mint).toHaveBeenCalledWith(USER, "sid_1");
  });

  it("lands on / when the parked return path is not a safe same-origin path", async () => {
    for (const returnTo of ["//evil.example", "https://evil.example", "/\\evil.example"]) {
      const result = await completeCodefoxCallback(
        { params: params({ code: "c", state: "s1" }), stored: STORED, returnTo },
        deps(),
      );
      expect(result).toMatchObject({ ok: true, redirectTo: "/" });
    }
  });
});

describe("completeCodefoxCallback: Codefox Admin as the master for people", () => {
  const input = () => ({ params: params({ code: "c", state: "s1" }), stored: STORED, returnTo: undefined });

  it("applies the assertion's app_role to the admitted user and mints the session with the role it left", async () => {
    const d = deps({
      client: fakeClient({ redeem: vi.fn(async () => ({ ok: true as const, claims: { ...freshClaims(), app_role: "admin" }, expiresIn: 120 })) }),
      foldRole: vi.fn(async () => "admin" as const),
    });
    expect(await completeCodefoxCallback(input(), d)).toMatchObject({ ok: true });
    expect(d.foldRole).toHaveBeenCalledWith("usr_1", "admin");
    expect(d.mint).toHaveBeenCalledWith({ ...USER, role: "admin" }, null);
  });

  it("keeps the row's role when nothing was applied (Arctic manages people, or a refusal)", async () => {
    const d = deps();
    await completeCodefoxCallback(input(), d);
    expect(d.mint).toHaveBeenCalledWith(USER, null);
  });

  it("never folds for a refused sign-in", async () => {
    const d = deps({ admit: vi.fn(async () => ({ ok: false as const, reason: "not_member" as const })) });
    await completeCodefoxCallback(input(), d);
    expect(d.foldRole).not.toHaveBeenCalled();
  });
});

describe("the minted session", () => {
  const SECRET = "codefox-sso-test-secret-at-least-32-chars";

  it("names the cookie the way Auth.js will look for it", () => {
    expect(sessionCookieName({ APP_URL: "https://meet.codefox.ai" })).toBe("__Secure-authjs.session-token");
    expect(sessionCookieName({ APP_URL: "http://localhost:3000" })).toBe("authjs.session-token");
  });

  it("is a JWE Auth.js can decode with the same secret and salt, carrying what `jwt` re-resolves", async () => {
    const env = { APP_URL: "https://meet.codefox.ai", AUTH_SECRET: SECRET };
    const cookie = await mintSessionCookie(USER, env);
    expect(cookie.name).toBe("__Secure-authjs.session-token");
    expect(cookie.options).toMatchObject({ httpOnly: true, sameSite: "lax", secure: true, path: "/" });
    const decoded = await decode({ token: cookie.value, secret: SECRET, salt: cookie.name });
    expect(decoded).toMatchObject({
      sub: "usr_1",
      email: "alice@codefox.ai",
      userId: "usr_1",
      orgId: "org_codefox_ai",
      role: "member",
    });
    // When it signed in: what a suite sign-out or a password change compares against.
    expect(typeof decoded?.authedAt).toBe("number");
    expect(Math.abs(Date.now() - (decoded?.authedAt as number))).toBeLessThan(60_000);
  });

  it("carries the suite session id when the sign-in came with one, and none otherwise", async () => {
    const env = { APP_URL: "https://meet.codefox.ai", AUTH_SECRET: SECRET };
    const withSid = await mintSessionCookie(USER, env, "sid_1");
    expect(await decode({ token: withSid.value, secret: SECRET, salt: withSid.name })).toMatchObject({ codefoxSid: "sid_1" });
    const without = await mintSessionCookie(USER, env);
    expect((await decode({ token: without.value, secret: SECRET, salt: without.name }))?.codefoxSid).toBeUndefined();
  });

  it("refuses to mint without AUTH_SECRET rather than signing with nothing", async () => {
    await expect(mintSessionCookie(USER, { APP_URL: "https://meet.codefox.ai" })).rejects.toThrow(/AUTH_SECRET/);
  });
});
