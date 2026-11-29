import { describe, expect, it } from "vitest";
import { assertPublicFormsAllowed, PublicFormsOff, publicFormsOff } from "./public-forms";

describe("PAMPAS_PUBLIC_FORMS", () => {
  it("is on when unset or any other value", () => {
    for (const v of [undefined, "", "on", "false", "0"]) {
      expect(publicFormsOff({ PAMPAS_PUBLIC_FORMS: v })).toBe(false);
      expect(() => assertPublicFormsAllowed({ type: "user", id: "u" }, { PAMPAS_PUBLIC_FORMS: v })).not.toThrow();
    }
  });

  it("refuses a user, key or MCP publish when off (trimmed, any case)", () => {
    for (const type of ["user", "apiKey", "mcp"] as const) {
      expect(() => assertPublicFormsAllowed({ type }, { PAMPAS_PUBLIC_FORMS: " OFF " })).toThrow(PublicFormsOff);
    }
  });

  it("leaves the operator's own provisioning alone", () => {
    expect(() => assertPublicFormsAllowed({ type: "system" }, { PAMPAS_PUBLIC_FORMS: "off" })).not.toThrow();
  });
});
