import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as asn1js from "asn1js";
import * as pkijs from "pkijs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockTsa } from "../test/mock-tsa";
import { TsaError, requestTimestamp, verifyTimestampToken } from "./tsa";

/**
 * TSP client against the in-process mock TSA (spec §12.2, timestamp
 * half): the returned TST passes all four checks — TST signature,
 * messageImprint equals the digest, TSA cert EKU id-kp-timeStamping,
 * ESSCertID (RFC 5816) — and the client never trusts a TSA blindly.
 * No external network: the mock is the only TST source.
 */

const digest = createHash("sha256").update("corsac tsp round-trip").digest();

let mock: Awaited<ReturnType<typeof startMockTsa>>;
let result: Awaited<ReturnType<typeof requestTimestamp>>;
const startedAt = Date.now();

/** A URL on a port that was just listening and is now closed. */
async function closedPortUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
  return `http://127.0.0.1:${port}/`;
}

beforeAll(async () => {
  mock = await startMockTsa();
  result = await requestTimestamp(digest, [mock.url]);
}, 30_000);

afterAll(async () => {
  await mock.close();
});

describe("requestTimestamp against the mock TSA", () => {
  it("returns a TST passing all four §12.2 checks", async () => {
    const verdict = await verifyTimestampToken(result.tst, digest);
    expect(verdict.failures).toEqual([]);
    expect(verdict.ok).toBe(true);
  });

  it("reports the TSA it used and the TSTInfo genTime", async () => {
    expect(result.tsaUrl).toBe(mock.url);
    expect(result.genTime.getTime()).toBeGreaterThanOrEqual(startedAt - 60_000);
    expect(result.genTime.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
    const verdict = await verifyTimestampToken(result.tst, digest);
    expect(verdict.genTime.getTime()).toBe(result.genTime.getTime());
  });

  it("falls back to the second TSA when the first is down", async () => {
    const dead = await closedPortUrl();
    const fallback = await requestTimestamp(digest, [dead, mock.url]);
    expect(fallback.tsaUrl).toBe(mock.url);
    expect((await verifyTimestampToken(fallback.tst, digest)).ok).toBe(true);
  });

  it("throws TsaError when every TSA is down", async () => {
    const dead1 = await closedPortUrl();
    const dead2 = await closedPortUrl();
    const err = await requestTimestamp(digest, [dead1, dead2]).then(
      () => {
        throw new Error("expected rejection");
      },
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(TsaError);
    expect((err as TsaError).url).toBe(dead2);
    expect((err as TsaError).message).toContain(dead1);
  });

  it("rejects a non-granted PKIStatus", async () => {
    const rejecting = await startMockTsa({ status: pkijs.PKIStatus.rejection });
    try {
      await expect(requestTimestamp(digest, [rejecting.url])).rejects.toThrow(TsaError);
    } finally {
      await rejecting.close();
    }
  });

  it("REJECTS a TSA whose token does not match the imprint (never trust blindly)", async () => {
    const lying = await startMockTsa({ breakImprint: true });
    try {
      await expect(requestTimestamp(digest, [lying.url])).rejects.toThrow(TsaError);
    } finally {
      await lying.close();
    }
  });

  it("throttles outbound TSA calls to >= 1s apart process-wide", async () => {
    const t0 = Date.now();
    await requestTimestamp(digest, [mock.url]);
    await requestTimestamp(digest, [mock.url]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1_000);
  }, 15_000);
});

describe("verifyTimestampToken", () => {
  it("fails the signature check on a tampered token", async () => {
    const tampered = Buffer.from(result.tst);
    tampered[tampered.length - 1]! ^= 0xff; // inside the CMS signature value
    const verdict = await verifyTimestampToken(tampered, digest);
    expect(verdict.ok).toBe(false);
    expect(verdict.failures.some((f) => f.startsWith("tst-signature"))).toBe(true);
  });

  it("fails the imprint check when the digest differs", async () => {
    const other = createHash("sha256").update("some other document").digest();
    const verdict = await verifyTimestampToken(result.tst, other);
    expect(verdict.ok).toBe(false);
    expect(verdict.failures.some((f) => f.startsWith("message-imprint"))).toBe(true);
  });

  it("reports ok=false on a breakImprint token fetched directly from the mock", async () => {
    // Bypass the client (which refuses to return such a token): speak raw
    // TSP to the broken mock and verify the token it hands back.
    const lying = await startMockTsa({ breakImprint: true });
    try {
      const req = new pkijs.TimeStampReq({
        version: 1,
        messageImprint: new pkijs.MessageImprint({
          hashAlgorithm: new pkijs.AlgorithmIdentifier({
            algorithmId: "2.16.840.1.101.3.4.2.1",
          }),
          hashedMessage: new asn1js.OctetString({ valueHex: new Uint8Array(digest).buffer }),
        }),
        certReq: true,
        nonce: new asn1js.Integer({ valueHex: new Uint8Array(randomBytes(15)).buffer }),
      });
      const res = await fetch(lying.url, {
        method: "POST",
        headers: { "Content-Type": "application/timestamp-query" },
        body: new Uint8Array(req.toSchema().toBER(false)),
      });
      expect(res.ok).toBe(true);
      const respAsn1 = asn1js.fromBER(await res.arrayBuffer());
      const resp = new pkijs.TimeStampResp({ schema: respAsn1.result });
      expect(resp.timeStampToken).toBeDefined();
      const tst = Buffer.from(resp.timeStampToken!.toSchema().toBER(false));
      const verdict = await verifyTimestampToken(tst, digest);
      expect(verdict.ok).toBe(false);
      expect(verdict.failures.some((f) => f.startsWith("message-imprint"))).toBe(true);
    } finally {
      await lying.close();
    }
  });

  it("returns ok=false with a parse failure on garbage bytes", async () => {
    const verdict = await verifyTimestampToken(Buffer.from("not a token"), digest);
    expect(verdict.ok).toBe(false);
    expect(verdict.failures.length).toBeGreaterThan(0);
  });
});

describe("SPKI trust-anchor pinning", () => {
  // The mock's real key, and a syntactically valid pin that is not it.
  const WRONG_PIN = createHash("sha256").update("not the mock TSA key").digest("base64");

  it("accepts a token from the pinned key", async () => {
    const pinned = await requestTimestamp(digest, [mock.url], { spkiPins: [mock.cert.spkiPin] });
    expect((await verifyTimestampToken(pinned.tst, digest)).ok).toBe(true);
  }, 15_000);

  it("accepts when the right pin is one of several configured", async () => {
    const pinned = await requestTimestamp(digest, [mock.url], {
      spkiPins: [WRONG_PIN, mock.cert.spkiPin],
    });
    expect(pinned.tsaUrl).toBe(mock.url);
  }, 15_000);

  it("refuses a token whose key is not pinned, and says so", async () => {
    const err = await requestTimestamp(digest, [mock.url], { spkiPins: [WRONG_PIN] }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(TsaError);
    expect((err as TsaError).message).toContain("tsa-pin");
  }, 15_000);

  it("fails over rather than throwing out: a pin miss is a per-URL failure", async () => {
    // Both URLs are the same unpinned authority, so both must be TRIED and
    // both must land in the failure list — the property that keeps a TSA
    // rotating off its pin from becoming an outage when another TSA is
    // configured behind it.
    const err = await requestTimestamp(digest, [mock.url, mock.url], {
      spkiPins: [WRONG_PIN],
    }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((err as TsaError).message.match(/tsa-pin/g)).toHaveLength(2);
  }, 20_000);

  it("does NOT apply to plain verification — foreign documents stay verifiable", async () => {
    // lib/seal/verify-upload.ts verifies third-party PDFs through this
    // entry point with no pins. If pinning leaked into the default, every
    // legitimately-timestamped document from an authority we do not use
    // would start reporting as broken evidence.
    const verdict = await verifyTimestampToken(result.tst, digest);
    expect(verdict.ok).toBe(true);
    expect(verdict.failures).toEqual([]);
  });
});

describe("the outbound guard on a TSA URL", () => {
  it("refuses a private or loopback address and never dials it", async () => {
    // The mock listens on loopback: with the test seam off, the guard must turn it away.
    const err = await requestTimestamp(digest, [mock.url, "https://10.0.0.5/tsa", "http://169.254.169.254/latest"], {
      net: { allowPrivate: false },
    }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(TsaError);
    expect((err as TsaError).message).toMatch(/not publicly routable/);
    expect((err as TsaError).message).not.toMatch(/http \d{3}/);
  });

  it("refuses a name that resolves to a private address (rebinding or an internal host)", async () => {
    const err = await requestTimestamp(digest, ["https://tsa.rebind.test/"], {
      net: { allowPrivate: false, lookup: async () => [{ address: "192.168.1.10", family: 4 }] },
    }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((err as TsaError).message).toMatch(/non-routable/);
  });
});
