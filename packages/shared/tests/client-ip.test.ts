import { describe, expect, it } from "vitest";
import { clientIp } from "../src/http/client-ip.ts";

const h = (o: Record<string, string>) => new Headers(o);

/**
 * The attack in both directions: a caller sending its own X-Forwarded-For to
 * pick a fresh rate-limit bucket (and a made-up audit address) per request.
 * Which entry nginx wrote depends on the vhost, so each rule is pinned to the
 * proxy it is right for.
 */
describe("clientIp", () => {
  it("first hop: nginx overwrote the header with $remote_addr, so its one value is the peer", () => {
    expect(clientIp(h({ "x-forwarded-for": "203.0.113.7" }), { hop: "first" })).toBe("203.0.113.7");
    // Corsac's evidence chain hashes exactly this value; it must not move.
    expect(clientIp(h({ "x-forwarded-for": "198.51.100.7, 10.0.0.1" }), { hop: "first" })).toBe("198.51.100.7");
    expect(clientIp(h({ "x-forwarded-for": " a , b" }), { hop: "first" })).toBe("a");
  });

  it("last hop: nginx APPENDED the peer, so a client-sent prefix is never read", () => {
    const forged = ["1.1.1.1", "2.2.2.2", "3.3.3.3"].map((f) => clientIp(h({ "x-forwarded-for": `${f}, 203.0.113.7` }), { hop: "last" }));
    expect(new Set(forged)).toEqual(new Set(["203.0.113.7"]));
    expect(clientIp(h({ "x-forwarded-for": "203.0.113.1, 10.0.0.5 , 10.0.0.9" }), { hop: "last" })).toBe("10.0.0.9");
  });

  it("X-Real-IP is read only when asked, before or after the forwarded header", () => {
    const both = h({ "x-real-ip": "203.0.113.9", "x-forwarded-for": "1.1.1.1, 203.0.113.8" });
    expect(clientIp(both, { hop: "last" })).toBe("203.0.113.8");
    expect(clientIp(both, { hop: "last", realIp: "prefer" })).toBe("203.0.113.9");
    expect(clientIp(both, { hop: "last", realIp: "fallback" })).toBe("203.0.113.8");
    expect(clientIp(h({ "x-real-ip": "203.0.113.9" }), { hop: "last", realIp: "fallback" })).toBe("203.0.113.9");
    expect(clientIp(h({ "x-real-ip": "203.0.113.9" }), { hop: "first" })).toBeUndefined();
  });

  it("nothing to read is undefined, so each product keeps its own bucket constant", () => {
    expect(clientIp(h({}), { hop: "first" })).toBeUndefined();
    expect(clientIp(h({}), { hop: "last" })).toBeUndefined();
    expect(clientIp(h({ "x-forwarded-for": "" }), { hop: "first" })).toBeUndefined();
  });

  it("takes a Request or a bare header bag", () => {
    const req = new Request("https://x.test/", { headers: { "x-forwarded-for": "203.0.113.4" } });
    expect(clientIp(req, { hop: "first" })).toBe("203.0.113.4");
    expect(clientIp({ get: () => "203.0.113.5" }, { hop: "first" })).toBe("203.0.113.5");
  });
});
