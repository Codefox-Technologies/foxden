import { describe, expect, it } from "vitest";
import { HSTS_VALUE, baseSecurityHeaders, securityHeaderMap } from "../src/http/security-headers.mjs";

const get = (h: { key: string; value: string }[], key: string) => h.find((x) => x.key === key)?.value;

describe("baseSecurityHeaders", () => {
  it("defaults to the full baseline, unframeable", () => {
    const h = baseSecurityHeaders();
    expect(get(h, "Strict-Transport-Security")).toBe(HSTS_VALUE);
    expect(HSTS_VALUE).toBe("max-age=63072000; includeSubDomains; preload");
    expect(get(h, "X-Content-Type-Options")).toBe("nosniff");
    expect(get(h, "Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(get(h, "Permissions-Policy")).toBe("camera=(), microphone=(), geolocation=()");
    expect(get(h, "X-Frame-Options")).toBe("DENY");
    expect(get(h, "Content-Security-Policy")).toBe("frame-ancestors 'none'");
  });

  it("sameorigin frames itself only", () => {
    const h = baseSecurityHeaders({ framing: "sameorigin" });
    expect(get(h, "X-Frame-Options")).toBe("SAMEORIGIN");
    expect(get(h, "Content-Security-Policy")).toBe("frame-ancestors 'self'");
  });

  it("an allow list sends the CSP alone, since X-Frame-Options would veto it", () => {
    const h = baseSecurityHeaders({ framing: { allow: ["https://a.example.com", "http://localhost:3000"] } });
    expect(get(h, "Content-Security-Policy")).toBe("frame-ancestors https://a.example.com http://localhost:3000");
    expect(get(h, "X-Frame-Options")).toBeUndefined();
  });

  it("never emits a wildcard or an empty list: invalid and empty allow lists deny", () => {
    for (const allow of [[], ["*"], ["*.example.com", "javascript:alert(1)", "https://a.com; script-src *"]]) {
      const h = baseSecurityHeaders({ framing: { allow } });
      expect(get(h, "Content-Security-Policy")).toBe("frame-ancestors 'none'");
      expect(get(h, "X-Frame-Options")).toBe("DENY");
    }
    const mixed = baseSecurityHeaders({ framing: { allow: ["*", "https://ok.example.com"] } });
    expect(get(mixed, "Content-Security-Policy")).toBe("frame-ancestors https://ok.example.com");
  });

  it("leave sends no framing header and no CSP, but keeps the rest", () => {
    const h = baseSecurityHeaders({ framing: "leave" });
    expect(get(h, "X-Frame-Options")).toBeUndefined();
    expect(get(h, "Content-Security-Policy")).toBeUndefined();
    expect(get(h, "X-Content-Type-Options")).toBe("nosniff");
    expect(get(h, "Strict-Transport-Security")).toBe(HSTS_VALUE);
  });

  it("permissions name only the devices a product really uses", () => {
    expect(get(baseSecurityHeaders({ permissions: { microphone: true } }), "Permissions-Policy")).toBe(
      "camera=(), microphone=(self), geolocation=()",
    );
    expect(get(baseSecurityHeaders({ permissions: { camera: true, geolocation: true } }), "Permissions-Policy")).toBe(
      "camera=(self), microphone=(), geolocation=(self)",
    );
  });

  it("referrer and hsts are options", () => {
    const h = baseSecurityHeaders({ referrer: "no-referrer", hsts: false });
    expect(get(h, "Referrer-Policy")).toBe("no-referrer");
    expect(get(h, "Strict-Transport-Security")).toBeUndefined();
  });

  it("hardenedCsp is Fennec's and Admin's CSP, byte for byte", () => {
    expect(get(baseSecurityHeaders({ hardenedCsp: true }), "Content-Security-Policy")).toBe(
      "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests",
    );
    expect(get(baseSecurityHeaders({ framing: "sameorigin", hardenedCsp: true }), "Content-Security-Policy")).toBe(
      "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests",
    );
    expect(get(baseSecurityHeaders({ framing: "leave", hardenedCsp: true }), "Content-Security-Policy")).toBe(
      "base-uri 'self'; object-src 'none'; upgrade-insecure-requests",
    );
  });

  it("securityHeaderMap is the same set keyed by name", () => {
    const opts = { framing: "sameorigin", referrer: "no-referrer" } as const;
    expect(securityHeaderMap(opts)).toEqual(Object.fromEntries(baseSecurityHeaders(opts).map((h) => [h.key, h.value])));
  });
});
