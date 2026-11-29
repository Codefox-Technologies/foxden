import { createHash } from "node:crypto";
import { createSecretbox, legacyPacked } from "@codefox/shared/crypto/secretbox.ts";

/**
 * Symmetric encryption core for secrets stored at rest (currently Google Calendar
 * refresh/access tokens in `calendar_connections`). AES-256-GCM; keys are derived
 * from `CALENDAR_TOKEN_KEY` (preferred) or `AUTH_SECRET`, so no new env is strictly
 * required. New rows are the shared secretbox's `v1:<iv>:<tag>:<ciphertext>`; rows written before that are
 * base64 of `iv(12) || authTag(16) || ciphertext` and are still read (read-old, write-new).
 *
 * Key VERSIONING: each ciphertext is stamped (in a sibling `key_version` column,
 * not the blob) with the version of the key that wrote it. Encryption always uses
 * the current key; decryption tries the row's recorded version first, then falls
 * back across the whole ring — so a key rotation can still decrypt old rows during
 * the overlap window (write the new key, keep the prior one as
 * `CALENDAR_TOKEN_KEY_PREVIOUS`) instead of bricking every token at once.
 *
 * Pure (NO server-only imports) so the round-trip is unit-testable; the
 * server-facing entry point (lib/crypto.ts) re-exports these behind the
 * server-only guard so keys/plaintext can never be bundled client-side.
 */

const boxFor = (key: Buffer) => createSecretbox({ key: () => key, legacy: [legacyPacked("base64")] });

/** Version stamped on freshly encrypted rows (i.e. the current key). */
export const CURRENT_KEY_VERSION = 1;

/** sha256 → a stable 32-byte key regardless of the secret's length/encoding. */
function deriveKey(secret: string): Buffer {
  return createHash("sha256").update(secret).digest();
}

/**
 * The install's at-rest root secrets: `CALENDAR_TOKEN_KEY || AUTH_SECRET` now,
 * and `CALENDAR_TOKEN_KEY_PREVIOUS` during a rotation. The variable is named for
 * its first use; every at-rest key in Arctic (calendar tokens here, transcript
 * text in lib/transcript-crypto.ts) is derived from these two, so one rotation
 * procedure covers all of them.
 */
export function atRestRoots(env: NodeJS.ProcessEnv = process.env): { current?: string; previous?: string } {
  return {
    current: env.CALENDAR_TOKEN_KEY || env.AUTH_SECRET || undefined,
    previous: env.CALENDAR_TOKEN_KEY_PREVIOUS || undefined,
  };
}

/**
 * Ordered set of candidate keys, newest first: the current key
 * (`CALENDAR_TOKEN_KEY || AUTH_SECRET`) at CURRENT_KEY_VERSION, then the prior key
 * (`CALENDAR_TOKEN_KEY_PREVIOUS`, one version behind) when a rotation is in flight.
 */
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

/** Encrypt with the CURRENT key. Persist the blob alongside CURRENT_KEY_VERSION. */
export function encryptSecret(plaintext: string): string {
  const { key } = keyRing()[0]; // ring[0] is always the current key
  return boxFor(key).encryptSecret(plaintext);
}

/**
 * Decrypt, trying the row's recorded `keyVersion` first (when given) and then
 * every other key in the ring. AES-256-GCM authenticates, so a wrong key throws
 * on final() rather than returning garbage — we simply move to the next candidate.
 */
export function decryptSecret(payload: string, keyVersion?: number): string {
  const ring = keyRing();
  // Prefer the key the row says wrote it, then fall back across the rest.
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
      lastErr = err; // wrong key (or corrupt blob) — try the next candidate
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("decrypt failed: no key matched");
}
