import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  hashPassword as sharedHashPassword,
  verifyPassword,
  verifyUserPassword as sharedVerifyUserPassword,
} from "@codefox/shared/auth/password";

/**
 * Password hashing for the built-in email + password door: the suite's one
 * hasher, `@codefox/shared/auth/password` (argon2id; the legacy
 * `scrypt$N$r$p$salt$digest` format still verifies). This file only adds the
 * form's wording for the length policy.
 */

export { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, verifyPassword };

/** The sentence a form shows, or null when the password is acceptable. */
export function passwordPolicyError(pw: string): string | null {
  if (pw.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (pw.length > MAX_PASSWORD_LENGTH) return `Use at most ${MAX_PASSWORD_LENGTH} characters.`;
  return null;
}

/** A fresh salted hash. Throws on a password the policy refuses. */
export async function hashPassword(pw: string): Promise<string> {
  const problem = passwordPolicyError(pw);
  if (problem) throw new Error(problem);
  return sharedHashPassword(pw);
}

/**
 * `verifyPassword` for a row that may have no hash (an unknown address, or an
 * SSO-only account): the miss still burns one full hash, so the response time
 * does not say which addresses have a password here.
 */
export function verifyUserPassword(stored: string | null | undefined, pw: string): Promise<boolean> {
  return sharedVerifyUserPassword(stored ?? null, pw);
}
