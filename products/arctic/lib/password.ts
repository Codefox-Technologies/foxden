import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  hashPassword as sharedHashPassword,
  verifyPassword,
  verifyUserPassword as sharedVerifyUserPassword,
} from "@codefox/shared/auth/password";

/**
 * The suite's hasher (argon2id; the older `scrypt$N$r$p$salt$digest` still verifies). Only the form's wording
 * is here.
 */

export { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, verifyPassword };

/** null when it is acceptable. */
export function passwordPolicyError(pw: string): string | null {
  if (pw.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (pw.length > MAX_PASSWORD_LENGTH) return `Use at most ${MAX_PASSWORD_LENGTH} characters.`;
  return null;
}

/** Throws on a password the policy refuses. */
export async function hashPassword(pw: string): Promise<string> {
  const problem = passwordPolicyError(pw);
  if (problem) throw new Error(problem);
  return sharedHashPassword(pw);
}

/** Without a stored hash it still burns one, so the response time does not say which addresses have a password. */
export function verifyUserPassword(stored: string | null | undefined, pw: string): Promise<boolean> {
  return sharedVerifyUserPassword(stored ?? null, pw);
}
