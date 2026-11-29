import { rove } from './overlay.ts';
import { PICKERS_MESSAGES, type PickersMessages } from './messages/pickers.ts';

/** Pure choosing rules. Shared by the single picker, tokens, toggles and colour data field. */
export type ComboboxOption = { value: string; label: string; detail?: string; disabled?: boolean; custom?: boolean };
/** `active` is -1 while nothing is highlighted; `current` is the index of the option holding the value, if shown. */
export type ComboboxState = { open: boolean; active: number; query: string; current?: number };
export function filterOptions(options: readonly ComboboxOption[], query: string, allowCustom = false, words: Pick<PickersMessages, 'useValue'> = PICKERS_MESSAGES): ComboboxOption[] {
  const text = query.trim();
  const q = text.toLocaleLowerCase();
  const shown = options.filter(o => `${o.label} ${o.detail ?? ''}`.toLocaleLowerCase().includes(q));
  if (allowCustom && text && !options.some(o => o.value.toLocaleLowerCase() === q || o.label.toLocaleLowerCase() === q)) {
    shown.push({ value: text, label: words.useValue(text), custom: true });
  }
  return shown;
}
/** One key on a choosing field. `handled` says the key did something, so the field should
 * prevent its default and keep it from a parent: an Escape with nothing to close or revert,
 * or an Enter with nothing highlighted, is left for the dialog or form around the field.
 * A closed list opened by an arrow lands on the current value, else the first or last choice. */
export function comboboxKey(state: ComboboxState, key: string, options: readonly ComboboxOption[], wrap = true): ComboboxState & { selected?: string; clear?: boolean; handled: boolean } {
  if (key === 'Escape') {
    if (state.open) return { ...state, open: false, handled: true };
    return { ...state, clear: state.query !== '', query: '', handled: state.query !== '' };
  }
  if (key === 'Enter') {
    const option = state.open ? options[state.active] : undefined;
    return option && !option.disabled ? { ...state, open: false, selected: option.value, handled: true } : { ...state, handled: false };
  }
  const enabled = options.map((o, i) => o.disabled ? -1 : i).filter(i => i >= 0);
  if (!state.open && (key === 'ArrowDown' || key === 'ArrowUp') && state.current !== undefined && enabled.includes(state.current)) {
    return { ...state, open: true, active: state.current, handled: true };
  }
  const next = rove(key, enabled.length, state.open ? enabled.indexOf(state.active) : -1, wrap);
  if (next !== null) return { ...state, open: true, active: enabled[next]!, handled: true };
  if (key === 'ArrowDown' || key === 'ArrowUp') return { ...state, open: true, active: -1, handled: true };
  return { ...state, handled: false };
}
/** What a choosing field's always-mounted status says while its list is open, as React Aria
 * announces a filtered collection: the count, or why there is none. */
export function choosingAnnouncement(status: 'loading' | 'ready' | 'error', count: number, emptyText?: string, words: Pick<PickersMessages, 'findingOptions' | 'loadFailed' | 'noMatches' | 'optionsAvailable'> = PICKERS_MESSAGES): string {
  if (status === 'loading') return words.findingOptions;
  if (status === 'error') return words.loadFailed;
  if (!count) return emptyText ?? words.noMatches;
  return words.optionsAvailable(count);
}
/** Invalidate on typing, before the next debounced request has even started. */
export function latestRequest() {
  let version = 0;
  return { begin: () => ++version, invalidate: () => { version++; }, isCurrent: (ticket: number) => ticket === version };
}
export function addTag(values: readonly string[], value: string, max = Infinity): string[] {
  const tag = value.trim();
  return !tag || values.includes(tag) || values.length >= max ? [...values] : [...values, tag];
}
export function removeTag(values: readonly string[], value: string): string[] { return values.filter(v => v !== value); }
export function tagKey(values: readonly string[], query: string, key: string, allowCustom = false, max = Infinity): string[] {
  if (key === 'Backspace' && query === '') return values.slice(0, -1);
  return allowCustom && (key === 'Enter' || key === ',') ? addTag(values, query, max) : [...values];
}
export function toggleValue(value: string | readonly string[], item: string, type: 'single' | 'multiple'): string | string[] {
  if (type === 'single') return value === item ? '' : item;
  const values = typeof value === 'string' ? [value] : value;
  return values.includes(item) ? removeTag(values, item) : [...values, item];
}
export function normaliseHex(value: string): string | null { return /^#[\da-f]{6}$/i.test(value.trim()) ? value.trim().toUpperCase() : null; }
/** Contrast against the two theme-invariant fill inks, for arbitrary colour data. */
export function swatchInk(hex: string): 'light' | 'dark' {
  const parts = (normaliseHex(hex) ?? '#000000').slice(1).match(/../g)!.map(part => {
    const s = parseInt(part, 16) / 255;
    return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
  });
  const l = parts[0]! * .2126 + parts[1]! * .7152 + parts[2]! * .0722;
  return (l + .05) / .05 >= 1.05 / (l + .05) ? 'dark' : 'light';
}
