import { createHmac } from "node:crypto";

/**
 * RFC 6238 time-based one-time passwords, for the bot's own two-factor.
 *
 * The notetaker signs in with accounts we control. When one has an
 * authenticator app as its second factor, the admin gives us the same setup key
 * the app would hold (the base32 secret, or the whole `otpauth://` URI), and we
 * compute the six-digit code ourselves instead of asking a person to read one
 * off a phone for every sign-in. Nothing here gets *past* a provider's check —
 * the provider wants a valid code, and this is how its own authenticator app
 * computes the identical one.
 *
 * Standard algorithm, standard parameters (SHA-1, 6 digits, 30-second step),
 * which is what Google, Microsoft and Zoom issue. A key that asks for anything
 * else is reported as unusable rather than silently producing a wrong code.
 */

export interface TotpParams {
  secret: string; // base32, no padding
  digits: number;
  periodSec: number;
  algorithm: "SHA1" | "SHA256" | "SHA512";
}

const B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Decode an RFC 4648 base32 string (case-insensitive, spaces and padding ignored). Null if it isn't base32. */
export function base32Decode(input: string): Buffer | null {
  const clean = input.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  if (clean.length === 0) return null;
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

/**
 * Read a setup key the admin pasted into whatever the TOTP params are. Accepts
 * the bare base32 secret or a full `otpauth://totp/...` URI (what a "can't scan
 * the QR code?" link copies). Null when it holds no usable base32 secret, or
 * asks for an algorithm or digit count we don't issue.
 */
export function parseTotpKey(raw: string): TotpParams | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let secretText = trimmed;
  let digits = 6;
  let periodSec = 30;
  let algorithm: TotpParams["algorithm"] = "SHA1";

  if (/^otpauth:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return null;
    }
    if (url.hostname.toLowerCase() !== "totp") return null;
    const secret = url.searchParams.get("secret");
    if (!secret) return null;
    secretText = secret;
    const algParam = url.searchParams.get("algorithm");
    if (algParam) {
      const a = algParam.toUpperCase();
      if (a !== "SHA1" && a !== "SHA256" && a !== "SHA512") return null;
      algorithm = a;
    }
    const digitsParam = url.searchParams.get("digits");
    if (digitsParam) {
      const d = Number(digitsParam);
      if (d !== 6 && d !== 8) return null;
      digits = d;
    }
    const periodParam = url.searchParams.get("period");
    if (periodParam) {
      const p = Number(periodParam);
      if (!Number.isInteger(p) || p < 10 || p > 120) return null;
      periodSec = p;
    }
  }

  const decoded = base32Decode(secretText);
  // A real TOTP secret is at least 10 bytes (80 bits); shorter is almost
  // certainly a password pasted into the wrong box, not a setup key.
  if (!decoded || decoded.length < 10) return null;
  return { secret: secretText.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase(), digits, periodSec, algorithm };
}

/** Whether a pasted value is a usable TOTP setup key. */
export function isTotpKey(raw: string): boolean {
  return parseTotpKey(raw) !== null;
}

/** The code for a given counter (step number), zero-padded to `digits`. */
function hotp(params: TotpParams, counter: number): string {
  const key = base32Decode(params.secret)!;
  const buf = Buffer.alloc(8);
  // 53-bit-safe big-endian write: split into high and low 32-bit halves.
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hash = createHmac(params.algorithm.toLowerCase(), key).update(buf).digest();
  const offset = hash[hash.length - 1] & 0x0f;
  const binary =
    ((hash[offset] & 0x7f) << 24) |
    ((hash[offset + 1] & 0xff) << 16) |
    ((hash[offset + 2] & 0xff) << 8) |
    (hash[offset + 3] & 0xff);
  return (binary % 10 ** params.digits).toString().padStart(params.digits, "0");
}

/**
 * The current TOTP code for a parsed key. `atMs` and `skewSteps` exist for
 * tests; callers pass a key string through `generateTotp`.
 */
export function totpAt(params: TotpParams, atMs: number, skewSteps = 0): string {
  const counter = Math.floor(atMs / 1000 / params.periodSec) + skewSteps;
  return hotp(params, counter);
}

/**
 * The code to type now for a setup key, or null if the key is unusable. A
 * single string so callers never hold the decoded secret.
 */
export function generateTotp(rawKey: string, atMs: number = Date.now()): string | null {
  const params = parseTotpKey(rawKey);
  return params ? totpAt(params, atMs) : null;
}
