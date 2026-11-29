import { FORMS_MESSAGES, type FormsMessages } from './messages/forms.ts';

/** Counts UTF-16 code units, matching native textarea maxlength. */
export function textareaCount(value: string, maxLength?: number, softLimit = false, words: Pick<FormsMessages, 'characterCount' | 'characterLimit'> = FORMS_MESSAGES) {
  const limit = maxLength !== undefined && Number.isFinite(maxLength) && maxLength >= 0 ? maxLength : undefined;
  const count = value.length;
  const tone = softLimit && limit !== undefined && count > limit ? 'danger'
    : limit !== undefined && count > 0 && count >= limit * .9 ? 'warn' : 'normal';
  const text = limit === undefined ? words.characterCount(count) : words.characterLimit(count, limit);
  return { count, limit, tone, text };
}
