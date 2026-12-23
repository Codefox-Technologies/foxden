/**
 * The shape check for an address a person typed. Pass it trimmed: a space is refused. Must match `EMAIL_PATTERN`
 * in `packages/brand/react/email-input.ts`.
 * No two parts of the pattern can match the same text, so a long hostile string is refused at once.
 */
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
/** A NUL is not blank to a regular expression, and Postgres refuses to store one. */
const CONTROL = /[\x00-\x1f\x7f]/;

export function isEmailAddress(value: string): boolean {
  return value.length <= 254 && !CONTROL.test(value) && EMAIL.test(value);
}
