import { FORMS_MESSAGES, type FormsMessages } from './messages/forms.ts';

/**
 * A plain address: one @, nothing blank, and a dotted domain. The browser's own
 * `type="email"` rule takes `dana@northwind`, which no mail server delivers to
 * and every server-side check here (zod's `.email()`) refuses; this is the
 * same rule, so the form refuses it before anything is sent. A native pattern
 * (v flag), so it holds before hydration too.
 */
export const EMAIL_PATTERN = '[^\\s@]+@[^\\s@.]+(?:\\.[^\\s@.]+)+';

const EMAIL = new RegExp(`^(?:${EMAIL_PATTERN})$`, 'v');

export function isEmailAddress(value: string): boolean {
  return EMAIL.test(value.trim());
}

/** An empty message clears custom validity; native required handles an empty field. */
export function emailValidity(value: string, words: Pick<FormsMessages, 'emailFormat'> = FORMS_MESSAGES): string {
  return value === '' || isEmailAddress(value) ? '' : words.emailFormat;
}
