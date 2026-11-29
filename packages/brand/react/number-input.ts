import { DIGITS_LOCALE } from './locale-defaults.ts';
import { FORMS_MESSAGES, type FormsMessages } from './messages/forms.ts';
/** Full-stop decimals only. Empty and unfinished drafts remain empty on blur. */
export function parseNumber(value: string): number | null {
  const text = value.trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

export interface NumberOptions { min?: number; max?: number; step?: number }

/** Native HTML patterns use the v flag. Avoid a sign character class ambiguity. */
export const DECIMAL_PATTERN = '(?:\\+|-)?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)';

/** An empty message clears custom validity; native required handles empty values. */
export function numberValidity(value: string, { min, max }: NumberOptions, words: Pick<FormsMessages, 'numberFormat' | 'numberAtLeast' | 'numberAtMost'> = FORMS_MESSAGES): string {
  if (value === '') return '';
  const number = parseNumber(value);
  if (number === null) return words.numberFormat;
  if (min !== undefined && Number.isFinite(min) && number < min) return words.numberAtLeast(formatNumber(min));
  if (max !== undefined && Number.isFinite(max) && number > max) return words.numberAtMost(formatNumber(max));
  return '';
}

export function clampNumber(value: number, { min, max }: NumberOptions): number {
  if (min !== undefined && Number.isFinite(min)) value = Math.max(min, value);
  if (max !== undefined && Number.isFinite(max)) value = Math.min(max, value);
  return value;
}

function validStep(step = 1): number {
  return Number.isFinite(step) && step > 0 ? step : 1;
}

function precision(value: number): number {
  const [coefficient = '', exponent = '0'] = String(value).split('e');
  return Math.min(20, Math.max(0, (coefficient.split('.')[1]?.length ?? 0) - Number(exponent)));
}

/** No grouping: the displayed string must also be a valid editable decimal. */
export function formatNumber(value: number, step = 1): string {
  const minimumFractionDigits = precision(validStep(step));
  return new Intl.NumberFormat(DIGITS_LOCALE, {
    useGrouping: false,
    minimumFractionDigits,
    maximumFractionDigits: Math.max(minimumFractionDigits, precision(value)),
  }).format(Object.is(value, -0) ? 0 : value);
}

export function normaliseNumber(value: string, options: NumberOptions): string {
  const number = parseNumber(value);
  return number === null ? '' : formatNumber(clampNumber(number, options), options.step);
}

export function stepNumber(value: string, direction: number, options: NumberOptions): string {
  const step = validStep(options.step);
  const previous = parseNumber(value) ?? 0;
  const places = Math.max(precision(previous), precision(step));
  const next = Number((previous + direction * step).toFixed(places));
  return formatNumber(clampNumber(next, options), step);
}

/** Null means this key belongs to native text editing. Page keys always move ten steps. */
export function numberKey(key: string, value: string, options: NumberOptions, shift = false): string | null {
  if (key === 'Home' && options.min !== undefined && Number.isFinite(options.min)) return formatNumber(options.min, options.step);
  if (key === 'End' && options.max !== undefined && Number.isFinite(options.max)) return formatNumber(options.max, options.step);
  if (key === 'ArrowUp') return stepNumber(value, shift ? 10 : 1, options);
  if (key === 'ArrowDown') return stepNumber(value, shift ? -10 : -1, options);
  if (key === 'PageUp') return stepNumber(value, 10, options);
  if (key === 'PageDown') return stepNumber(value, -10, options);
  return null;
}
