import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * A brand with no sender of its own (FL-25): Resend delivers onboarding@resend.dev's mail to nobody but the Resend
 * account's own address, so a production box must never fall back to it.
 */
describe("brandSender", () => {
  const saved = { ...process.env };
  const brand = { name: "Acme", fromEmail: null, fromName: null };

  afterEach(() => {
    process.env = { ...saved };
  });

  async function load(vars: Record<string, string>) {
    vi.resetModules();
    process.env = { ...saved, APP_ORIGIN: "https://crm.acme.example", ...vars };
    for (const k of ["EMAIL_FROM", "SMTP_URL", "CODEFOX_APEX"]) if (!(k in vars)) delete process.env[k];
    return import("@/modules/brands/service");
  }

  it("uses the brand's own address first", async () => {
    const m = await load({ NODE_ENV: "production", EMAIL_FROM: "hello@acme.example" });
    expect(m.brandSender({ ...brand, fromEmail: "sales@acme.example" }, "resend")).toBe("Acme <sales@acme.example>");
  });

  it("sends as the box's EMAIL_FROM when the brand has no sender", async () => {
    const m = await load({ NODE_ENV: "production", EMAIL_FROM: "hello@acme.example" });
    expect(m.brandSender(brand, "resend")).toBe("Acme <hello@acme.example>");
    const named = await load({ NODE_ENV: "production", EMAIL_FROM: "Acme Sales <sales@acme.example>" });
    expect(named.brandSender(brand, "resend")).toBe("Acme <sales@acme.example>");
  });

  it("never sends as onboarding@resend.dev in production", async () => {
    const m = await load({ NODE_ENV: "production" });
    expect(m.brandSender(brand, "resend")).toBe("Acme <no-reply@crm.acme.example>");
    expect(m.brandSender(brand, "smtp")).toBe("Acme <no-reply@crm.acme.example>");
  });

  it("keeps Resend's onboarding sender outside production", async () => {
    const m = await load({ NODE_ENV: "test" });
    expect(m.brandSender(brand, "resend")).toBe("Acme <onboarding@resend.dev>");
    expect(m.brandSender(brand, "smtp")).toBe("Acme <no-reply@crm.acme.example>");
  });
});

describe("withCompanyName", () => {
  const rows = [{ name: "codefox.ai" }, { name: "Second" }];

  it("names the oldest brand after the company from Admin and leaves the others", async () => {
    const { withCompanyName } = await import("@/modules/brands/service");
    expect(withCompanyName(rows, "Rehearsal Co")).toEqual([{ name: "Rehearsal Co" }, { name: "Second" }]);
  });

  it("keeps every stored name when Admin gave none", async () => {
    const { withCompanyName } = await import("@/modules/brands/service");
    expect(withCompanyName(rows, null)).toEqual(rows);
  });
});
