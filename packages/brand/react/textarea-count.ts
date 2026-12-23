import { FORMS_MESSAGES, type FormsMessages } from './messages/forms.ts';

/**
 * Counts UTF-16 code units, matching native textarea maxlength, unless `measure` counts the way the text's destination
 * does (a social network counts graphemes, or an address as a fixed length).
 */
export function textareaCount(value: string, maxLength?: number, softLimit = false, words: Pick<FormsMessages, 'characterCount' | 'characterLimit'> = FORMS_MESSAGES, measure?: (text: string) => number) {
  const limit = maxLength !== undefined && Number.isFinite(maxLength) && maxLength >= 0 ? maxLength : undefined;
  const count = measure ? measure(value) : value.length;
  const tone = softLimit && limit !== undefined && count > limit ? 'danger'
    : limit !== undefined && count > 0 && count >= limit * .9 ? 'warn' : 'normal';
  const text = limit === undefined ? words.characterCount(count) : words.characterLimit(count, limit);
  return { count, limit, tone, text };
}
