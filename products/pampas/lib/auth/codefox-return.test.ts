import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The deep link through sign-in: the page guard sends a signed-out visitor to
 * `/login?next=<requested path>`, the start route parks that path in a cookie,
 * and the callback lands there. Pinned: a valid path is honoured end to end,
 * and a hostile one never reaches `Location`.
 */

const BASE = "https://forms.test";

const state = vi.hoisted(() => ({
  jar: new Map<string, { value: string; maxAge?: number }>(),
  requestPath: null as string | null,
}));

class RedirectError extends Error {
  constructor(public readonly to: string) {
    super(`redirect:${to}`);
  }
}

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (state.jar.has(name) ? { name, value: state.jar.get(name)!.value } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      state.jar.set(name, { value, maxAge: options?.maxAge });
    },
    delete: (name: string) => state.jar.delete(name),
  }),
  headers: async () => ({
    get: (name: string) => (name === "x-codefox-request-path" ? state.requestPath : null),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new RedirectError(to);
  },
}));
vi.mock("@/lib/config/env", () => ({
  env: () => ({ BASE_URL: BASE }),
  peopleManagedBy: () => "pampas",
  codefoxAuthConfig: () => ({ issuer: "https://auth.test", clientId: "pampas", redirectUri: `${BASE}/api/auth/codefox/callback` }),
}));
vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@codefox/shared/auth/codefox-callback.ts", () => ({
  // Verification is the shared kit's (tested there); what is this product's is
  // the provision callback, so the mock runs it.
  completeCodefoxSignIn: async ({ provision }: { provision: (c: unknown) => Promise<{ id: string } | null> }) => {
    const claims = { sub: "idn_1", email: "a@pampas.test", name: "A" };
    const user = await provision(claims);
    return user
      ? { ok: true, user, claims }
      : { ok: false, reason: "account_disabled", redirect: "/login?error=account_disabled" };
  },
}));
vi.mock("@/lib/auth/sso", () => ({ findOrCreateSsoUser: async () => ({ id: "usr_1" }) }));
vi.mock("@/lib/auth/session", () => ({ sessionStore: { createSession: async () => ({ token: "tok" }) } }));
vi.mock("@/lib/auth/cookies", () => ({ setSessionCookie: async () => {}, currentUser: async () => null }));
vi.mock("@/lib/auth/bootstrap", () => ({ needsSetup: async () => false }));

import { GET as callback } from "@/app/api/auth/codefox/callback/route";
import { GET as start } from "@/app/api/auth/codefox/start/route";
import { auth } from "./kit";

const CODEFOX_RETURN_COOKIE = auth.cookieNames.codefoxReturn;
import { requirePageUser } from "./require-page-user";

beforeEach(() => {
  state.jar.clear();
  state.requestPath = null;
});

async function guardRedirect(nextPath?: string): Promise<string> {
  try {
    await requirePageUser(nextPath);
  } catch (e) {
    if (e instanceof RedirectError) return e.to;
    throw e;
  }
  throw new Error("expected a redirect");
}

describe("requirePageUser", () => {
  it("carries the path the proxy saw as next, even with no argument (the layout's call)", async () => {
    state.requestPath = "/forms/frm_1/responses?page=2";
    expect(await guardRedirect()).toBe("/login?next=%2Fforms%2Ffrm_1%2Fresponses%3Fpage%3D2");
  });

  it("prefers the page's own nextPath", async () => {
    state.requestPath = "/forms/frm_1/build?_x=1";
    expect(await guardRedirect("/forms/frm_1/build")).toBe("/login?next=%2Fforms%2Ffrm_1%2Fbuild");
  });

  it("drops a requested path that is not a same-origin relative path", async () => {
    for (const hostile of ["//evil.example", "https://evil.example", "/\\evil.example"]) {
      state.requestPath = hostile;
      expect(await guardRedirect(), hostile).toBe("/login");
    }
  });
});

describe("the codefox start route", () => {
  it("parks a valid next path in the return cookie", async () => {
    await start(new Request(`${BASE}/api/auth/codefox/start?next=${encodeURIComponent("/forms/frm_1/build")}`));
    expect(state.jar.get(CODEFOX_RETURN_COOKIE)?.value).toBe("/forms/frm_1/build");
  });

  it("clears the return cookie for a hostile or missing next", async () => {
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
    expect(await land("/forms/frm_1/build")).toBe(`${BASE}/forms/frm_1/build`);
    expect(state.jar.get(CODEFOX_RETURN_COOKIE)?.maxAge).toBe(0);
  });

  it("falls back to /forms with no requested path", async () => {
    expect(await land()).toBe(`${BASE}/forms`);
  });

  it("never lands off-origin, whatever the cookie says", async () => {
    for (const hostile of ["//evil.example", "https://evil.example/x", "/\\evil.example", "/.//evil.example"]) {
      expect(await land(hostile), hostile).toBe(`${BASE}/forms`);
    }
  });
});
