import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

/**
 * Purpose-derived token crypto: independent keys per purpose, all derived from
 * one app secret (house convention — one secret never serves two purposes
 * directly). Written once here; Admin and Fennec are wiring files over it.
 *
 * ## The derived-key input is a WIRE FORMAT
 *
 * Every `token_hash` column and every AES box in both production databases is
 * keyed by the exact bytes of
 *
 *   `<servicePrefix>:<purpose>`            (no keyVersion configured — Fennec)
 *   `<servicePrefix>:<purpose>:v<version>` (keyVersion configured — Admin)
 *
 * Change one byte and every session, invite, MCP key and encrypted refresh
 * token in production stops resolving. `tests/purpose-keys.test.ts` pins the
 * literal derived-key hex for both conventions so an edit here fails loudly.
 *
 * ## The prefix is a security boundary, not a namespace
 *
 * If two services ever share an app-secret VALUE (a copy-pasted `.env`, one
 * vault entry), the distinct prefixes are the only thing stopping a token
 * minted by one from hashing into the other's rows. See the cross-service test.
 */
export interface PurposeKeys<Purpose extends string> {
  /** The 32-byte key for a purpose. Exposed for product-specific derivations. */
  purposeKey(purpose: Purpose, version?: number): Buffer;
  /** Deterministic keyed hash of an opaque token — what we store in the DB. */
  hashToken(token: string, purpose: Purpose): string;
  /**
   * AES-256-GCM for secrets at rest. Output: base64url(iv | authTag | ciphertext).
   * A wrong key is a thrown error (GCM auth tag), never a wrong plaintext.
   */
  encryptSecret(plaintext: string, purpose: Purpose, version?: number): string;
  decryptSecret(encoded: string, purpose: Purpose, version?: number): string;
}

export interface PurposeKeysOptions {
  /** Lazy secret read, so a keyring can be built before env validation. */
  secret: () => string;
  /** e.g. `codefox-auth`, `codefox-crm`. Part of the wire format. */
  servicePrefix: string;
  /**
   * The default `:v<n>` suffix on the derivation input. Omit entirely for a
   * service whose stored rows were derived without one (Fennec) — an omitted
   * keyVersion is NOT the same wire format as `keyVersion: 1`.
   *
   * This is a *different axis* from a signing key's `kid`: `kid` says which
   * keypair signed an assertion (public, in JWKS), `keyVersion` says which
   * secret-derived AES key wrapped a private half at rest.
   */
  keyVersion?: number;
}

const IV_BYTES = 12;
const TAG_BYTES = 16;

export function createPurposeKeys<Purpose extends string>(
  opts: PurposeKeysOptions,
): PurposeKeys<Purpose> {
  const purposeKey = (purpose: Purpose, version: number | undefined = opts.keyVersion): Buffer => {
    const input =
      version === undefined
        ? `${opts.servicePrefix}:${purpose}`
        : `${opts.servicePrefix}:${purpose}:v${version}`;
    return createHmac("sha256", opts.secret()).update(input).digest();
  };

  return {
    purposeKey,

    hashToken(token, purpose) {
      return createHmac("sha256", purposeKey(purpose)).update(token).digest("hex");
    },

    encryptSecret(plaintext, purpose, version) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", purposeKey(purpose, version), iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
    },

    decryptSecret(encoded, purpose, version) {
      const buf = Buffer.from(encoded, "base64url");
      const iv = buf.subarray(0, IV_BYTES);
      const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
      const ciphertext = buf.subarray(IV_BYTES + TAG_BYTES);
      const decipher = createDecipheriv("aes-256-gcm", purposeKey(purpose, version), iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    },
  };
}

/** 256-bit URL-safe random token (sent to the user, never stored). */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Constant-time comparison. Strings compare as their UTF-8 bytes; bytes
 * (a decoded digest) compare as given. Never throws on length: unequal
 * lengths are simply unequal. The suite's only caller of `timingSafeEqual`
 * outside this package's own crypto.
 */
export function safeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
  const ab = typeof a === "string" ? Buffer.from(a) : a;
  const bb = typeof b === "string" ? Buffer.from(b) : b;
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
