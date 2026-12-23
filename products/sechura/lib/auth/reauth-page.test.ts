import { isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import ReauthPage from "@/app/reauth/page";

const state = vi.hoisted(() => ({ recentAuth: true }));
vi.mock("@/lib/auth/page", () => ({ requirePageActor: async () => ({ recentAuth: state.recentAuth, principal: { id: "p1", email: "tamsin@example.com", role: "member" } }) }));
vi.mock("@/lib/auth/codefox", () => ({ signInDoors: () => ({ codefox: true }), providerDoorOpen: () => false }));
vi.mock("@/lib/auth/identity-providers", () => ({ listIdentityProviders: async () => [] }));
vi.mock("@/lib/auth/password", () => ({ hasBreakGlassPassword: async () => false }));
vi.mock("@/lib/config/env", () => ({ googleOidcConfig: () => null }));
vi.mock("@/lib/db/tx", () => ({ withReadSnapshot: async (read: (tx: null) => unknown) => read(null) }));
vi.mock("@/components/brand/AuthScreen", () => ({ AuthScreen: () => null }));
vi.mock("@/packages/brand/react/ScreenField", () => ({ ScreenField: () => null, ScreenSubmit: () => null }));

function targets(node: ReactNode): string[] {
  if (Array.isArray(node)) return node.flatMap(targets);
  if (!isValidElement<{ action?: string; href?: string; children?: ReactNode }>(node)) return [];
  const own = node.props.action ?? node.props.href;
  return [...(own ? [own] : []), ...targets(node.props.children)];
}
const open = async (params: Record<string, string>) =>
  (await ReauthPage({ searchParams: Promise.resolve(params) })).props as { intro: string; notice?: string | null; children: ReactNode };

describe("the confirm-it's-you page", () => {
  it("asks for nothing more once the confirmation held", async () => {
    state.recentAuth = true;
    const page = await open({ confirmed: "1" });
    expect(page.notice).toContain("Confirmed.");
    expect(page.intro).not.toContain("Sign in again");
    expect(targets(page.children)).toEqual(["/"]);
  });

  it("goes back to the page that asked, and never off this site", async () => {
    state.recentAuth = true;
    expect(targets((await open({ confirmed: "1", next: "/settings/clients/acme" })).children)).toEqual(["/settings/clients/acme"]);
    expect(targets((await open({ confirmed: "1", next: "https://elsewhere.example" })).children)).toEqual(["/"]);
  });

  it("still asks when the confirmation is old or was never made", async () => {
    state.recentAuth = false;
    const page = await open({ confirmed: "1" });
    expect(page.notice).toBeFalsy();
    expect(page.intro).toContain("Sign in again");
    expect(targets(page.children)).toContain("/api/auth/codefox/step-up");
  });
});
