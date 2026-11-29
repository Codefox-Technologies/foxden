import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

/**
 * AES-256-GCM secretbox for at-rest secrets. scrypt with a fixed per-product salt
 * (domain separation; the app secret is already ≥ 32 chars).
 * Box format: `v1:<iv b64>:<tag b64>:<ciphertext b64>`.
 */

const IV_BYTES = 12;
const TAG_BYTES = 16;

export type Aad = string | Uint8Array;

export interface Secretbox {
  /** `aad` is authenticated but not stored: the same value must be given to open the box. */
  encryptSecret(plaintext: string, aad?: Aad): string;
  /** Throws on any tamper (GCM auth failure) or malformed box. Reads `v1:` boxes and any configured legacy format. */
  decryptSecret(box: string, aad?: Aad): string;
}

/** The three parts of an AES-GCM box, however a legacy format wrote them down. */
export interface BoxParts {
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

/** Recognises one legacy at-rest format and splits it, or answers null when the box is not that format. */
export type LegacyReader = (box: string) => BoxParts | null;

/** Legacy: one base64 or base64url string of `iv(12) | tag(16) | ciphertext` (Arctic's calendar tokens and transcripts). */
export function legacyPacked(encoding: "base64" | "base64url"): LegacyReader {
  const alphabet = encoding === "base64" ? /^[A-Za-z0-9+/]+={0,2}$/ : /^[A-Za-z0-9_-]+$/;
  return (box) => {
    if (!alphabet.test(box)) return null;
    const buf = Buffer.from(box, encoding);
    if (buf.length < IV_BYTES + TAG_BYTES) return null;
    return {
      iv: buf.subarray(0, IV_BYTES),
      tag: buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES),
      ciphertext: buf.subarray(IV_BYTES + TAG_BYTES),
    };
  };
}

/** Legacy: `<iv b64>.<tag b64>.<ciphertext b64>` (Cloud's provisioning secrets). */
export const legacyDotted: LegacyReader = (box) => {
  const parts = box.split(".");
  if (parts.length !== 3 || !parts.every((p) => /^[A-Za-z0-9+/]*={0,2}$/.test(p))) return null;
  const [iv, tag, ciphertext] = parts.map((p) => Buffer.from(p, "base64")) as [Buffer, Buffer, Buffer];
  return { iv, tag, ciphertext };
};

export type SecretboxOptions = (
  | { secret: () => string; salt: string }
  /** A key the product already derived (so rows it sealed under it keep opening). Must be 32 bytes. */
  | { key: () => Buffer }
) & {
  /** Formats written before `v1:`, read-only: new boxes are always `v1:`. Tried in order. */
  legacy?: LegacyReader[];
};

/** Lazy secret read, so a box can be built before env validation. */
export function createSecretbox(opts: SecretboxOptions): Secretbox {
  let cachedKey: Buffer | undefined;
  const key = () => (cachedKey ??= "key" in opts ? opts.key() : scryptSync(opts.secret(), opts.salt, 32));
  const open = (parts: BoxParts, aad?: Aad): string => {
    if (parts.iv.length !== IV_BYTES || parts.tag.length !== TAG_BYTES) throw new Error("malformed secretbox");
    const decipher = createDecipheriv("aes-256-gcm", key(), parts.iv);
    if (aad !== undefined) decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(parts.tag);
    return Buffer.concat([decipher.update(parts.ciphertext), decipher.final()]).toString("utf8"); // final() throws on auth failure
  };

  return {
    encryptSecret(plaintext, aad) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv("aes-256-gcm", key(), iv);
      if (aad !== undefined) cipher.setAAD(Buffer.from(aad));
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
    },
    decryptSecret(box, aad) {
      if (!box.startsWith("v1:")) {
        for (const read of opts.legacy ?? []) {
          const parts = read(box);
          if (parts) return open(parts, aad);
        }
        throw new Error("malformed secretbox");
      }
      const parts = box.split(":");
      if (parts.length !== 4) throw new Error("malformed secretbox");
      const [, ivB64, tagB64, ciphertextB64] = parts;
      return open(
        { iv: Buffer.from(ivB64!, "base64"), tag: Buffer.from(tagB64!, "base64"), ciphertext: Buffer.from(ciphertextB64!, "base64") },
        aad,
      );
    },
  };
}
