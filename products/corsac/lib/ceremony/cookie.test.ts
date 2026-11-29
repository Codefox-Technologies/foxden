import { describe, expect, it } from "vitest";
import { ceremonyCookie } from "./http";

describe("ceremonyCookie", () => {
  it("standalone: HttpOnly, Secure, SameSite=Lax, not partitioned (unchanged behaviour)", () => {
    const c = ceremonyCookie("cer_x", { secure: true, embedded: false });
    expect(c).toContain("HttpOnly");
    expect(c).toContain("Secure");
    expect(c).toContain("SameSite=Lax");
    expect(c).not.toContain("Partitioned");
  });

  it("embedded over https: SameSite=None; Secure; Partitioned, still HttpOnly", () => {
    const c = ceremonyCookie("cer_x", { secure: true, embedded: true });
    expect(c).toContain("SameSite=None");
    expect(c).toContain("Secure");
    expect(c).toContain("Partitioned");
    expect(c).toContain("HttpOnly");
  });

  it("embedded over plain http stays Lax: SameSite=None without Secure is rejected by browsers", () => {
    const c = ceremonyCookie("cer_x", { secure: false, embedded: true });
    expect(c).toContain("SameSite=Lax");
    expect(c).not.toContain("None");
    expect(c).not.toContain("Secure");
  });
});
