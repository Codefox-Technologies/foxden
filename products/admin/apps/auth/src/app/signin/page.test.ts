import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `/signin` for a person signed in with no level in Admin (launch test): "This console is for Owners"
 * offered every product installed, including ones the person could not open, and still drew the sign-in doors to
 * somebody already signed in. It now names them, opens only their own products, and offers a sign-out.
 */

vi.mock("@brand/react/SignInScreen", async () => {
  const { createElement } = await import("react");
  return { SignInScreen: ({ children, title }: { children: import("react").ReactNode; title?: string }) => createElement("main", null, createElement("h1", null, title), children) };
});
vi.mock("@brand/react/Lockup", () => ({ ProductLockup: () => null }));
vi.mock("@/db/client", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ name: "Northstar" }] }) }) }) },
}));
vi.mock("@/config/env", () => ({ env: () => ({ HOME_ORG_ID: "org_home" }) }));
vi.mock("@/lib/signin-next", () => ({ isIdentitySignInNext: (next: string) => next === "/profile" }));
const getCurrentIdentity = vi.fn(async () => ({ identityId: "idn_lee", email: "lee@northstar.example", name: "Lee Ash", orgId: "org_home", authTime: new Date() }));
vi.mock("@/lib/session", () => ({ getCurrentAdmin: async () => null, getCurrentIdentity: () => getCurrentIdentity() }));
const grantsForIdentity = vi.fn(async (..._args: unknown[]): Promise<Array<{ app: string; role: string; grantedAt: Date }>> => [
  { app: "communications", role: "member", grantedAt: new Date() },
]);
vi.mock("@/modules/grants/service", () => ({ grantsForIdentity: (...args: unknown[]) => grantsForIdentity(...args) }));
vi.mock("@/modules/signin/doors", () => ({ signInDoors: async () => ({ google: true, entra: true, email: true }) }));
vi.mock("@/modules/signin/setup-link", () => ({ setupLinkStillOpen: async () => false }));
vi.mock("@/modules/signin/demo-door", () => ({ demoDoorEmail: () => null, demoPersonas: () => [] }));
vi.mock("@/modules/signin/service", () => ({
  REFUSAL_COPY: { no_console_access: { title: "This console is for Owners", body: "Open one of your apps instead." } },
}));
const redirect = vi.fn((to: string) => {
  throw new Error(`redirect:${to}`);
});
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));

const { default: SignInPage } = await import("./page");

beforeEach(() => {
  vi.stubEnv("FENNEC_ORIGIN", "https://crm.northstar.example");
  vi.stubEnv("COMMUNICATIONS_ORIGIN", "https://agent.northstar.example");
});

const draw = async (query: Record<string, string>) =>
  renderToString(await SignInPage({ searchParams: Promise.resolve(query) }));

describe("/signin for a person signed in with no level in Admin", () => {
  it("names them, opens only the products they can use, and offers a sign-out instead of the doors", async () => {
    const html = await draw({ refused: "no_console_access" });
    expect(html).toContain("This console is for Owners");
    expect(html).toContain("Open <!-- -->Culpeo");
    expect(html).not.toContain("Fennec");
    expect(html).toContain("Lee Ash");
    expect(html).toContain('action="/api/auth/signout"');
    expect(html).not.toContain("/api/auth/google/start");
    expect(html).not.toContain("Email me a sign-in link");
  });

  it("goes straight on to a flow any person may finish", async () => {
    await expect(draw({ next: "/profile" })).rejects.toThrow("redirect:/profile");
  });

  it("a person with no app at all is told to ask an Owner, and still offered no door", async () => {
    grantsForIdentity.mockResolvedValueOnce([]);
    const html = await draw({ refused: "no_console_access" });
    expect(html).toContain("You have no apps yet. Ask an Owner of your company for access.");
    expect(html).not.toContain("Open <!-- -->");
    expect(html).not.toContain("/api/auth/google/start");
  });

  it("a grant for a product this server has no address for opens nothing", async () => {
    grantsForIdentity.mockResolvedValueOnce([{ app: "cape", role: "member", grantedAt: new Date() }]);
    const html = await draw({ refused: "no_console_access" });
    expect(html).not.toContain("Open <!-- -->");
    expect(html).toContain("You have no apps yet");
  });
});
