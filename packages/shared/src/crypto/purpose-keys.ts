import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

/**
 * Independent keys per purpose, all derived from one app secret.
 * The derived-key input is a WIRE FORMAT: `<servicePrefix>:<purpose>`, or `<servicePrefix>:<purpose>:v<version>`
 * with a keyVersion. Change one byte and every stored session, invite, key hash and encrypted token stops
 * resolving.
 * The prefix is a security boundary: if two services ever share a secret VALUE, only the prefix stops a token
 * minted by one from hashing into the other's rows.
 */
export interface PurposeKeys<Purpose extends string> {
  /** The 32-byte key for a purpose. Exposed for product-specific derivations. */
  purposeKey(purpose: Purpose, version?: number): Buffer;
  /** Deterministic keyed hash of an opaque token — what we store in the DB. */
  hashToken(token: string, purpose: Purpose): string;
  /**
   * AES-256-GCM. Output: base64url(iv
   * authTag
   * ciphertext). A wrong key is a thrown error, never a wrong plaintext.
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
   * The default `:v<n>` suffix. Omit it for a service whose rows were derived without one: omitted is NOT the same
   * wire format as `keyVersion: 1`. Not a signing key's `kid`, which is public: this says which derived AES key
   * wrapped a private half at rest.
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

/** Re-exported for callers that import it from here. */
export { sha256Hex } from "../auth/tokens.ts";

/**
 * Constant-time. Strings compare as UTF-8 bytes; bytes compare as given. Unequal lengths are unequal, never a
 * throw.
 */
export function safeEqual(a: string | Uint8Array, b: string | Uint8Array): boolean {
  const ab = typeof a === "string" ? Buffer.from(a) : a;
  const bb = typeof b === "string" ? Buffer.from(b) : b;
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
