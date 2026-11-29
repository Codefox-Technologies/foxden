import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The deep link through central sign-in: `/login?next=` → the start route parks
 * the path in a cookie → the callback lands there. What is pinned is that a
 * valid path is honoured and that a hostile one never reaches `Location`.
 */

const BASE = "https://sign.test";

const jar = vi.hoisted(() => new Map<string, { value: string; maxAge?: number }>());
const sso = vi.hoisted(() => ({ deactivatedAt: null as Date | null }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)!.value } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      jar.set(name, { value, maxAge: options?.maxAge });
    },
    delete: (name: string) => jar.delete(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/config/env", () => ({
  env: () => ({ BASE_URL: BASE }),
  codefoxAuthConfig: () => ({ issuer: "https://auth.test", clientId: "corsac", redirectUri: `${BASE}/api/auth/codefox/callback` }),
}));
vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@codefox/shared/auth/codefox-callback.ts", () => ({
  // Verification is the shared kit's (tested there); what is this product's is
  // the provision callback, so the mock runs it.
  completeCodefoxSignIn: async ({ provision }: { provision: (c: unknown) => Promise<{ id: string } | null> }) => {
    const claims = { sub: "idn_1", email: "a@corsac.test", name: "A" };
    const user = await provision(claims);
    return user
      ? { ok: true, user, claims }
      : { ok: false, reason: "account_disabled", redirect: "/login?error=account_disabled" };
  },
}));
vi.mock("@/lib/auth/sso", () => ({ findOrCreateSsoUser: async () => ({ id: "usr_1", deactivatedAt: sso.deactivatedAt }) }));
vi.mock("@/lib/auth/session", () => ({ sessionStore: { createSession: async () => ({ token: "tok" }) } }));

import { GET as callback } from "@/app/api/auth/codefox/callback/route";
import { GET as start } from "@/app/api/auth/codefox/start/route";
import { proxy } from "@/proxy";
import { auth } from "./kit";

const CODEFOX_RETURN_COOKIE = auth.cookieNames.codefoxReturn;

beforeEach(() => {
  jar.clear();
  sso.deactivatedAt = null;
});

describe("the codefox start route", () => {
  it("parks a valid next path in the return cookie", async () => {
    await start(new Request(`${BASE}/api/auth/codefox/start?next=${encodeURIComponent("/documents/doc_1")}`));
    expect(jar.get(CODEFOX_RETURN_COOKIE)?.value).toBe("/documents/doc_1");
  });

  it("clears the return cookie for a hostile or missing next", async () => {
    for (const next of ["//evil.example", "https://evil.example", "/\\evil.example", null]) {
      jar.set(CODEFOX_RETURN_COOKIE, { value: "/stale" });
      const query = next === null ? "" : `?next=${encodeURIComponent(next)}`;
      await start(new Request(`${BASE}/api/auth/codefox/start${query}`));
      expect(jar.get(CODEFOX_RETURN_COOKIE), String(next)).toEqual({ value: "", maxAge: 0 });
    }
  });
});

describe("the codefox callback", () => {
  const land = async (returnCookie?: string) => {
    if (returnCookie !== undefined) jar.set(CODEFOX_RETURN_COOKIE, { value: returnCookie });
    const res = await callback(new Request(`${BASE}/api/auth/codefox/callback?code=c&state=s`));
    return res.headers.get("location");
  };

  it("honours a valid requested path, and clears the cookie", async () => {
    expect(await land("/documents/doc_1")).toBe(`${BASE}/documents/doc_1`);
    expect(jar.get(CODEFOX_RETURN_COOKIE)?.maxAge).toBe(0);
  });

  it("falls back to /documents with no requested path", async () => {
    expect(await land()).toBe(`${BASE}/documents`);
  });

  it("refuses a deactivated account — SSO is no way around the switch", async () => {
    sso.deactivatedAt = new Date();
    expect(await land("/documents/doc_1")).toBe(`${BASE}/login?error=account_disabled`);
  });

  it("never lands off-origin, whatever the cookie says", async () => {
    for (const hostile of ["//evil.example", "https://evil.example/x", "/\\evil.example", "/.//evil.example"]) {
      expect(await land(hostile), hostile).toBe(`${BASE}/documents`);
    }
  });
});

describe("the proxy", () => {
  it("forwards the requested path to the page guard, minus _rsc", async () => {
    const res = await proxy(new NextRequest(`${BASE}/documents/doc_1?tab=audit&_rsc=x`));
    expect(res.headers.get("x-middleware-request-x-codefox-request-path")).toBe("/documents/doc_1?tab=audit");
  });

  it("overwrites a value the browser sent under the same name", async () => {
    const res = await proxy(
      new NextRequest(`${BASE}/documents`, { headers: { "x-codefox-request-path": "//evil.example" } }),
    );
    expect(res.headers.get("x-middleware-request-x-codefox-request-path")).toBe("/documents");
  });
});
