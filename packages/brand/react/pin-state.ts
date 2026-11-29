import { logicalKey, type LocaleDirection } from './locale-defaults.ts';

/** Digit slots preserve gaps while a code is edited. Only a full set completes. */
export function pinSlots(value: string, length: number): string[] {
  if (!Number.isInteger(length) || length < 1 || length > 32) throw new RangeError('PIN length must be between 1 and 32.');
  const digits = value.replace(/\D/g, '').slice(0, length);
  return Array.from({ length }, (_, index) => digits[index] ?? '');
}
export const pinCode = (slots: readonly string[]): string => slots.join('');
export const pinComplete = (slots: readonly string[]): boolean => slots.length > 0 && slots.every(digit => /^\d$/.test(digit));
export interface PinChange { slots: string[]; focus: number }
export function pinInput(current: readonly string[], index: number, text: string, paste = false): PinChange {
  const slots = [...current];
  const digits = text.replace(/\D/g, '');
  if (!digits) {
    if (!text && !paste) slots[index] = '';
    return { slots, focus: index };
  }
  if (paste || digits.length > 1) return { slots: pinSlots(digits, slots.length), focus: Math.min(digits.length, slots.length - 1) };
  slots[index] = digits;
  return { slots, focus: Math.min(index + 1, slots.length - 1) };
}
/** Under rtl the boxes run from the right, so ArrowLeft moves to the next digit. */
export function pinKey(current: readonly string[], index: number, input: string, direction: LocaleDirection = 'ltr'): PinChange | null {
  const slots = [...current];
  const key = logicalKey(input, direction);
  let focus = index;
  if (key === 'Backspace') {
    if (!slots[index]) focus = Math.max(0, index - 1);
    slots[focus] = '';
  } else if (key === 'Delete') slots[index] = '';
  else if (key === 'ArrowLeft') focus = Math.max(0, index - 1);
  else if (key === 'ArrowRight') focus = Math.min(slots.length - 1, index + 1);
  else if (key === 'Home') focus = 0;
  else if (key === 'End') focus = slots.length - 1;
  else return null;
  return { slots, focus };
}

/** A caret inside a filled box can append to its DOM value. Typing still replaces
 * just that digit; replacement input (SMS autofill) can supply the whole code. */
export function pinInputText(value: string, inputType?: string, data?: string | null): string {
  return inputType === 'insertText' && data != null ? data : value;
}
