import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * An invitation opened, then a Google or Microsoft account that is not the invited address (launch test):
 * the person was told "You need an invitation" or "This workspace is invite-only", holding one. The
 * invitation's token rides the sign-in (`OauthState.invite`), and the callback refuses the wrong account by name
 * before anything is resolved or created for it, back on the invitation's own page.
 */

vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/lib/app-url", () => ({ appUrl: (path: string) => `https://admin.example${path}` }));
const setSessionCookie = vi.fn(async (..._args: unknown[]) => {});
vi.mock("@/lib/session", () => ({ setSessionCookie: (...args: unknown[]) => setSessionCookie(...args) }));
vi.mock("@/modules/sessions/service", () => ({ createSession: vi.fn(async () => "session-token") }));
vi.mock("@/modules/profile/service", () => ({ importSignInPicture: vi.fn(async () => {}) }));
vi.mock("@/lib/signin-next", () => ({ isIdentitySignInNext: (next: string | null) => next === "/profile/access" }));
class InvitationRefused extends Error {}
const findValidInvitation = vi.fn(async (..._args: unknown[]) => ({ id: "inv_1", email: "sam@northstar.example", name: "Sam", orgId: "org_1", apps: [] }));
vi.mock("@/modules/invitations/service", () => ({
  InvitationRefused,
  findValidInvitation: (...args: unknown[]) => findValidInvitation(...args),
}));

const resolveSsoIdentity = vi.fn(async (..._args: unknown[]) => ({
  ok: true,
  identity: { id: "idn_sam", email: "sam@northstar.example" },
  org: { id: "org_1" },
}));
const signInWithSso = vi.fn(async (..._args: unknown[]): Promise<Record<string, unknown>> => ({ ok: false, refusal: "needs_invitation", detail: "" }));
vi.mock("@/modules/signin/service", () => ({
  bootstrapIfFirstRun: vi.fn(async () => false),
  resolveSsoIdentity: (...args: unknown[]) => resolveSsoIdentity(...args),
  signInWithSso: (...args: unknown[]) => signInWithSso(...args),
}));

const { finishSsoSignIn } = await import("./sso-callback");

const request = new Request("https://admin.example/api/auth/google/callback");
const account = (email: string) => ({ provider: "google" as const, subject: "sub-1", email, name: null, picture: null });

beforeEach(() => {
  resolveSsoIdentity.mockClear();
  signInWithSso.mockClear();
  setSessionCookie.mockClear();
});

describe("finishSsoSignIn with an invitation", () => {
  it("refuses an account that is not the invited address, on the invitation's page, before resolving it", async () => {
    const response = await finishSsoSignIn(request, account("someone.else@gmail.com"), "/profile/access", "tok-1");
    expect(response.headers.get("location")).toBe("https://admin.example/invite/tok-1?refused=invitation_email_mismatch");
    expect(resolveSsoIdentity).not.toHaveBeenCalled();
    expect(signInWithSso).not.toHaveBeenCalled();
  });

  it("compares the address as one person, whatever its case", async () => {
    const response = await finishSsoSignIn(request, account("Sam@Northstar.example"), "/profile/access", "tok-1");
    expect(response.headers.get("location")).toBe("https://admin.example/profile/access");
    expect(resolveSsoIdentity).toHaveBeenCalledOnce();
  });

  it("signs in as before when no invitation rode the sign-in", async () => {
    await finishSsoSignIn(request, account("someone.else@gmail.com"), "/profile/access");
    expect(resolveSsoIdentity).toHaveBeenCalledOnce();
  });

  it("an invitation already used, withdrawn or expired is no invitation: the sign-in goes on by the ordinary rules", async () => {
    findValidInvitation.mockRejectedValueOnce(new InvitationRefused("That invitation has expired."));
    await finishSsoSignIn(request, account("someone.else@gmail.com"), "/profile/access", "tok-1");
    expect(resolveSsoIdentity).toHaveBeenCalledOnce();
  });

  it("a database that does not answer is not read as no invitation", async () => {
    findValidInvitation.mockRejectedValueOnce(new Error("connection refused"));
    await expect(finishSsoSignIn(request, account("someone.else@gmail.com"), "/profile/access", "tok-1")).rejects.toThrow(
      "connection refused",
    );
    expect(resolveSsoIdentity).not.toHaveBeenCalled();
  });
});

describe("finishSsoSignIn refused the console", () => {
  it("keeps the session of a person with no level in Admin, so the refusal page can name them", async () => {
    signInWithSso.mockResolvedValueOnce({ ok: false, refusal: "no_console_access", detail: "", identity: { id: "idn_lee" } });
    const response = await finishSsoSignIn(request, account("lee@northstar.example"), null);
    expect(response.headers.get("location")).toBe("https://admin.example/signin?refused=no_console_access");
    expect(setSessionCookie).toHaveBeenCalledOnce();
  });

  it("attack: any other refusal (suspended, invite-only, another org) leaves no session behind", async () => {
    for (const refusal of ["identity_suspended", "needs_invitation", "org_not_active"]) {
      signInWithSso.mockResolvedValueOnce({ ok: false, refusal, detail: "" });
      const response = await finishSsoSignIn(request, account("lee@northstar.example"), null);
      expect(response.headers.get("location")).toBe(`https://admin.example/signin?refused=${refusal}`);
    }
    expect(setSessionCookie).not.toHaveBeenCalled();
  });
});
