import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

/**
 * The deep link through central sign-in: the start route parks `?next=` in the
 * `oauth_return` cookie and the callback lands there. Pinned: a valid path is
 * honoured (a deal, and still the MCP consent screen), and a hostile one never
 * reaches `Location`.
 */

const ORIGIN = "https://crm.test";

vi.mock("@/config/env", () => ({
  env: () => ({ APP_ORIGIN: ORIGIN, NODE_ENV: "production" }),
  codefoxAuthConfig: () => ({ issuer: "https://auth.test", clientId: "fennec", redirectUri: `${ORIGIN}/api/auth/codefox/callback` }),
  centralDirectoryConfig: () => null,
  features: { peopleFromAdmin: () => false },
}));
vi.mock("@/db/client", () => ({ db: { transaction: async (fn: (tx: unknown) => unknown) => fn({}) } }));
vi.mock("@/lib/session", () => ({ setSessionCookie: async () => {} }));
vi.mock("@/modules/access/feed", () => ({ refreshAccessNow: async () => {} }));
vi.mock("@/modules/auth/service", () => ({
  createSession: async () => "tok",
  findOrCreateSsoUser: async () => ({ id: "usr_1" }),
}));
let jti = 0;
vi.mock("@/modules/auth/codefox", () => ({
  CODEFOX_OAUTH_COOKIE: "fennec_codefox_oauth",
  codefoxCookieOptions: () => ({ httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 600 }),
  clearedCodefoxCookieOptions: () => ({ httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 0 }),
  codefoxAuthClient: () => ({
    redeem: async () => ({ ok: true, claims: { jti: `jti_${++jti}`, sub: "idn_1", email: "a@crm.test", name: "A" } }),
    reportLink: async () => ({ ok: true }),
  }),
}));

import { GET as callback } from "./callback/route";
import { GET as start } from "./start/route";

const returnCookie = (res: Response) =>
  res.headers
    .getSetCookie()
    .find((c) => c.startsWith("oauth_return="));

describe("the codefox start route", () => {
  it("parks a valid next path — a deal or the consent screen", async () => {
    for (const next of ["/deals/dl_1?tab=notes", "/oauth/authorize?client_id=c"]) {
      const res = await start(new NextRequest(`${ORIGIN}/api/auth/codefox/start?next=${encodeURIComponent(next)}`));
      expect(returnCookie(res), next).toContain(`oauth_return=${encodeURIComponent(next)}`);
    }
  });

  it("clears the cookie for a hostile or missing next", async () => {
    for (const next of ["//evil.example", "https://evil.example", "/\\evil.example", null]) {
      const query = next === null ? "" : `?next=${encodeURIComponent(next)}`;
      const res = await start(new NextRequest(`${ORIGIN}/api/auth/codefox/start${query}`));
      expect(returnCookie(res), String(next)).toMatch(/^oauth_return=;.*Max-Age=0/);
    }
  });
});

describe("the codefox callback", () => {
  const land = async (ret?: string) => {
    const cookies = [`fennec_codefox_oauth=${encodeURIComponent(JSON.stringify({ state: "s", verifier: "v" }))}`];
    if (ret !== undefined) cookies.push(`oauth_return=${encodeURIComponent(ret)}`);
    const res = await callback(
      new NextRequest(`${ORIGIN}/api/auth/codefox/callback?code=c&state=s`, { headers: { cookie: cookies.join("; ") } }),
    );
    return res.headers.get("location");
  };

  it("honours a valid requested path", async () => {
    expect(await land("/deals/dl_1")).toBe(`${ORIGIN}/deals/dl_1`);
    expect(await land("/oauth/authorize?client_id=c")).toBe(`${ORIGIN}/oauth/authorize?client_id=c`);
  });

  it("falls back to / with no requested path", async () => {
    expect(await land()).toBe(`${ORIGIN}/`);
  });

  it("never lands off-origin, whatever the cookie says", async () => {
    for (const hostile of ["//evil.example", "https://evil.example/x", "/\\evil.example", "/.//evil.example", "@evil.example"]) {
      expect(await land(hostile), hostile).toBe(`${ORIGIN}/`);
    }
  });
});
