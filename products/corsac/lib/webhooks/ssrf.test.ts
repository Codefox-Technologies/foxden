import { describe, expect, it } from "vitest";
import { parsePrivateTargets } from "@codefox/shared/net/outbound.ts";
import { assertDeliverableUrl, type LookupFn, privateTargetsFromEnv, resolveDeliverableUrl, SsrfError } from "./service";

/**
 * The guard itself is tested in packages/shared; this is Corsac's policy over it. dns.promises.lookup is never
 * hit here.
 */

const resolvesTo = (...addrs: Array<{ address: string; family: number }>): LookupFn =>
  async () => addrs;

const neverCalled: LookupFn = async (hostname) => {
  throw new Error(`unexpected DNS lookup for ${hostname}`);
};

describe("Corsac's webhook URL policy", () => {
  it("allows an explicit port and a single-label host over https", async () => {
    await expect(
      assertDeliverableUrl("https://hooks.example:8443/x", resolvesTo({ address: "203.0.113.10", family: 4 })),
    ).resolves.toBeUndefined();
    await expect(
      assertDeliverableUrl("https://intranet/x", resolvesTo({ address: "203.0.113.10", family: 4 })),
    ).resolves.toBeUndefined();
  });

  it("refuses plain http to a public address: a delivery carries signers' names and addresses", async () => {
    await expect(
      assertDeliverableUrl("http://hooks.example/x", resolvesTo({ address: "203.0.113.10", family: 4 })),
    ).rejects.toThrow(new SsrfError("webhook URLs must be https"));
    await expect(assertDeliverableUrl("http://203.0.113.10/hook", neverCalled)).rejects.toThrow(SsrfError);
  });

  it("refuses a private host as an SsrfError — the class lib/api/errors.ts maps to 422", async () => {
    await expect(assertDeliverableUrl("http://127.0.0.1/x", neverCalled)).rejects.toThrow(SsrfError);
    await expect(
      assertDeliverableUrl("https://hooks.example/x", resolvesTo({ address: "192.168.7.7", family: 4 })),
    ).rejects.toThrow(SsrfError);
    await expect(assertDeliverableUrl("ftp://example.com/x", neverCalled)).rejects.toThrow(
      new SsrfError("webhook URLs must be https"),
    );
  });

  it("returns the vetted addresses — the exact set delivery must dial", async () => {
    await expect(resolveDeliverableUrl("https://203.0.113.10/hook", neverCalled)).resolves.toEqual([
      { address: "203.0.113.10", family: 4 },
    ]);
    await expect(
      resolveDeliverableUrl(
        "https://hooks.example/x",
        resolvesTo({ address: "203.0.113.10", family: 4 }, { address: "2606:4700::1", family: 6 }),
      ),
    ).resolves.toEqual([
      { address: "203.0.113.10", family: 4 },
      { address: "2606:4700::1", family: 6 },
    ]);
  });

  it("reaches a private host only when the operator named it (SUITE_EVENTS_PRIVATE_TARGETS)", async () => {
    const named = parsePrivateTargets("library.office.test 10.0.0.0/24").targets!;
    const office = resolvesTo({ address: "10.0.0.7", family: 4 });
    await expect(resolveDeliverableUrl("https://library.office.test/api/hooks/corsac", office, named)).resolves.toEqual([
      { address: "10.0.0.7", family: 4 },
    ]);
    await expect(
      assertDeliverableUrl("https://other.office.test/x", resolvesTo({ address: "192.168.7.7", family: 4 }), named),
    ).rejects.toThrow(SsrfError);
    await expect(assertDeliverableUrl("https://library.office.test/x", office)).rejects.toThrow(SsrfError);
    await expect(assertDeliverableUrl("http://library.office.test/x", office, named)).resolves.toBeUndefined();
  });

  it("reaches Fennec's activity webhook on a private address: the server's own setting names it", async () => {
    const box = resolvesTo({ address: "172.17.0.1", family: 4 });
    const url = "https://crm.box.test/api/webhooks/corsac/activity";
    const named = privateTargetsFromEnv({ FENNEC_ACTIVITY_WEBHOOK_URL: url });
    await expect(resolveDeliverableUrl(url, box, named)).resolves.toEqual([{ address: "172.17.0.1", family: 4 }]);
    await expect(assertDeliverableUrl("https://other.box.test/x", box, named)).rejects.toThrow(SsrfError);
    expect(privateTargetsFromEnv({})).toBeUndefined();
  });

  it("reaches Library's webhook on a private address: LIBRARY_ORIGIN (or the apex) names its host", async () => {
    const box = resolvesTo({ address: "172.17.0.1", family: 4 });
    const url = "https://library.foxden.test/api/webhooks/corsac";
    for (const env of [{ LIBRARY_ORIGIN: "https://library.foxden.test" }, { CODEFOX_APEX: "foxden.test" }]) {
      const named = privateTargetsFromEnv(env);
      await expect(resolveDeliverableUrl(url, box, named)).resolves.toEqual([{ address: "172.17.0.1", family: 4 }]);
      await expect(assertDeliverableUrl("https://sign.foxden.test/x", box, named)).rejects.toThrow(SsrfError);
    }
  });
});
