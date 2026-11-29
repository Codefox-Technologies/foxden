import { beforeEach, describe, expect, it, vi } from "vitest";
import { assertOutboundUrl, type LookupFn, OutboundBlockedError, resolveOutboundUrl } from "./outbound";

/**
 * Pampas' slice of the suite outbound guard. The guard itself — the private
 * ranges, the resolve-then-pin contract, DNS rebinding, NAT64, redirects,
 * the response cap — is `@codefox/shared/net/outbound.ts`, tested in
 * `packages/shared/tests/outbound-guard.test.ts`. What is Pampas', and only
 * Pampas', is the policy this module builds from the environment: https-only
 * and default-port-only in production, the single-label /.internal /.local
 * /.localhost refusals in every environment, and the OUTBOUND_ALLOW_PRIVATE
 * e2e seam that bypasses all of them. dns.promises.lookup is never hit here.
 */

// env() is memoised against process.env; unit tests inject a mutable fake instead.
const fake = vi.hoisted(() => ({}) as Record<string, string | undefined>);
vi.mock("@/lib/config/env", () => ({ env: () => fake }));

const resolvesTo = (...addrs: Array<{ address: string; family: number }>): LookupFn =>
  async () => addrs;

const neverCalled: LookupFn = async (hostname) => {
  throw new Error(`unexpected DNS lookup for ${hostname}`);
};

const publicLookup = resolvesTo({ address: "203.0.113.10", family: 4 });

beforeEach(() => {
  for (const k of Object.keys(fake)) delete fake[k];
});

describe("Pampas' outbound URL policy", () => {
  it("refuses non-public hostname shapes in every environment, without calling lookup", async () => {
    for (const host of ["db", "internal-api", "foo.internal", "printer.local", "x.localhost", "localhost"])
      await expect(resolveOutboundUrl(`http://${host}/x`, neverCalled), host).rejects.toThrow(
        OutboundBlockedError,
      );
  });

  it("allows http and an explicit port outside production", async () => {
    await expect(resolveOutboundUrl("http://hooks.example.com:8080/x", publicLookup)).resolves.toEqual([
      { address: "203.0.113.10", family: 4 },
    ]);
  });

  describe("in production", () => {
    beforeEach(() => {
      fake.NODE_ENV = "production";
    });

    it("refuses plain http", async () => {
      await expect(resolveOutboundUrl("http://hooks.example.com/x", neverCalled)).rejects.toThrow(
        OutboundBlockedError,
      );
    });

    it("refuses an explicit port", async () => {
      await expect(resolveOutboundUrl("https://hooks.example.com:8443/x", neverCalled)).rejects.toThrow(
        OutboundBlockedError,
      );
    });

    it("accepts default-port https", async () => {
      await expect(resolveOutboundUrl("https://hooks.example.com/x", publicLookup)).resolves.toEqual([
        { address: "203.0.113.10", family: 4 },
      ]);
    });
  });

  it("blocks multicast, which Corsac's policy does not", async () => {
    await expect(resolveOutboundUrl("http://224.0.0.251/x", neverCalled)).rejects.toThrow(
      OutboundBlockedError,
    );
    await expect(resolveOutboundUrl("http://[ff02::1]/x", neverCalled)).rejects.toThrow(
      OutboundBlockedError,
    );
  });

  it("OUTBOUND_ALLOW_PRIVATE opens only on \"1\", never on \"0\" or \"false\"", async () => {
    for (const value of ["0", "false", ""]) {
      fake.OUTBOUND_ALLOW_PRIVATE = value;
      await expect(resolveOutboundUrl("http://127.0.0.1:1/x", neverCalled)).rejects.toThrow(OutboundBlockedError);
    }
  });

  it("OUTBOUND_ALLOW_PRIVATE bypasses every refusal (test seam)", async () => {
    fake.OUTBOUND_ALLOW_PRIVATE = "1";
    await expect(resolveOutboundUrl("http://127.0.0.1:1/x", neverCalled)).resolves.toEqual([
      { address: "127.0.0.1", family: 4 },
    ]);
    fake.NODE_ENV = "production"; // even the https/port rules yield to the seam
    await expect(resolveOutboundUrl("http://127.0.0.1:1/x", neverCalled)).resolves.toEqual([
      { address: "127.0.0.1", family: 4 },
    ]);
  });
});

describe("private hosts this server names", () => {
  const lan = resolvesTo({ address: "10.0.0.5", family: 4 });

  it("reaches FENNEC_ORIGIN's host on a private address, plain http too, in production", async () => {
    fake.NODE_ENV = "production";
    await expect(resolveOutboundUrl("https://crm.foxden.test/api/webhooks/website", lan)).rejects.toThrow(
      "non-routable address: crm.foxden.test",
    );
    fake.FENNEC_ORIGIN = "https://crm.foxden.test";
    await expect(resolveOutboundUrl("https://crm.foxden.test/api/webhooks/website", lan)).resolves.toEqual([
      { address: "10.0.0.5", family: 4 },
    ]);
  });

  it("keeps the guard for every other host", async () => {
    fake.FENNEC_ORIGIN = "https://crm.foxden.test";
    await expect(resolveOutboundUrl("https://forms.foxden.test/x", lan)).rejects.toThrow(OutboundBlockedError);
    await expect(resolveOutboundUrl("http://127.0.0.1/x", neverCalled)).rejects.toThrow(OutboundBlockedError);
    await expect(resolveOutboundUrl("http://169.254.169.254/x", neverCalled)).rejects.toThrow(OutboundBlockedError);
  });

  it("reaches what SUITE_EVENTS_PRIVATE_TARGETS names, and never link-local", async () => {
    fake.SUITE_EVENTS_PRIVATE_TARGETS = "hooks.office.test, 192.168.10.0/24";
    await expect(resolveOutboundUrl("https://hooks.office.test/x", lan)).resolves.toEqual([{ address: "10.0.0.5", family: 4 }]);
    await expect(resolveOutboundUrl("http://192.168.10.7/x", neverCalled)).resolves.toEqual([{ address: "192.168.10.7", family: 4 }]);
    await expect(resolveOutboundUrl("http://192.168.11.7/x", neverCalled)).rejects.toThrow(OutboundBlockedError);
  });
});

describe("assertOutboundUrl", () => {
  it("passes and refuses like resolveOutboundUrl", async () => {
    await expect(assertOutboundUrl("http://hooks.example.com/x", publicLookup)).resolves.toBeUndefined();
    await expect(assertOutboundUrl("http://127.0.0.1/x", neverCalled)).rejects.toThrow(
      OutboundBlockedError,
    );
  });
});
