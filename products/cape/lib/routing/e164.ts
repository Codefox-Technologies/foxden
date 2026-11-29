/**
 * E.164, strictly: a leading `+` and 8–15 digits, first digit non-zero. Kept
 * free of imports so pure code (the caller-number normaliser) can use it
 * without loading the database.
 */
const E164 = /^\+[1-9]\d{7,14}$/;

export function isE164(value: string): boolean {
  return E164.test(value);
}
