import { createHash } from "node:crypto";
import { createSecretbox, legacyPacked } from "@codefox/shared/crypto/secretbox.ts";

/**
 * Keys come from `CALENDAR_TOKEN_KEY`, or `AUTH_SECRET`. Rows from before the `v1:` form are still read. Each
 * row's `key_version` column names the key that wrote it: writes use the current key, reads fall back across
 * the ring, so a rotation keeps the old key as `CALENDAR_TOKEN_KEY_PREVIOUS` until every row has moved. No
 * `server-only` here so tests can load it; server code imports lib/crypto.ts.
 */

const boxFor = (key: Buffer) => createSecretbox({ key: () => key, legacy: [legacyPacked("base64")] });

export const CURRENT_KEY_VERSION = 1;

/** A 32-byte key whatever the secret's length. */
function deriveKey(secret: string): Buffer {
  return createHash("sha256").update(secret).digest();
}

/**
 * Every at-rest key in Arctic (calendar tokens, transcript text) derives from these two, so one rotation
 * covers all.
 */
export function atRestRoots(env: NodeJS.ProcessEnv = process.env): { current?: string; previous?: string } {
  return {
    current: env.CALENDAR_TOKEN_KEY || env.AUTH_SECRET || undefined,
    previous: env.CALENDAR_TOKEN_KEY_PREVIOUS || undefined,
  };
}

/** Newest first; the previous key is one version behind. */
function keyRing(): { version: number; key: Buffer }[] {
  const ring: { version: number; key: Buffer }[] = [];
  const { current, previous } = atRestRoots();
  if (current) ring.push({ version: CURRENT_KEY_VERSION, key: deriveKey(current) });
  if (previous) ring.push({ version: CURRENT_KEY_VERSION - 1, key: deriveKey(previous) });
  if (ring.length === 0) {
    throw new Error("CALENDAR_TOKEN_KEY or AUTH_SECRET must be set to encrypt calendar tokens");
  }
  return ring;
}

/** Store the blob beside CURRENT_KEY_VERSION. */
export function encryptSecret(plaintext: string): string {
  const { key } = keyRing()[0]; // ring[0] is always the current key.
  return boxFor(key).encryptSecret(plaintext);
}

/**
 * The row's `keyVersion` first, then every other key. GCM authenticates, so a wrong key throws and the next is
 * tried.
 */
export function decryptSecret(payload: string, keyVersion?: number): string {
  const ring = keyRing();
  const ordered =
    keyVersion == null
      ? ring
      : [...ring].sort(
          (a, b) => Number(b.version === keyVersion) - Number(a.version === keyVersion)
        );
  let lastErr: unknown;
  for (const { key } of ordered) {
    try {
      return boxFor(key).decryptSecret(payload);
    } catch (err) {
      lastErr = err; // Wrong key or corrupt blob: try the next.
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("decrypt failed: no key matched");
}
