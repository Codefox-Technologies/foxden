import { createPublicKey, type KeyObject } from "node:crypto";

/**
 * Strict, padded base64 of exactly `bytes` bytes, or null. `Buffer.from(x,
 * "base64")` is lenient — it skips characters it does not know and accepts
 * missing padding — so two different header values could decode to one
 * signature. Only the canonical spelling is accepted.
 */
export function strictBase64(value: string, bytes: number): Buffer | null {
  if (value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  const out = Buffer.from(value, "base64");
  return out.length === bytes && out.toString("base64") === value ? out : null;
}

/** An Ed25519 public key given as 32 raw bytes in base64 (the form Telnyx publishes), or null. Never throws. */
export function ed25519PublicKey(base64: string): KeyObject | null {
  const raw = strictBase64(base64, 32);
  if (!raw) return null;
  try { return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") }, format: "jwk" }); }
  catch { return null; }
}
