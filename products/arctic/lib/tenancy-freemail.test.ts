import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The legacy sign-in's domain check, with no database: this pins the rule itself.
 */
vi.mock("server-only", () => ({}));
vi.mock("./db", () => ({ getDb: () => null, dbConfigured: () => false }));
vi.mock("./members", () => ({}));
vi.mock("./deployment", () => ({ signInConfigured: () => true }));
vi.mock("./playground", () => ({ personalWorkspaceDomain: () => "" }));

const { isDomainAllowed } = await import("./tenancy");

const saved = process.env.ALLOWED_EMAIL_DOMAINS;
afterEach(() => {
  if (saved === undefined) delete process.env.ALLOWED_EMAIL_DOMAINS;
  else process.env.ALLOWED_EMAIL_DOMAINS = saved;
});

describe("isDomainAllowed and free-mail domains", () => {
  it("attack: listing gmail.com does not admit every Gmail account", () => {
    // `foxden init` wrote this for an owner@gmail.com install.
    process.env.ALLOWED_EMAIL_DOMAINS = "gmail.com";
    expect(isDomainAllowed("someone@gmail.com")).toBe(false);
  });

  it("still admits a company domain listed beside it", () => {
    process.env.ALLOWED_EMAIL_DOMAINS = "gmail.com, acme.com";
    expect(isDomainAllowed("a@acme.com")).toBe(true);
    expect(isDomainAllowed("a@gmail.com")).toBe(false);
  });

  it("keeps the single-tenant fallback when no list is set", () => {
    delete process.env.ALLOWED_EMAIL_DOMAINS;
    expect(isDomainAllowed("a@anything.example")).toBe(true);
  });
});
