import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Sign-in through Codefox Admin, Cape's half (Pampas' `codefox-return.test.ts`
 * is the original): the start route parks a same-origin `next` in a cookie and
 * the callback lands there on the operator origin, a deactivated Cape account is
 * refused rather than let in by SSO, and the redirect URI Admin is sent is the
 * operator origin's — the origin the state cookie was set on.
 */

const BASE = "https://calls.test";

const state = vi.hoisted(() => ({
  jar: new Map<string, { value: string; maxAge?: number }>(),
  env: { BASE_URL: "https://calls.test" } as Record<string, string | undefined>,
  user: { id: "usr_1", deactivatedAt: null as Date | null },
  sessions: 0,
  folds: [] as [string, string | null | undefined][],
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.jar.has(name) ? { name, value: state.jar.get(name)!.value } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      state.jar.set(name, { value, maxAge: options?.maxAge });
    },
    delete: (name: string) => state.jar.delete(name),
  }),
}));
vi.mock("@/lib/config/env", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/config/env")>();
  return {
    env: () => state.env,
    codefoxAuthConfig: () => real.codefoxAuthConfig(state.env as never),
  };
});
vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@codefox/shared/auth/codefox-callback.ts", () => ({
  // Verification is the shared kit's (tested there); what is this product's is
  // the provision callback, so the mock runs it.
  completeCodefoxSignIn: async ({ provision }: { provision: (c: unknown) => Promise<{ id: string } | null> }) => {
    const claims = { sub: "idn_1", email: "a@calls.test", name: "A", app_role: "member" };
    const user = await provision(claims);
    return user
      ? { ok: true, user, claims }
      : { ok: false, reason: "account_disabled", redirect: "/login?error=account_disabled" };
  },
}));
vi.mock("@/lib/auth/sso", () => ({ findOrCreateSsoUser: async () => state.user }));
// Past first boot (before it the callback refuses: `setup-required.int.test.ts`).
vi.mock("@/lib/auth/bootstrap", () => ({ needsSetup: async () => false }));
vi.mock("@/lib/auth/session", () => ({ sessionStore: {
  createSession: async () => {
    state.sessions++;
    return { token: "tok" };
  },
} }));
vi.mock("@/lib/auth/cookies", () => ({ setSessionCookie: async () => {} }));
// PEOPLE_MANAGED_BY=admin's fold is tested in `lib/admin/people-from-admin.test.ts`; here, only that the callback asks it.
vi.mock("@/lib/admin/people-from-admin", () => ({
  foldCodefoxSignIn: async (userId: string, appRole: string | null | undefined) => { state.folds.push([userId, appRole]); },
}));

import { GET as callback } from "@/app/api/auth/codefox/callback/route";
import { GET as start } from "@/app/api/auth/codefox/start/route";
import { auth } from "./kit";

const CODEFOX_RETURN_COOKIE = auth.cookieNames.codefoxReturn;

beforeEach(() => {
  state.jar.clear();
  state.env = { BASE_URL: BASE };
  state.user = { id: "usr_1", deactivatedAt: null };
  state.sessions = 0;
  state.folds = [];
});

describe("the codefox start route", () => {
  it("sends the browser to Admin's authorize endpoint as the cape client", async () => {
    state.env.CODEFOX_AUTH_ISSUER = "https://admin.test/";
    const res = await start(new Request(`${BASE}/api/auth/codefox/start`));
    const to = new URL(res.headers.get("location")!);
    expect(to.origin + to.pathname).toBe("https://admin.test/api/authorize");
    expect(to.searchParams.get("client_id")).toBe("cape");
    expect(to.searchParams.get("redirect_uri")).toBe(`${BASE}/api/auth/codefox/callback`);
  });

  it("names the console origin as the redirect URI when the console has its own", async () => {
    state.env.CODEFOX_AUTH_ISSUER = "https://admin.test";
    state.env.CAPE_CONSOLE_ORIGIN = "https://console.calls.test";
    const res = await start(new Request(`${BASE}/api/auth/codefox/start`));
    expect(new URL(res.headers.get("location")!).searchParams.get("redirect_uri")).toBe(
      "https://console.calls.test/api/auth/codefox/callback",
    );
  });

  it("refuses legibly when no issuer is configured", async () => {
    const res = await start(new Request(`${BASE}/api/auth/codefox/start`));
    expect(res.headers.get("location")).toBe(`${BASE}/login?error=not_configured`);
  });

  it("parks a valid next path in the return cookie", async () => {
    state.env.CODEFOX_AUTH_ISSUER = "https://admin.test";
    await start(new Request(`${BASE}/api/auth/codefox/start?next=${encodeURIComponent("/calls/cal_1")}`));
    expect(state.jar.get(CODEFOX_RETURN_COOKIE)?.value).toBe("/calls/cal_1");
  });

  it("clears the return cookie for a hostile or missing next", async () => {
    state.env.CODEFOX_AUTH_ISSUER = "https://admin.test";
    for (const next of ["//evil.example", "https://evil.example", "/\\evil.example", null]) {
      state.jar.set(CODEFOX_RETURN_COOKIE, { value: "/stale" });
      const query = next === null ? "" : `?next=${encodeURIComponent(next)}`;
      await start(new Request(`${BASE}/api/auth/codefox/start${query}`));
      expect(state.jar.get(CODEFOX_RETURN_COOKIE), String(next)).toEqual({ value: "", maxAge: 0 });
    }
  });
});

describe("the codefox callback", () => {
  const land = async (returnCookie?: string) => {
    if (returnCookie !== undefined) state.jar.set(CODEFOX_RETURN_COOKIE, { value: returnCookie });
    const res = await callback(new Request(`${BASE}/api/auth/codefox/callback?code=c&state=s`));
    return res.headers.get("location");
  };

  it("honours a valid requested path, and clears the cookie", async () => {
    expect(await land("/calls/cal_1")).toBe(`${BASE}/calls/cal_1`);
    expect(state.jar.get(CODEFOX_RETURN_COOKIE)?.maxAge).toBe(0);
  });

  it("falls back to the console with no requested path", async () => {
    expect(await land()).toBe(`${BASE}/console`);
  });

  it("never lands off-origin, whatever the cookie says", async () => {
    for (const hostile of ["//evil.example", "https://evil.example/x", "/\\evil.example", "/.//evil.example"]) {
      expect(await land(hostile), hostile).toBe(`${BASE}/console`);
    }
  });

  it("refuses a deactivated Cape account — SSO is not a way around the switch", async () => {
    state.user = { id: "usr_1", deactivatedAt: new Date() };
    expect(await land()).toBe(`${BASE}/login?error=account_disabled`);
    expect(state.sessions).toBe(0);
    expect(state.folds).toEqual([]);
  });

  it("hands the assertion's app_role to the people fold (a no-op unless PEOPLE_MANAGED_BY=admin) before the session", async () => {
    await land();
    expect(state.folds).toEqual([["usr_1", "member"]]);
    expect(state.sessions).toBe(1);
  });
});
