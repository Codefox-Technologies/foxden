import { describe, expect, it } from "vitest";
import { admitsNewAccount, autoGrantsHomeStaff } from "./service";

describe("autoGrantsHomeStaff", () => {
  it("makes the home org's own staff owners on first sight", () => {
    expect(autoGrantsHomeStaff({ kind: "home", domain: "acme.com" }, "acme.com")).toBe(true);
  });

  it("attack: a Gmail-owned install never makes every Gmail account an owner", () => {
    // `BOOTSTRAP_ADMIN_EMAIL=owner@gmail.com` used to record gmail.com as the home domain.
    expect(autoGrantsHomeStaff({ kind: "home", domain: "gmail.com" }, "gmail.com")).toBe(false);
    expect(autoGrantsHomeStaff({ kind: "home", domain: "outlook.com" }, "outlook.com")).toBe(false);
  });

  it("never fires for another domain, a client org or a home org with no domain", () => {
    expect(autoGrantsHomeStaff({ kind: "home", domain: "acme.com" }, "evil.com")).toBe(false);
    expect(autoGrantsHomeStaff({ kind: "client", domain: "acme.com" }, "acme.com")).toBe(false);
    expect(autoGrantsHomeStaff({ kind: "home", domain: null }, "acme.com")).toBe(false);
  });
});

describe("admitsNewAccount", () => {
  it("admits a new account on a domain whose organization lets anyone on it join", () => {
    expect(admitsNewAccount({ kind: "home", autoProvision: true }, false)).toBe(true);
    expect(admitsNewAccount({ kind: "client", autoProvision: true }, false)).toBe(true);
  });

  it("attack: a new install admits nobody by domain: its home organization starts with joining off", () => {
    expect(admitsNewAccount({ kind: "home", autoProvision: false }, false)).toBe(false);
    expect(admitsNewAccount({ kind: "client", autoProvision: false }, false)).toBe(false);
  });

  it("still lets the first Owner arrive by Google or Microsoft: the bootstrap address, in the home organization", () => {
    expect(admitsNewAccount({ kind: "home", autoProvision: false }, true)).toBe(true);
  });

  it("attack: the bootstrap address is never a way in to a client organization", () => {
    expect(admitsNewAccount({ kind: "client", autoProvision: false }, true)).toBe(false);
  });
});
