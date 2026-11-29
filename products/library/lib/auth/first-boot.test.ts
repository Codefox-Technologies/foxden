import { describe, expect, it, vi } from "vitest";
import { codefoxDoorName, loginWaitsForSetup } from "./codefox";

const company = vi.hoisted(() => ({ name: null as string | null }));
vi.mock("@/lib/settings/workspace", () => ({ workspaceName: (own: string) => company.name ?? own }));

// Codefox's own first boot: /login sent everyone to /setup while nobody existed, and
// /setup's "Go to sign in" linked back to /login, so "Continue with Codefox" was never drawn.
describe("/login on first boot", () => {
  it("stays put when signing in through a door makes the first manager", () => {
    expect(loginWaitsForSetup({ by: "sign_in", door: "codefox", owner: "owner@example.com" })).toBe(false);
    expect(loginWaitsForSetup({ by: "sign_in", door: "google", owner: "owner@example.com" })).toBe(false);
  });

  it("sends on to /setup when the first manager is made there, or nobody can be yet", () => {
    expect(loginWaitsForSetup({ by: "password" })).toBe(true);
    expect(loginWaitsForSetup({ by: "no_owner", door: "codefox" })).toBe(true);
  });
});

// FL-25: the button said "Continue with Codefox" whatever company ran the instance.
describe("the Codefox door's name", () => {
  it("is the company Admin names, else the kind of door, never Codefox", () => {
    company.name = "Acme Ltd";
    expect(codefoxDoorName()).toBe("Acme Ltd");
    company.name = null;
    expect(codefoxDoorName()).toBe("single sign-on");
  });
});
