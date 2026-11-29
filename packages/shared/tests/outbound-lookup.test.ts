import { describe, expect, it } from "vitest";
import {
  hostIsPublic,
  isBlocked,
  type LookupFn,
  outboundAgentOptions,
  outboundSafeLookup,
  type ResolvedAddress,
} from "../src/net/outbound.ts";

/**
 * The undici-facing half of the outbound guard (Fennec's call pipeline and
 * brand-kit scraper). Fennec's own copy (`calls/ssrf.ts`, deleted) matched
 * ranges by string prefix and missed whole blocks; each case below is one of
 * those bypasses, now refused by the shared BlockList.
 */

const pinned =
  (answers: Record<string, string[]>): LookupFn =>
  async (host) => {
    const list = answers[host];
    if (!list) throw new Error("ENOTFOUND");
    return list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  };

function run(
  lookup: ReturnType<typeof outboundSafeLookup>,
  host: string,
  options: unknown,
): Promise<{ err: Error | null; address: string | ResolvedAddress[]; family?: number }> {
  return new Promise((resolve) =>
    lookup(host, options, (err, address, family) => resolve({ err, address, family })),
  );
}

describe("bypasses of Fennec's prefix-matching guard, now blocked", () => {
  it.each([
    ["192.0.0.170", "IETF protocol assignments, the NAT64 discovery address"],
    ["198.18.0.1", "benchmarking network, routable inside some clouds"],
    ["198.19.255.254", "benchmarking network, upper half"],
    ["240.0.0.1", "reserved class E"],
    ["255.255.255.255", "limited broadcast"],
    ["64:ff9b::a9fe:a9fe", "NAT64 wrapping of the 169.254.169.254 metadata address"],
    ["64:ff9b::7f00:1", "NAT64 wrapping of loopback"],
    ["0:0:0:0:0:0:0:1", "loopback written long-hand, which a '::1' string test misses"],
    ["::ffff:7f00:1", "v4-mapped loopback in hex, which a '::ffff:<dotted>' slice misses"],
    ["fe90::1", "link-local fe80::/10 beyond the 'fe80' prefix"],
    ["febf::1", "link-local, top of fe80::/10"],
  ])("refuses %s (%s)", (address) => {
    expect(isBlocked(address)).toBe(true);
  });
});

describe("hostIsPublic (the pre-check before any connection)", () => {
  const lookup = pinned({
    "public.example": ["93.184.216.34"],
    "rebind.example": ["93.184.216.34", "10.0.0.1"],
    "nat64.example": ["64:ff9b::a00:1"],
  });

  it("passes a public name and a public literal", async () => {
    expect(await hostIsPublic("public.example", { lookup })).toBe(true);
    expect(await hostIsPublic("1.1.1.1", { lookup })).toBe(true);
  });

  it("refuses a round-robin set hiding one private address", async () => {
    expect(await hostIsPublic("rebind.example", { lookup })).toBe(false);
  });

  it("refuses a name resolving to a NAT64-wrapped private address", async () => {
    expect(await hostIsPublic("nat64.example", { lookup })).toBe(false);
  });

  it("refuses internal names without resolving them", async () => {
    for (const host of ["localhost", "db.internal", "printer.local", "app.localhost"])
      expect(await hostIsPublic(host, { lookup })).toBe(false);
  });

  it("refuses a bracketed IPv6 metadata literal straight from URL.hostname", async () => {
    expect(await hostIsPublic(new URL("http://[::ffff:169.254.169.254]/").hostname)).toBe(false);
  });

  it("refuses an unresolvable name", async () => {
    expect(await hostIsPublic("nowhere.example", { lookup })).toBe(false);
  });
});

describe("outboundSafeLookup (rebind-safe resolution for undici)", () => {
  const lookup = outboundSafeLookup({
    lookup: pinned({ "public.example": ["93.184.216.34"], "rebind.example": ["198.18.0.9"] }),
  });

  it("returns the single form to a plain net caller", async () => {
    const r = await run(lookup, "public.example", {});
    expect(r.err).toBeNull();
    expect(r.address).toBe("93.184.216.34");
    expect(r.family).toBe(4);
  });

  it("returns the ARRAY form undici asks for with { all: true }", async () => {
    // Returning the single form here is what once broke every audio fetch
    // in Fennec ("Invalid IP address: undefined").
    const r = await run(lookup, "public.example", { all: true });
    expect(r.err).toBeNull();
    expect(r.address).toEqual([{ address: "93.184.216.34", family: 4 }]);
  });

  it("refuses a name that answers private at connect time (DNS rebinding)", async () => {
    const r = await run(lookup, "rebind.example", { all: true });
    expect(r.err?.message).toMatch(/blocked private host/);
  });

  it("refuses a name that does not resolve", async () => {
    const r = await run(lookup, "nowhere.example", {});
    expect(r.err).toBeTruthy();
  });

  it("refuses localhost through the real resolver", async () => {
    const r = await run(outboundSafeLookup(), "localhost", {});
    expect(r.err).toBeTruthy();
  });

  it("builds agent options carrying the guard and the body cap", () => {
    const opts = outboundAgentOptions({ maxResponseSize: 1024 });
    expect(opts.maxResponseSize).toBe(1024);
    expect(typeof opts.connect.lookup).toBe("function");
  });
});
