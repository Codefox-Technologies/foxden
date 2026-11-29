import { describe, expect, it, vi } from "vitest";

/**
 * Sign-in takes back every password Settings lets a person set. #1425 raised
 * Settings to the shared 256-character ceiling and left sign-in at 200, so a
 * longer password saved with "Password updated." (and every other session
 * revoked) was refused as "Enter a valid email and password." ever after.
 */

const sessionToken = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => (sessionToken.value ? { value: sessionToken.value } : undefined) }),
}));
const codefox = vi.hoisted(() => ({ on: false }));
vi.mock("@/config/env", () => ({
  env: () => ({ APP_ORIGIN: "https://crm.test", NODE_ENV: "production" }),
  codefoxAuthConfig: () =>
    codefox.on ? { issuer: "https://auth.test", clientId: "fennec", redirectUri: "https://crm.test/api/auth/codefox/callback" } : null,
}));
const redirect = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/db/client", () => ({ db: {} }));
const setSessionCookie = vi.hoisted(() => vi.fn(async (_token: string) => {}));
vi.mock("@/lib/session", () => ({ clearSessionCookie: async () => {}, setSessionCookie, SESSION_COOKIE: "crm_session" }));
const loginWithPassword = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ ok: false, refusal: "wrong_password" })));
const sessionSid = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<string | null> => null));
vi.mock("@/modules/auth/service", () => ({ loginWithPassword, sessionSid }));
const completeSetup = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<{ ok: boolean; token?: string }> => ({ ok: false })));
const acceptInviteWithPassword = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ ok: true, token: "session-token" })));
vi.mock("@/modules/auth/onboarding", () => ({ completeSetup, acceptInviteWithPassword }));

import { acceptInviteAction, loginAction, logoutAction, setupAction } from "./actions";
import { passwordLockout } from "@/lib/password-lockout";

const attempt = (password: string) => {
  const form = new FormData();
  form.set("email", "someone@acme.test");
  form.set("password", password);
  return loginAction({}, form);
};

describe("loginAction", () => {
  // Two calls in all, well inside the ten a minute one address is allowed.
  it("checks a password as long as Settings accepts, and refuses one longer unread", async () => {
    expect(await attempt("p".repeat(256))).toEqual({ error: "invalid" });
    expect(loginWithPassword).toHaveBeenCalledTimes(1);
    expect(loginWithPassword.mock.calls[0]?.[2]).toHaveLength(256);

    expect(await attempt("p".repeat(257))).toEqual({ error: "input" });
    expect(loginWithPassword).toHaveBeenCalledTimes(1);
  });
});

describe("the staff door's lockout", () => {
  // The attack the IP key cannot see on its own: five wrong passwords for one account lock it, and the
  // right password is then refused unread, so a guesser learns nothing from the sixth try.
  it("refuses an account five failures have locked, even with its right password, without asking the service", async () => {
    const form = (password: string) => {
      const f = new FormData();
      f.set("email", "locked@acme.test");
      f.set("password", password);
      return f;
    };
    const lockedOut = new Date();
    for (let i = 0; i < 5; i++) await passwordLockout.recordFailure("locked@acme.test", "local", lockedOut.getTime());
    const asked = loginWithPassword.mock.calls.length;
    expect(await loginAction({}, form("the right one"))).toEqual({ error: "rate" });
    expect(loginWithPassword.mock.calls.length).toBe(asked);
  });
});

// The setup and invitation links' form (FNC-508): the action checks what a
// person typed and the rate, and leaves every token decision to the service.
describe("the password onboarding actions", () => {
  const form = (fields: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ token: "t".repeat(43), name: "Ada", password: "p".repeat(12), confirm: "p".repeat(12), ...fields })) f.set(k, v);
    return f;
  };

  it("refuses a mismatch, a short password and a blank name before the service is asked", async () => {
    expect(await setupAction({}, form({ confirm: "q".repeat(12) }))).toEqual({ error: "mismatch" });
    expect(await setupAction({}, form({ password: "p".repeat(11), confirm: "p".repeat(11) }))).toEqual({ error: "password" });
    expect(await setupAction({}, form({ name: "   " }))).toEqual({ error: "input" });
    expect(completeSetup).not.toHaveBeenCalled();
  });

  it("says only 'refused' when the link does not work, and signs in when it does", async () => {
    expect(await setupAction({}, form({}))).toEqual({ error: "refused" });
    expect(setSessionCookie).not.toHaveBeenCalled();
    await acceptInviteAction({}, form({}));
    expect(acceptInviteWithPassword.mock.calls[0]?.slice(1, 3)).toEqual(["t".repeat(43), { name: "Ada", password: "p".repeat(12) }]);
    expect(setSessionCookie).toHaveBeenCalledWith("session-token");
    expect(redirect).toHaveBeenCalledWith("/");
  });

  it("is rate-limited like the sign-in form", async () => {
    // Five calls above; the bucket holds ten a minute for one address.
    const answers = [];
    for (let i = 0; i < 6; i++) answers.push((await setupAction({}, form({ confirm: "x" }))).error);
    expect(answers.slice(0, 5)).toEqual(Array(5).fill("mismatch"));
    expect(answers.at(-1)).toBe("rate");
  });
});

describe("logoutAction", () => {
  // A bare /login would send the person straight back to Admin (the sign-in page's auto-start), whose own
  // session would sign them in again: the sign-out lands on the page marked signed out.
  it("lands on /login?signed_out=1, never a bare /login", async () => {
    redirect.mockClear();
    await logoutAction();
    expect(redirect).toHaveBeenCalledWith("/login?signed_out=1");
  });

  // The bug a live test found: Fennec cleared only its own cookie, Admin's session stayed, and the
  // next visit signed the person straight back in. A Codefox session now ends the suite's too, at Admin.
  it("sends a Codefox session on to Admin's end-session, naming its sid and coming back signed out", async () => {
    redirect.mockClear();
    codefox.on = true;
    sessionToken.value = "tok";
    sessionSid.mockResolvedValueOnce("sid_1");
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await logoutAction();
    } finally {
      vi.unstubAllGlobals();
      codefox.on = false;
      sessionToken.value = undefined;
    }
    const target = new URL(String(redirect.mock.calls[0]?.[0]));
    expect(`${target.origin}${target.pathname}`).toBe("https://auth.test/api/end-session");
    expect(target.searchParams.get("client_id")).toBe("fennec");
    expect(target.searchParams.get("logout_hint")).toBe("sid_1");
    expect(target.searchParams.get("post_logout_redirect_uri")).toBe("https://crm.test/login?signed_out=all");
  });

  it("keeps a password session (no sid) on Fennec's own signed-out page", async () => {
    redirect.mockClear();
    codefox.on = true;
    sessionToken.value = "tok";
    try {
      await logoutAction();
    } finally {
      codefox.on = false;
      sessionToken.value = undefined;
    }
    expect(redirect).toHaveBeenCalledWith("/login?signed_out=1");
  });
});
