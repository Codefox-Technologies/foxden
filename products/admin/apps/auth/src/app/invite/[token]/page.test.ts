import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `/invite/<token>` for a person invited to Culpeo alone, on a server that also runs Fennec (soft-launch test):
 * the dock under the card listed every app on the server, so Fennec read as part of the invitation,
 * and every sign-in button returned to Connections, a page about assistants, instead of the products given.
 */

vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/modules/signin/doors", () => ({ signInDoors: async () => ({ google: true, entra: true, email: true }) }));
vi.mock("@/modules/orgs/service", () => ({ getOrg: async () => ({ name: "Northstar" }) }));
vi.mock("@/modules/invitations/service", () => ({
  InvitationRefused: class extends Error {},
  findValidInvitation: async () => ({ id: "inv_1", email: "sam@northstar.example", name: "Sam", orgId: "org_1", apps: [{ app: "communications", role: "member" }] }),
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
});

const draw = async () => renderToString(await InvitePage({ params: Promise.resolve({ token: "t" }) }));

describe("/invite/<token>", () => {
  it("shows only the apps the invitation gives, under the card as in it", async () => {
    const html = await draw();
    expect(html).toContain('data-dock="communications"');
    expect(html).toContain("Culpeo");
    expect(html).not.toContain("Fennec");
  });

  it("lands every way of signing in on the person's Access tab, never on Connections", async () => {
    const html = await draw();
    expect(html).toContain("/api/auth/google/start?next=/profile/access");
    expect(html).toContain("/api/auth/entra/start?next=/profile/access");
    expect(html).toContain('name="next" value="/profile/access"');
    expect(html).not.toContain("/connections");
  });
});
