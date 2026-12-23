import { FORMS_MESSAGES, type FormsMessages } from './messages/forms.ts';

/**
 * The browser's `type="email"` takes `dana@northwind`, which every server-side check here refuses, so the form
 * refuses it first. A native pattern (v flag), so it holds before hydration.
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
