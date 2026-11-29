import { describe, expect, it } from "vitest";
import { overCompany } from "./index";

const company = { accent: "#1478c8", paper: null, supportEmail: "help@acme.example", logoUrl: "https://admin.acme.example/logo.png" };

describe("overCompany", () => {
  it("fills everything from the company when Corsac has set nothing", () => {
    const b = overCompany(null, company, "Acme");
    expect(b).toMatchObject({ name: "Acme", logoUrl: company.logoUrl, supportEmail: "help@acme.example" });
    expect(b?.accentFill).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("keeps Corsac's own value where it set one", () => {
    const own = { name: "Own", logoUrl: "/api/brand/logo?v=x", accentFill: "#222222", supportEmail: "me@own.example", footer: "f" };
    expect(overCompany(own, company, "Acme")).toEqual(own);
  });

  it("is untouched when Admin gave no brand", () => {
    expect(overCompany(null, null, "Acme")).toBeNull();
  });
});
