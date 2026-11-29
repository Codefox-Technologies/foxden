import { scrypt as nodeScrypt, timingSafeEqual } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";

export const MIN_PASSWORD_LENGTH = 12;
/** Above this the hash cost is the attacker's lever, not the user's security. */
export const MAX_PASSWORD_LENGTH = 256;

/** Enforced at every lib entry point that sets a password. */
export function assertPasswordPolicy(pw: string): void {
  if (pw.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (pw.length > MAX_PASSWORD_LENGTH) {
    throw new Error(`Password must be at most ${MAX_PASSWORD_LENGTH} characters`);
  }
}

// argon2id by library default; integration tests pin the "$argon2id$" prefix.
export function hashPassword(pw: string): Promise<string> {
  return hash(pw);
}

/**
 * Checks `pw` against a stored hash. Every new hash is argon2id; the one legacy
 * format still accepted is Culpeo's `scrypt$N$r$p$salt$digest`, written before
 * it joined this module, so its existing staff keep signing in. A caller that
 * sees `passwordNeedsRehash` true after a successful check re-hashes, and the
 * legacy format drains away one sign-in at a time.
 */
export function verifyPassword(hashed: string, pw: string): Promise<boolean> {
  if (hashed.startsWith("scrypt$")) return verifyLegacyScrypt(hashed, pw);
  return verify(hashed, pw).catch(() => false);
}

/** True for anything this module would not write today. */
export function passwordNeedsRehash(hashed: string): boolean {
  return !hashed.startsWith("$argon2id$");
}

/** The hash burn on a NULL password keeps SSO-only accounts from being enumerable by timing. */
export async function verifyUserPassword(hashed: string | null, pw: string): Promise<boolean> {
  if (!hashed) {
    await hashPassword(pw);
    return false;
  }
  return verifyPassword(hashed, pw);
}

const SCRYPT_KEY_LENGTH = 32;
const SCRYPT_MAX_MEMORY = 64 * 1024 * 1024;

async function verifyLegacyScrypt(encoded: string, pw: string): Promise<boolean> {
  const [, n, r, p, saltText, digestText, extra] = encoded.split("$");
  if (extra !== undefined || !saltText || !digestText) return false;
  const [N, R, P] = [Number(n), Number(r), Number(p)];
  if (![N, R, P].every((v) => Number.isInteger(v) && v > 0)) return false;
  const expected = Buffer.from(digestText, "base64url");
  if (expected.length !== SCRYPT_KEY_LENGTH) return false;
  try {
    const actual = await new Promise<Buffer>((resolve, reject) =>
      nodeScrypt(
        pw.slice(0, MAX_PASSWORD_LENGTH + 1),
        Buffer.from(saltText, "base64url"),
        expected.length,
        { N, r: R, p: P, maxmem: SCRYPT_MAX_MEMORY },
        (err, key) => (err ? reject(err) : resolve(key)),
      ),
    );
    return timingSafeEqual(actual, expected) && pw.length <= MAX_PASSWORD_LENGTH;
  } catch {
    return false;
  }
}
