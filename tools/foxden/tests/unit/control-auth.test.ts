/**
 * The control service's door: a request is the key holder's only when its time is fresh, its nonce is new and its
 * signature is the HMAC the contract spells out. The vector below is computed by hand from that spelling, so a
 * change to what is signed fails here before it fails against Admin's client.
 */
import { describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { NonceMemory, sign, signingString, verifyRequest } from "../../src/control/auth.ts";
import type { ControlRequest } from "../../src/control/contract.ts";

const KEY = "a".repeat(64);
const NOW = 1_800_000_000_000;
const NONCE = "0123456789abcdef0123456789abcdef";

function request(over: Partial<{ method: string; path: string; body: string; time: string; nonce: string; signature: string; key: string }> = {}): ControlRequest {
  const method = over.method ?? "POST";
  const path = over.path ?? "/v1/ops/restart";
  const body = over.body ?? '{"params":{"product":"fennec"}}';
  const time = over.time ?? String(NOW / 1000);
  const nonce = over.nonce ?? NONCE;
  const signature = over.signature ?? sign(over.key ?? KEY, method, path, time, nonce, body);
  return { method, path, body, headers: { "x-foxden-time": time, "x-foxden-nonce": nonce, "x-foxden-signature": signature } };
}

describe("what is signed", () => {
  test("METHOD, PATH with its query, TIME, NONCE and the body's SHA-256, one a line", () => {
    const body = '{"params":{}}';
    const hash = createHash("sha256").update(body).digest("hex");
    expect(signingString("post", "/v1/read/config?product=fennec", "1800000000", NONCE, body)).toBe(`POST\n/v1/read/config?product=fennec\n1800000000\n${NONCE}\n${hash}`);
  });

  test("an empty body hashes the empty string, and the key is the file's characters, not their decoded bytes", () => {
    const empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    expect(signingString("GET", "/v1/info", "1", NONCE, "")).toBe(`GET\n/v1/info\n1\n${NONCE}\n${empty}`);
    const byHand = createHmac("sha256", Buffer.from(KEY, "utf8")).update(`GET\n/v1/info\n1\n${NONCE}\n${empty}`).digest("hex");
    expect(sign(KEY, "GET", "/v1/info", "1", NONCE, "")).toBe(byHand);
    expect(sign(KEY, "GET", "/v1/info", "1", NONCE, "")).not.toBe(createHmac("sha256", Buffer.from(KEY, "hex")).update(`GET\n/v1/info\n1\n${NONCE}\n${empty}`).digest("hex"));
  });
});

describe("who is let in", () => {
  test("a fresh, signed request, once", () => {
    const nonces = new NonceMemory();
    expect(verifyRequest(KEY, request(), nonces, NOW)).toBeNull();
    expect(verifyRequest(KEY, request(), nonces, NOW)).toBe("replay");
  });

  test("a clock a minute off is let in; a second more is not, either way", () => {
    for (const offset of [60, -60]) expect(verifyRequest(KEY, request({ time: String(NOW / 1000 + offset) }), new NonceMemory(), NOW)).toBeNull();
    for (const offset of [61, -61]) expect(verifyRequest(KEY, request({ time: String(NOW / 1000 + offset) }), new NonceMemory(), NOW)).toBe("time");
  });

  test("a nonce is remembered for two minutes, then forgotten", () => {
    const nonces = new NonceMemory();
    expect(verifyRequest(KEY, request(), nonces, NOW)).toBeNull();
    // 59 seconds on, the same nonce under a fresh time is still a replay.
    const later = NOW + 59_000;
    expect(verifyRequest(KEY, request({ time: String(later / 1000) }), nonces, later)).toBe("replay");
    const gone = NOW + 121_000;
    expect(verifyRequest(KEY, request({ time: String(gone / 1000) }), nonces, gone)).toBeNull();
    expect(nonces.size).toBe(1);
  });

  test("another key, a changed body, path or method: the signature differs", () => {
    expect(verifyRequest(KEY, request({ key: "b".repeat(64) }), new NonceMemory(), NOW)).toBe("signature");
    const signed = request();
    expect(verifyRequest(KEY, { ...signed, body: '{"params":{"product":"corsac"}}' }, new NonceMemory(), NOW)).toBe("signature");
    expect(verifyRequest(KEY, { ...signed, path: "/v1/ops/update" }, new NonceMemory(), NOW)).toBe("signature");
    expect(verifyRequest(KEY, { ...signed, method: "GET" }, new NonceMemory(), NOW)).toBe("signature");
  });

  test("a wrong signature does not use the nonce up: the real request still gets in", () => {
    const nonces = new NonceMemory();
    expect(verifyRequest(KEY, request({ signature: "0".repeat(64) }), nonces, NOW)).toBe("signature");
    expect(nonces.size).toBe(0);
    expect(verifyRequest(KEY, request(), nonces, NOW)).toBeNull();
  });

  test("a missing or misshapen header is refused before anything is computed", () => {
    const good = request();
    for (const name of ["x-foxden-time", "x-foxden-nonce", "x-foxden-signature"]) {
      expect(verifyRequest(KEY, { ...good, headers: { ...good.headers, [name]: undefined } }, new NonceMemory(), NOW)).toBe("headers");
    }
    // A nonce under 16 bytes, an uppercase signature, a time that is not a number.
    expect(verifyRequest(KEY, request({ nonce: "abcd" }), new NonceMemory(), NOW)).toBe("headers");
    expect(verifyRequest(KEY, request({ signature: "A".repeat(64) }), new NonceMemory(), NOW)).toBe("headers");
    expect(verifyRequest(KEY, request({ time: "soon" }), new NonceMemory(), NOW)).toBe("headers");
  });
});
