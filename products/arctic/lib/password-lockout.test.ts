import { describe, expect, it } from "vitest";
import { clientIp } from "./password-lockout";

// The lockout itself is `@codefox/shared/auth/password-lockout` and is tested there.
describe("clientIp", () => {
  const h = (o: Record<string, string>) => new Headers(o);

  it("takes the hop the box's own proxy appended, not the one the client claimed", () => {
    expect(clientIp(h({ "x-forwarded-for": "9.9.9.9, 203.0.113.7" }))).toBe("203.0.113.7");
  });

  it("falls back to X-Real-IP, then a constant", () => {
    expect(clientIp(h({ "x-real-ip": "203.0.113.8" }))).toBe("203.0.113.8");
    expect(clientIp(h({}))).toBe("unknown");
  });
});
