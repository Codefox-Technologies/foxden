import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `/invite/<token>` for a person invited to Culpeo alone, on a server that also runs Fennec (soft-launch test):
 * the dock under the card listed every app on the server, so Fennec read as part of the invitation,
 * and every sign-in button returned to Connections, a page about assistants, instead of the products given.
 *
 * Launch test: a sign-in as the wrong account was told "You need an invitation"; a browser signed in
 * as somebody else heard nothing of it; and a withdrawn invitation's page showed a stranger every app on the server.
 */

vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/modules/signin/doors", () => ({ signInDoors: async () => ({ google: true, entra: true, email: true }) }));
vi.mock("@/modules/orgs/service", () => ({ getOrg: async () => ({ name: "Northstar" }) }));
vi.mock("@/modules/signin/service", () => ({
  REFUSAL_COPY: { invitation_email_mismatch: { title: "Wrong account for this invitation", body: "" } },
}));
const getCurrentIdentity = vi.fn(async (): Promise<{ email: string; name: string | null } | null> => null);
vi.mock("@/lib/session", () => ({ getCurrentIdentity: () => getCurrentIdentity() }));
const findValidInvitation = vi.fn(async (..._args: unknown[]) => ({
  id: "inv_1",
  email: "sam@northstar.example",
  name: "Sam",
  orgId: "org_1",
  apps: [{ app: "communications", role: "member" }],
}));
class InvitationRefused extends Error {}
vi.mock("@/modules/invitations/service", () => ({
  InvitationRefused,
  findValidInvitation: (...args: unknown[]) => findValidInvitation(...args),
}));
// The card's chrome needs a mounted router: what reaches it is what is pinned, as the dock's app ids.
vi.mock("@/components/auth-shell", () => ({
  AuthShell: ({ children, dock }: { children: ReactNode; dock?: readonly { id: string }[] }) =>
    createElement("main", { "data-dock": dock?.map((link) => link.id).join(",") ?? "every app" }, children),
}));

const { default: InvitePage } = await import("./page");

beforeEach(() => {
  vi.stubEnv("FENNEC_ORIGIN", "https://crm.northstar.example");
  vi.stubEnv("COMMUNICATIONS_ORIGIN", "https://agent.northstar.example");
  getCurrentIdentity.mockResolvedValue(null);
});

const draw = async (query: Record<string, string> = {}) =>
  renderToString(await InvitePage({ params: Promise.resolve({ token: "t" }), searchParams: Promise.resolve(query) }));

describe("/invite/<token>", () => {
  it("shows only the apps the invitation gives, under the card as in it", async () => {
    const html = await draw();
    expect(html).toContain('data-dock="communications"');
    expect(html).toContain("Culpeo");
    expect(html).not.toContain("Fennec");
  });

  it("lands every way of signing in on the person's Access tab, never on Connections", async () => {
    const html = await draw();
    expect(html).toContain("/api/auth/google/start?switch=1&amp;next=/profile/access");
    expect(html).toContain("/api/auth/entra/start?switch=1&amp;next=/profile/access");
    expect(html).toContain('name="next" value="/profile/access"');
    expect(html).not.toContain("/connections");
  });

  it("carries the invitation through every way in, so the wrong account is refused as such", async () => {
    const html = await draw();
    expect(html).toContain("/api/auth/google/start?switch=1&amp;next=/profile/access&amp;invite=t");
    expect(html).toContain("/api/auth/entra/start?switch=1&amp;next=/profile/access&amp;invite=t");
    expect(html).toContain('name="invite" value="t"');
  });

  it("back from a sign-in as the wrong account, says so and names the address to use", async () => {
    const html = await draw({ refused: "invitation_email_mismatch" });
    expect(html).toContain("Wrong account for this invitation");
    expect(html).toContain("This invitation is for <span");
    expect(html).toContain("sam@northstar.example</span>, and you signed in");
  });

  it("opened while somebody else is signed in, says whose it is and offers to sign out and continue", async () => {
    getCurrentIdentity.mockResolvedValue({ email: "lee@northstar.example", name: "Lee" });
    const html = await draw();
    expect(html).toContain("signed in as Lee");
    expect(html).toContain('action="/api/auth/signout"');
    expect(html).toContain('name="next" value="/invite/t"');
    expect(html).toContain("Sign out and continue as <!-- -->sam@northstar.example");
    expect(html).not.toContain("/api/auth/google/start");
  });

  it("back as the wrong account with somebody else still signed in, offers only the sign-out, never \"sign in below\"", async () => {
    getCurrentIdentity.mockResolvedValue({ email: "lee@northstar.example", name: "Lee" });
    const html = await draw({ refused: "invitation_email_mismatch" });
    expect(html).not.toContain("Wrong account for this invitation");
    expect(html).toContain("Sign out and continue as <!-- -->sam@northstar.example");
  });

  it("opened by the invited address itself, offers the ways in, not a sign-out", async () => {
    getCurrentIdentity.mockResolvedValue({ email: "Sam@Northstar.example", name: "Sam" });
    const html = await draw();
    expect(html).not.toContain("Sign out and continue");
    expect(html).toContain("/api/auth/google/start");
  });

  it("a withdrawn invitation says it is no longer valid and lists no app", async () => {
    findValidInvitation.mockRejectedValueOnce(new InvitationRefused("That invitation was withdrawn."));
    const html = await draw();
    expect(html).toContain("This invitation is no longer valid");
    expect(html).toContain('data-dock=""');
  });
});
