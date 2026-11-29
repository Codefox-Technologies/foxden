import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hmacHex, signBody, verifyHmacHex } from "../src/contracts/hmac.ts";

const secret = "s3cret";
const body = '{"a":1}';
const hex = createHmac("sha256", secret).update(body).digest("hex");
const NOW = new Date("2026-11-05T12:00:00Z");
const ts = String(Math.floor(NOW.getTime() / 1000));
const tsHex = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");

describe("verifyHmacHex", () => {
  it("is the hex the hand-rolled verifiers computed", () => {
    expect(hmacHex(secret, body)).toBe(hex);
    expect(signBody(body, secret)).toBe(`sha256=${hex}`);
    expect(verifyHmacHex({ secret, body, header: hex })).toBe(true);
    expect(verifyHmacHex({ secret, body, header: `sha256=${hex}`, prefix: "sha256=" })).toBe(true);
    expect(verifyHmacHex({ secret, body: Buffer.from(body), header: hex })).toBe(true);
  });

  it("a required prefix is required; an optional one may be left off", () => {
    expect(verifyHmacHex({ secret, body, header: hex, prefix: "sha256=" })).toBe(false);
    expect(verifyHmacHex({ secret, body, header: hex, prefix: "sha256=", prefixOptional: true })).toBe(true);
  });

  it("attack: a tampered body, another secret, an empty or wrong-length header are false, never a throw", () => {
    for (const header of [null, undefined, "", "sha256=", hex.slice(0, 10), hex + "00", "zz"]) {
      expect(() => verifyHmacHex({ secret, body, header, prefix: "sha256=", prefixOptional: true })).not.toThrow();
      expect(verifyHmacHex({ secret, body, header, prefix: "sha256=", prefixOptional: true })).toBe(false);
    }
    expect(verifyHmacHex({ secret, body: '{"a":2}', header: hex })).toBe(false);
    expect(verifyHmacHex({ secret: "other", body, header: hex })).toBe(false);
  });

  describe("timestampWindow", () => {
    const opts = { secret, body, header: tsHex, timestampWindow: { timestamp: ts, now: NOW } };
    it("accepts a fresh signed timestamp", () => expect(verifyHmacHex(opts)).toBe(true));
    it("attack: replay outside the window is refused", () => {
      expect(verifyHmacHex({ ...opts, timestampWindow: { timestamp: ts, now: new Date(NOW.getTime() + 301_000) } })).toBe(false);
      expect(verifyHmacHex({ ...opts, timestampWindow: { timestamp: ts, now: new Date(NOW.getTime() - 301_000) } })).toBe(false);
    });
    it("attack: a header signed over the body alone does not pass as timestamped (and the timestamp cannot be swapped)", () => {
      expect(verifyHmacHex({ ...opts, header: hex })).toBe(false);
      const fresh = String(Number(ts) + 10);
      expect(verifyHmacHex({ ...opts, timestampWindow: { timestamp: fresh, now: NOW } })).toBe(false);
    });
    it("attack: a missing or non-numeric timestamp is refused", () => {
      for (const timestamp of [null, undefined, "", "1e9", "-5", "12.5"]) {
        expect(verifyHmacHex({ ...opts, timestampWindow: { timestamp, now: NOW } })).toBe(false);
      }
    });
  });
});
