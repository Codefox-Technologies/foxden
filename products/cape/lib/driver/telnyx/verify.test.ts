import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TOLERANCE_SECONDS, verifyTelnyxSignature } from "./verify";

/**
 * Telnyx Ed25519 webhook signatures (slice 1, DR G6). The scheme is the one
 * Telnyx's own SDK implements (npm `telnyx` 7.24.0 `lib/webhooks.ts`) and the
 * OpenAPI spec documents on every TeXML callback: `telnyx-signature-ed25519`
 * is base64 of an Ed25519 signature over `${telnyx-timestamp}|${raw body}`,
 * the timestamp is Unix seconds, the window is 5 minutes, the public key is
 * the account's, 32 raw bytes in base64. Telnyx publishes no worked example
 * (no fixed key/body/signature triple), so every fixture here is signed with
 * a key pair made in the test.
 */
function keyPair(): { privateKey: KeyObject; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const x = publicKey.export({ format: "jwk" }).x!;
  return { privateKey, publicKey: Buffer.from(x, "base64url").toString("base64") };
}
const signed = (privateKey: KeyObject, timestamp: string, body: Uint8Array) =>
  sign(null, Buffer.concat([Buffer.from(`${timestamp}|`), body]), privateKey).toString("base64");

const NOW = Date.UTC(2026, 8, 29, 12, 0, 0);
const TS = String(NOW / 1000);
// From docs, unconfirmed on a real call: the TeXML call-completed callback's documented fields, form-encoded.
const BODY = Buffer.from("AccountSid=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee&CallSid=v3%3A9X2vxPDFY2RHSJ1EdMS0RHRksMTg7ldNxdjWbVr9zBjbGjGsSe-aiQ&CallStatus=completed&SequenceNumber=3");
const { privateKey, publicKey } = keyPair();

function check(over: Partial<Parameters<typeof verifyTelnyxSignature>[0]> = {}) {
  return verifyTelnyxSignature({ publicKey, signature: signed(privateKey, TS, BODY), timestamp: TS, rawBody: BODY, nowMs: NOW, ...over });
}

describe("verifyTelnyxSignature", () => {
  it("accepts a genuine signature over timestamp|raw body", () => {
    expect(check()).toEqual({ valid: true, keyUsed: "current" });
  });
  it("covers the exact bytes, including ones that are not UTF-8", () => {
    const raw = Buffer.from([0x41, 0x3d, 0xff, 0xfe]);
    expect(check({ rawBody: raw, signature: signed(privateKey, TS, raw) })).toEqual({ valid: true, keyUsed: "current" });
  });
  it("refuses a tampered body", () => {
    expect(check({ rawBody: Buffer.from(BODY.toString().replace("completed", "busy")) })).toEqual({ valid: false, reason: "bad_signature" });
    expect(check({ rawBody: Buffer.concat([BODY, Buffer.from("&CallStatus=busy")]) })).toEqual({ valid: false, reason: "bad_signature" });
  });
  it("refuses a tampered timestamp, even one inside the window", () => {
    expect(check({ timestamp: String(Number(TS) - 1) })).toEqual({ valid: false, reason: "bad_signature" });
  });
  it("refuses a stale or future timestamp, however well signed; the edge of the window is inside it", () => {
    const at = (offset: number) => { const t = String(Number(TS) + offset); return check({ timestamp: t, signature: signed(privateKey, t, BODY) }); };
    expect(at(-TOLERANCE_SECONDS)).toEqual({ valid: true, keyUsed: "current" });
    expect(at(TOLERANCE_SECONDS)).toEqual({ valid: true, keyUsed: "current" });
    expect(at(-TOLERANCE_SECONDS - 1)).toEqual({ valid: false, reason: "stale_timestamp" });
    expect(at(TOLERANCE_SECONDS + 1)).toEqual({ valid: false, reason: "future_timestamp" });
  });
  it.each(["", "12.5", "-1", "1e9", " 1759147200", "0x68dab2c0", "99999999999999999999"])("refuses a malformed timestamp %j", timestamp => {
    expect(check({ timestamp }).valid).toBe(false);
  });
  it("refuses missing headers", () => {
    expect(check({ signature: null })).toEqual({ valid: false, reason: "no_signature" });
    expect(check({ timestamp: null })).toEqual({ valid: false, reason: "no_timestamp" });
  });
  it("refuses a duplicated header (Fetch joins repeats with a comma), even when one copy is genuine", () => {
    const genuine = signed(privateKey, TS, BODY);
    expect(check({ signature: `${genuine}, ${genuine}` })).toEqual({ valid: false, reason: "duplicate_header" });
    expect(check({ timestamp: `${TS}, ${TS}` })).toEqual({ valid: false, reason: "duplicate_header" });
  });
  it("refuses a malformed signature: not base64, or not 64 bytes", () => {
    expect(check({ signature: "not base64!" })).toEqual({ valid: false, reason: "malformed_signature" });
    expect(check({ signature: Buffer.alloc(63).toString("base64") })).toEqual({ valid: false, reason: "malformed_signature" });
    expect(check({ signature: Buffer.alloc(64).toString("base64") })).toEqual({ valid: false, reason: "bad_signature" });
  });
  it("refuses under the wrong key", () => {
    expect(check({ publicKey: keyPair().publicKey })).toEqual({ valid: false, reason: "bad_signature" });
  });
  it("refuses, never throws, under a malformed or absent key", () => {
    expect(check({ publicKey: null })).toEqual({ valid: false, reason: "no_credentials" });
    expect(check({ publicKey: "not-a-key" })).toEqual({ valid: false, reason: "bad_key" });
    expect(check({ publicKey: Buffer.alloc(31).toString("base64") })).toEqual({ valid: false, reason: "bad_key" });
    expect(check({ publicKey: Buffer.alloc(33).toString("base64") })).toEqual({ valid: false, reason: "bad_key" });
  });
});
