import { describe, expect, it } from "vitest";
import { clientIp } from "./client-ip";

const h = (init: Record<string, string>) => new Headers(init);

describe("clientIp", () => {
  it("ignores CF-Connecting-IP — nothing sits in front to set it truthfully", () => {
    // With no Cloudflare, nginx forwards whatever the client sends, so
    // honouring this header would hand the rate-limit key to the caller.
    expect(
      clientIp(h({ "cf-connecting-ip": "9.9.9.9", "x-forwarded-for": "1.1.1.1, 2.2.2.2" })),
    ).toBe("2.2.2.2");
  });

  it("uses the right-most XFF hop, not the client-controlled left-most", () => {
    expect(clientIp(h({ "x-forwarded-for": "1.1.1.1, 2.2.2.2, 3.3.3.3" }))).toBe("3.3.3.3");
  });

  it("resists bucket-rotation: forged hops never displace the proxy's entry", () => {
    // What the live bypass looked like — a caller sending its own XFF. nginx
    // appends the real address, so the right-most entry stays constant no
    // matter what the caller prepends.
    const forged = ["1.2.3.4", "5.6.7.8", "9.10.11.12"];
    const keys = forged.map((f) => clientIp(h({ "x-forwarded-for": `${f}, 203.0.113.7` })));
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBe("203.0.113.7");
  });

  it("falls back to 'local' with no proxy headers", () => {
    expect(clientIp(h({}))).toBe("local");
  });
});
