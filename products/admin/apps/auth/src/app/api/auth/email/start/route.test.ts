import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The email door from an invitation's page carries the invitation (launch test). The page posts the
 * invited address, so a different one can only be typed by hand; it is refused as the wrong account for that
 * invitation, on its page, and no link is mailed. The invitee's mail is about signing in to their company's apps,
 * not to Admin.
 */

vi.mock("@/db/client", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ name: "Northstar" }] }) }) }) },
}));
vi.mock("@/config/env", () => ({
  emailSignInConfig: () => ({ origin: "https://admin.example", from: "Northstar <signin@northstar.example>", apiKey: "re_0123456789abcdef" }),
  env: () => ({ HOME_ORG_ID: "org_home", APP_ORIGIN: "https://admin.example" }),
}));
vi.mock("@/lib/app-url", () => ({ appUrl: (path: string) => `https://admin.example${path}` }));
vi.mock("@/lib/signin-next", () => ({ isIdentitySignInNext: (next: string | null) => next === "/profile/access" }));
vi.mock("@/modules/brand/service", () => ({
  getOrgBrand: async () => ({ accent: "#1d4ed8", paper: null, supportEmail: null, logo: null }),
  logoUrl: (sha: string) => `https://admin.example/api/brand/logo?v=${sha}`,
}));
class InvitationRefused extends Error {}
const findValidInvitation = vi.fn(async (..._args: unknown[]) => ({ id: "inv_1", email: "sam@northstar.example", name: "Sam", orgId: "org_1", apps: [] }));
vi.mock("@/modules/invitations/service", () => ({
  InvitationRefused,
  findValidInvitation: (...args: unknown[]) => findValidInvitation(...args),
}));
const sendSignInLink = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
vi.mock("@/modules/email/send", () => ({ sendSignInLink: (...args: unknown[]) => sendSignInLink(...args) }));
const issueSignInLink = vi.fn(async (_db: unknown, email: string, _meta: unknown, send: (to: string, url: string) => Promise<unknown>) => {
  await send(email, "https://admin.example/api/auth/email/callback?token=0123456789abcdef");
  return { status: "sent" };
});
vi.mock("@/modules/signin/email", () => ({
  issueSignInLink: (...args: Parameters<typeof issueSignInLink>) => issueSignInLink(...args),
  pruneExpiredSignInLinks: async () => {},
}));

const { POST } = await import("./route");

function post(fields: Record<string, string>): Request {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  return new Request("https://admin.example/api/auth/email/start", { method: "POST", body });
}

beforeEach(() => {
  issueSignInLink.mockClear();
  sendSignInLink.mockClear();
});

describe("POST /api/auth/email/start", () => {
  it("refuses an address that is not the invitation's, on the invitation's page, and mails nothing", async () => {
    const response = await POST(post({ email: "someone.else@gmail.com", next: "/profile/access", invite: "tok-1" }));
    expect(response.headers.get("location")).toBe("https://admin.example/invite/tok-1?refused=invitation_email_mismatch");
    expect(issueSignInLink).not.toHaveBeenCalled();
  });

  it("mails the invited address a link to sign in to the company, not to Admin, in the company's brand", async () => {
    const response = await POST(post({ email: "sam@northstar.example", next: "/profile/access", invite: "tok-1" }));
    expect(response.headers.get("location")).toBe("https://admin.example/signin?sent=1");
    expect(sendSignInLink).toHaveBeenCalledOnce();
    const [, , options] = sendSignInLink.mock.calls[0]!;
    expect(options).toMatchObject({ orgName: "Northstar", forConsole: false, brand: { accent: "#1d4ed8", logoUrl: null } });
  });

  it("keeps the console's mail for a sign-in to the console", async () => {
    await POST(post({ email: "owner@northstar.example" }));
    const [, , options] = sendSignInLink.mock.calls[0]!;
    expect(options).toMatchObject({ orgName: "Northstar", forConsole: true });
  });

  it("an invitation already used, withdrawn or expired is no invitation: the address is mailed by the ordinary rules", async () => {
    findValidInvitation.mockRejectedValueOnce(new InvitationRefused("That invitation has already been used."));
    const response = await POST(post({ email: "someone.else@gmail.com", next: "/profile/access", invite: "tok-1" }));
    expect(response.headers.get("location")).toBe("https://admin.example/signin?sent=1");
    expect(issueSignInLink).toHaveBeenCalledOnce();
  });

  it("attack: an invite field that is not shaped like a token is ignored, never looked up", async () => {
    findValidInvitation.mockClear();
    await POST(post({ email: "sam@northstar.example", invite: "../../etc/passwd" }));
    expect(findValidInvitation).not.toHaveBeenCalled();
    expect(issueSignInLink).toHaveBeenCalledOnce();
  });
});
