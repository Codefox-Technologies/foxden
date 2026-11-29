import { describe, expect, it } from "vitest";
import { svixSignature, verifySvixSignature } from "../src/contracts/svix.ts";

const secret = "whsec_" + Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const id = "msg_2abc";
const ts = "1700000000";
const nowMs = 1_700_000_000_000; // == ts, inside the window
const body = '{"type":"email.delivered","data":{"id":"re_1"}}';

const header = (sig: string) => ({ id, timestamp: ts, signatures: `v1,${sig}` });
const sign = () => svixSignature(id, ts, body, secret);

describe("verifySvixSignature", () => {
  it("accepts a correctly signed payload", () => {
    expect(verifySvixSignature(header(sign()), body, secret, nowMs)).toBe(true);
  });

  it("accepts when the correct signature is one of several", () => {
    const headers = { id, timestamp: ts, signatures: `v1,bogus v1,${sign()}` };
    expect(verifySvixSignature(headers, body, secret, nowMs)).toBe(true);
  });

  it("pins the signed content — `${id}.${timestamp}.${body}` under the base64-decoded key", () => {
    expect(sign()).toBe("fHWzEJH5ul+d1wWVEvwBfK2JFneg255z+zcA6zVAHrM=");
  });

  it("rejects missing headers", () => {
    expect(verifySvixSignature({ id: null, timestamp: ts, signatures: "v1,x" }, body, secret, nowMs)).toBe(false);
    expect(verifySvixSignature({ id, timestamp: null, signatures: "v1,x" }, body, secret, nowMs)).toBe(false);
    expect(verifySvixSignature({ id, timestamp: ts, signatures: null }, body, secret, nowMs)).toBe(false);
  });
});

/**
 * ATTACK: signature forgery. An attacker POSTs a body of their choosing to a
 * public webhook endpoint — a bounce that blocks a real address, a "delivered"
 * that becomes evidence — with a made-up or captured-from-elsewhere signature.
 */
describe("attack: signature forgery", () => {
  it("rejects a body edited after signing (the signature covers the raw body)", () => {
    expect(verifySvixSignature(header(sign()), body + "x", secret, nowMs)).toBe(false);
  });

  it("rejects a signature made with another secret", () => {
    const other = "whsec_" + Buffer.from("ffffffffffffffffffffffffffffffff").toString("base64");
    expect(verifySvixSignature(header(sign()), body, other, nowMs)).toBe(false);
  });

  it("rejects a valid signature moved onto another message id (the id is signed)", () => {
    const stolen = svixSignature("msg_other", ts, body, secret);
    expect(verifySvixSignature(header(stolen), body, secret, nowMs)).toBe(false);
  });

  it("rejects garbage in the signature header without throwing", () => {
    for (const signatures of ["", "v1", "v1,", ",", "not-a-header", "v1,!!!!"]) {
      expect(verifySvixSignature({ id, timestamp: ts, signatures }, body, secret, nowMs)).toBe(false);
    }
  });

  it("rejects a signature carried under an unknown scheme label (only v1 is verified)", () => {
    const headers = { id, timestamp: ts, signatures: `v2,${sign()}` };
    expect(verifySvixSignature(headers, body, secret, nowMs)).toBe(false);
  });
});

/**
 * ATTACK: replay. A genuine, correctly signed webhook is captured (a proxy log,
 * a bounce forwarded on) and re-sent later to re-apply its effect. The timestamp
 * is signed, so it cannot be advanced — only the ±5-minute window bounds it.
 */
describe("attack: replay outside the tolerance window", () => {
  it("rejects a capture re-sent after the window closes", () => {
    expect(verifySvixSignature(header(sign()), body, secret, nowMs + 301_000)).toBe(false);
  });

  it("rejects a timestamp from the future, too (the window is two-sided)", () => {
    expect(verifySvixSignature(header(sign()), body, secret, nowMs - 301_000)).toBe(false);
  });

  it("rejects a non-numeric timestamp (NaN must not pass the window check)", () => {
    const headers = { id, timestamp: "now", signatures: `v1,${svixSignature(id, "now", body, secret)}` };
    expect(verifySvixSignature(headers, body, secret, nowMs)).toBe(false);
  });
});

/**
 * ATTACK: timing oracle. Comparing signatures byte by byte with `===` leaks how
 * many leading bytes were right, which is enough to forge one byte at a time.
 * The compare is `timingSafeEqual` — which THROWS on a length mismatch, so the
 * length check in front of it is part of the defence, not an optimisation.
 */
describe("attack: timing-safe comparison", () => {
  it("returns false, never throws, on a signature of the wrong length", () => {
    const sig = sign();
    for (const bad of [sig.slice(0, 10), sig + "AAAA", "a"]) {
      expect(() => verifySvixSignature(header(bad), body, secret, nowMs)).not.toThrow();
      expect(verifySvixSignature(header(bad), body, secret, nowMs)).toBe(false);
    }
  });

  it("rejects a same-length signature differing only in the last byte", () => {
    const sig = sign();
    const flipped = sig.slice(0, -2) + (sig.at(-2) === "A" ? "B" : "A") + sig.at(-1);
    expect(flipped).toHaveLength(sig.length);
    expect(verifySvixSignature(header(flipped), body, secret, nowMs)).toBe(false);
  });
});
