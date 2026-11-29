import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signState } from "@/modules/integrations/google/oauth";
import { GET as googleStart } from "@/app/api/auth/google/start/route";
import { GET } from "./route";

/**
 * The Google callback finishes a flow only in the browser that started it.
 *
 * Connect trusted the signed state alone, so a member could send a colleague
 * the consent link and the colleague's mailbox grant landed on the member's
 * account. Sign-in kept its nonce only in the state, so a forwarded callback
 * URL signed the victim's browser in as somebody else (login-CSRF on a
 * standalone install), and it never asked the door, so under Codefox Admin a
 * login state an older start route minted could still sign somebody in past
 * Admin's grant check. Only the environment and Google's token endpoint are
 * faked here; the state, the door rule and the cookie are the real ones.
 */

const ORIGIN = "https://crm.test";
const box = vi.hoisted(() => ({ codefox: false }));
vi.mock("@/config/env", () => ({
  env: () => ({
    APP_ORIGIN: "https://crm.test",
    NODE_ENV: "production",
    APP_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
    GOOGLE_CLIENT_ID: "google-client",
    GOOGLE_CLIENT_SECRET: "google-secret",
  }),
  features: {
    codefoxSso: () => box.codefox,
    googleSso: () => true,
    entraSso: () => false,
    googleSignInOnly: () => false,
  },
  allowedEmailDomains: () => ["acme.test"],
}));

// Whoever this browser is signed in as, and the session a sign-in mints.
const A = { id: "usr_a", email: "a@acme.test", name: "A", role: "member" };
const B = { id: "usr_b", email: "b@acme.test", name: "B", role: "member" };
const browser = vi.hoisted(() => ({ user: null as unknown, minted: null as string | null }));
vi.mock("@/lib/session", () => ({
  getAllowedUser: async () => browser.user,
  setSessionCookie: async (token: string) => {
    browser.minted = token;
  },
}));

// Google's token endpoint: the grant of whichever account clicked Allow.
const exchangeCode = vi.hoisted(() =>
  vi.fn(async () => ({
    access_token: "at",
    refresh_token: "rt",
    expires_in: 3600,
    id_token: `e30.${Buffer.from(JSON.stringify({ email: "a@acme.test", email_verified: true, hd: "acme.test" })).toString("base64url")}.sig`,
  })),
);
vi.mock("@/modules/integrations/google/oauth", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  exchangeCode,
}));
const saveConnection = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/modules/integrations/google/connection", () => ({ saveConnection }));
vi.mock("@/db/client", () => ({ db: { transaction: async (run: (tx: object) => unknown) => run({}) } }));
vi.mock("@/modules/auth/service", () => ({
  createSession: async () => "session-token",
  findOrCreateSsoUser: async () => A,
}));
vi.mock("@/modules/access/link", () => ({ reportIdentityLink: async () => {} }));

beforeEach(() => {
  box.codefox = false;
  browser.user = null;
  browser.minted = null;
  exchangeCode.mockClear();
  saveConnection.mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

const land = async (state: string, cookie?: string) => {
  const res = await GET(
    new NextRequest(`${ORIGIN}/api/integrations/google/callback?state=${state}&code=c`, {
      headers: cookie ? { cookie: `fennec_google_oauth=${cookie}` } : {},
    }),
  );
  return { to: res.headers.get("location"), res };
};

describe("connecting a mailbox", () => {
  it("lands the grant on the account that asked, from its own session", async () => {
    browser.user = A;
    expect((await land(signState("connect", A.id))).to).toBe(`${ORIGIN}/settings/integrations?google=connected`);
    expect(saveConnection).toHaveBeenCalledWith({}, A.id, expect.objectContaining({ refresh_token: "rt" }), A.email);
  });

  it.each([
    ["a colleague's session", B],
    ["no session", null],
  ])("is refused from %s, before Google is asked for anything", async (_, user) => {
    browser.user = user;
    expect((await land(signState("connect", A.id))).to).toBe(`${ORIGIN}/settings/integrations?google=error`);
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(saveConnection).not.toHaveBeenCalled();
  });

  it("is not a door: it still connects under Codefox Admin", async () => {
    box.codefox = true;
    browser.user = A;
    expect((await land(signState("connect", A.id))).to).toBe(`${ORIGIN}/settings/integrations?google=connected`);
    expect(saveConnection).toHaveBeenCalledTimes(1);
  });
});

describe("signing in", () => {
  it("is refused under Codefox Admin before redeeming anything, even in the browser that started it", async () => {
    box.codefox = true;
    expect((await land(signState("login", "n1"), "n1")).to).toBe(`${ORIGIN}/login?error=sso_unavailable`);
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(browser.minted).toBeNull();
  });

  it.each([
    ["without the start route's cookie", undefined],
    ["with another sign-in's nonce", "n2"],
  ])("is refused in a browser %s", async (_, cookie) => {
    expect((await land(signState("login", "n1"), cookie)).to).toBe(`${ORIGIN}/login?error=failed`);
    expect(exchangeCode).not.toHaveBeenCalled();
    expect(browser.minted).toBeNull();
  });

  it("signs in the browser the start route sent, and spends its nonce", async () => {
    const start = await googleStart(new NextRequest(`${ORIGIN}/api/auth/google/start`));
    const nonce = start.cookies.get("fennec_google_oauth");
    expect(nonce).toMatchObject({ httpOnly: true, sameSite: "lax", maxAge: 600 });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;

    const { to, res } = await land(state, nonce!.value);
    expect(to).toBe(`${ORIGIN}/`);
    expect(browser.minted).toBe("session-token");
    expect(res.cookies.get("fennec_google_oauth")).toMatchObject({ value: "", maxAge: 0 });
  });
});
